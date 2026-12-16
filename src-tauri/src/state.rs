use crate::agent;
use crate::capture::ActiveRecording;
use crate::models::{AppResult, JobProgress, SecretStatus};
use crate::secrets::SecretStore;
use crate::settings::{self, AgentKind, AppSettings};
use crate::store::Store;
use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::AtomicBool;
use std::sync::{Arc, Mutex};
use std::time::Duration;

pub struct AppState {
    pub data_dir: PathBuf,
    pub store: Store,
    pub secrets: SecretStore,
    pub settings: Mutex<AppSettings>,
    pub http: reqwest::Client,
    pub recorder: Mutex<Option<ActiveRecording>>,
    pub recording_gate: tokio::sync::Mutex<()>,
    pub pipeline_sem: Arc<tokio::sync::Semaphore>,
    pub cancelled_jobs: Mutex<HashSet<String>>,
    pub downloading: Mutex<HashSet<String>>,
    pub download_flags: Mutex<HashMap<String, Arc<AtomicBool>>>,
    pub progress: Mutex<HashMap<String, JobProgress>>,
    pub registered_globals: Mutex<Vec<String>>,
    pub app_version: String,
}

impl AppState {
    pub fn new(data_dir: PathBuf, app_version: String) -> AppResult<Arc<Self>> {
        fs::create_dir_all(&data_dir).map_err(|e| format!("无法创建应用数据目录：{e}"))?;
        let store = Store::open(&data_dir)?;
        let secrets = SecretStore::new(&data_dir);
        let http = reqwest::Client::builder()
            .connect_timeout(Duration::from_secs(20))
            .user_agent(format!("Sonora/{app_version}"))
            .build()
            .map_err(|e| format!("无法初始化网络客户端：{e}"))?;
        let state = Arc::new(Self {
            data_dir,
            store,
            secrets,
            settings: Mutex::new(AppSettings::default()),
            http,
            recorder: Mutex::new(None),
            recording_gate: tokio::sync::Mutex::new(()),
            pipeline_sem: Arc::new(tokio::sync::Semaphore::new(1)),
            cancelled_jobs: Mutex::new(HashSet::new()),
            downloading: Mutex::new(HashSet::new()),
            download_flags: Mutex::new(HashMap::new()),
            progress: Mutex::new(HashMap::new()),
            registered_globals: Mutex::new(Vec::new()),
            app_version,
        });
        let loaded = state.load_settings();
        *state.settings.lock().unwrap_or_else(|e| e.into_inner()) = loaded;
        Ok(state)
    }

    pub fn settings_path(&self) -> PathBuf {
        self.data_dir.join("settings.json")
    }

    fn load_settings(&self) -> AppSettings {
        let path = self.settings_path();
        if path.is_file() {
            match fs::read(&path)
                .ok()
                .and_then(|bytes| serde_json::from_slice::<AppSettings>(&bytes).ok())
            {
                Some(mut settings) => {
                    settings.normalize();
                    settings
                }
                None => {
                    let backup = self.data_dir.join(format!(
                        "settings.corrupt-{}.json",
                        chrono::Utc::now().format("%Y%m%d-%H%M%S")
                    ));
                    let _ = fs::copy(&path, backup);
                    AppSettings::default()
                }
            }
        } else {
            let defaults = AppSettings::default();
            let _ = crate::store::write_json_atomic(&path, &defaults);
            defaults
        }
    }

    pub fn settings_snapshot(&self) -> AppSettings {
        self.settings
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clone()
    }

    pub fn persist_settings(&self, settings: &AppSettings) -> AppResult<()> {
        crate::store::write_json_atomic(&self.settings_path(), settings)
    }

    pub fn replace_settings(&self, settings: AppSettings) -> AppResult<()> {
        self.persist_settings(&settings)?;
        *self.settings.lock().unwrap_or_else(|e| e.into_inner()) = settings;
        Ok(())
    }

    pub fn secret_status(&self, settings: &AppSettings) -> SecretStatus {
        let agent_key = agent::resolve_agent_key(&self.secrets, &settings.agent);
        SecretStatus {
            agent: agent_key.is_some(),
            cloud_stt: agent::resolve_stt_key(
                &self.secrets,
                &settings.transcription.cloud_provider_id,
            )
            .is_some(),
        }
    }

    pub fn agent_ready(&self, settings: &AppSettings) -> bool {
        let config = &settings.agent;
        if settings::validate_agent_config(config).is_err() {
            return false;
        }
        match config.kind {
            AgentKind::Cli => true,
            _ => {
                if !config.requires_key {
                    true
                } else {
                    agent::resolve_agent_key(&self.secrets, config).is_some()
                }
            }
        }
    }

    pub fn agent_summary(&self, settings: &AppSettings) -> String {
        if self.agent_ready(settings) {
            agent::agent_label(&settings.agent)
        } else {
            "尚未连接 Agent".into()
        }
    }

    pub fn transcription_ready(&self, settings: &AppSettings) -> bool {
        match settings.transcription.engine {
            settings::TranscriptionEngineKind::Local => {
                crate::transcribe::resolve_local_model_path(settings, &self.store.models_dir())
                    .is_some()
            }
            settings::TranscriptionEngineKind::Cloud => {
                crate::transcribe::cloud_stt_configured(settings, &self.secrets)
            }
        }
    }

    pub fn transcription_summary(&self, settings: &AppSettings) -> String {
        match settings.transcription.engine {
            settings::TranscriptionEngineKind::Local => {
                if settings.transcription.custom_model_path.trim().is_empty() {
                    let name = settings::model_by_id(&settings.transcription.local_model_id)
                        .map(|m| m.name)
                        .unwrap_or("Base");
                    format!("本地 Whisper · {name}")
                } else {
                    "本地 Whisper · 自定义模型".into()
                }
            }
            settings::TranscriptionEngineKind::Cloud => {
                format!("云端 · {}", settings.transcription.cloud_model)
            }
        }
    }

    pub fn model_infos(&self, settings: &AppSettings) -> Vec<crate::models::ModelInfo> {
        let dir = self.store.models_dir();
        let custom = !settings.transcription.custom_model_path.trim().is_empty();
        settings::models()
            .iter()
            .map(|m| crate::models::ModelInfo {
                id: m.id.into(),
                name: m.name.into(),
                file_name: m.file_name.into(),
                size_mb: m.size_mb,
                description: m.description.into(),
                badge: m.badge.into(),
                installed: dir.join(m.file_name).is_file(),
                active: !custom
                    && settings.transcription.engine == settings::TranscriptionEngineKind::Local
                    && settings.transcription.local_model_id == m.id,
            })
            .collect()
    }

    pub fn is_cancelled(&self, id: &str) -> bool {
        self.cancelled_jobs
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .contains(id)
    }

    pub fn set_progress(&self, progress: JobProgress) {
        self.progress
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .insert(progress.recording_id.clone(), progress);
    }

    pub fn progress_snapshot(&self) -> HashMap<String, JobProgress> {
        self.progress
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clone()
    }
}

pub fn file_stem_name(path: &Path) -> String {
    path.file_stem()
        .and_then(|s| s.to_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .unwrap_or_else(|| "导入音频".to_string())
}
