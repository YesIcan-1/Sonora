use crate::models::{AppResult, MinutesDocument, RecordingStatus, RecordingSummary, Transcript};
use chrono::Utc;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

pub struct Store {
    data_dir: PathBuf,
    library_dir: PathBuf,
    index: Mutex<Vec<RecordingSummary>>,
}

impl Store {
    pub fn open(data_dir: &Path) -> AppResult<Self> {
        let library_dir = data_dir.join("library");
        fs::create_dir_all(&library_dir).map_err(|e| format!("无法创建数据目录：{e}"))?;
        let index_path = library_dir.join("index.json");
        let mut records: Vec<RecordingSummary> = if index_path.is_file() {
            match fs::read(&index_path)
                .ok()
                .and_then(|bytes| serde_json::from_slice::<Vec<RecordingSummary>>(&bytes).ok())
            {
                Some(list) => list,
                None => {
                    // Keep a backup of an unreadable index instead of silently overwriting it.
                    let backup = library_dir.join(format!(
                        "index.corrupt-{}.json",
                        Utc::now().format("%Y%m%d-%H%M%S")
                    ));
                    let _ = fs::copy(&index_path, backup);
                    Vec::new()
                }
            }
        } else {
            Vec::new()
        };

        let mut changed = false;
        for record in &mut records {
            let record_dir = library_dir.join(sanitize_id(&record.id));
            let has_audio = ["audio.wav", "audio.m4a"]
                .iter()
                .any(|name| record_dir.join(name).is_file());
            if record.has_audio != has_audio {
                record.has_audio = has_audio;
                changed = true;
            }
            if record.status.is_busy() {
                record.status = RecordingStatus::Failed;
                record.error = Some("上次处理被意外中断，点击重试可以继续。".into());
                record.updated_at = now_iso();
                changed = true;
            }
        }
        sort_records(&mut records);
        if changed {
            write_json_atomic(&index_path, &records)?;
        }
        Ok(Self {
            data_dir: data_dir.to_path_buf(),
            library_dir,
            index: Mutex::new(records),
        })
    }

    pub fn models_dir(&self) -> PathBuf {
        self.data_dir.join("models")
    }

    pub fn list(&self) -> Vec<RecordingSummary> {
        let mut list = self.index.lock().unwrap_or_else(|e| e.into_inner()).clone();
        sort_records(&mut list);
        list
    }

    pub fn get(&self, id: &str) -> Option<RecordingSummary> {
        self.index
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .iter()
            .find(|r| r.id == id)
            .cloned()
    }

    pub fn insert(&self, summary: RecordingSummary) -> AppResult<()> {
        let mut index = self.index.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(existing) = index.iter_mut().find(|r| r.id == summary.id) {
            *existing = summary;
        } else {
            index.push(summary);
        }
        sort_records(&mut index);
        self.persist_index(&index)
    }

    /// Applies `f` to an existing record and persists the index. Returns `None` when the record
    /// was deleted concurrently (jobs use this to bail out quietly).
    pub fn update<F>(&self, id: &str, f: F) -> AppResult<Option<RecordingSummary>>
    where
        F: FnOnce(&mut RecordingSummary),
    {
        let mut index = self.index.lock().unwrap_or_else(|e| e.into_inner());
        let Some(record) = index.iter_mut().find(|r| r.id == id) else {
            return Ok(None);
        };
        f(record);
        record.updated_at = now_iso();
        let updated = record.clone();
        sort_records(&mut index);
        self.persist_index(&index)?;
        Ok(Some(updated))
    }

    pub fn remove(&self, id: &str) -> AppResult<Option<RecordingSummary>> {
        let mut index = self.index.lock().unwrap_or_else(|e| e.into_inner());
        let removed = index
            .iter()
            .position(|r| r.id == id)
            .map(|pos| index.remove(pos));
        if removed.is_some() {
            self.persist_index(&index)?;
        }
        drop(index);
        let dir = self.record_dir(id);
        if dir.exists() {
            fs::remove_dir_all(&dir).map_err(|e| format!("无法删除录音文件：{e}"))?;
        }
        Ok(removed)
    }

    fn persist_index(&self, index: &[RecordingSummary]) -> AppResult<()> {
        write_json_atomic(&self.library_dir.join("index.json"), &index)
    }

    pub fn record_dir(&self, id: &str) -> PathBuf {
        self.library_dir.join(sanitize_id(id))
    }

    pub fn audio_path(&self, id: &str) -> PathBuf {
        self.record_dir(id).join("audio.wav")
    }

    pub fn compressed_audio_path(&self, id: &str) -> PathBuf {
        self.record_dir(id).join("audio.m4a")
    }

    pub fn stored_audio_path(&self, id: &str) -> Option<PathBuf> {
        [self.audio_path(id), self.compressed_audio_path(id)]
            .into_iter()
            .find(|path| path.is_file())
    }

    pub fn remove_audio(&self, id: &str) -> AppResult<()> {
        for path in [self.audio_path(id), self.compressed_audio_path(id)] {
            match fs::remove_file(path) {
                Ok(()) => {}
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
                Err(error) => return Err(format!("删除音频文件失败：{error}")),
            }
        }
        Ok(())
    }

    pub fn transcript_path(&self, id: &str) -> PathBuf {
        self.record_dir(id).join("transcript.json")
    }

    pub fn minutes_path(&self, id: &str) -> PathBuf {
        self.record_dir(id).join("minutes.json")
    }

    pub fn waveform_path(&self, id: &str) -> PathBuf {
        self.record_dir(id).join("waveform.json")
    }

    pub fn ensure_record_dir(&self, id: &str) -> AppResult<PathBuf> {
        let dir = self.record_dir(id);
        fs::create_dir_all(&dir).map_err(|e| format!("无法创建录音目录：{e}"))?;
        Ok(dir)
    }

    pub fn save_transcript(&self, id: &str, transcript: &Transcript) -> AppResult<()> {
        if self.get(id).is_none() {
            return Ok(());
        }
        self.ensure_record_dir(id)?;
        write_json_atomic(&self.transcript_path(id), transcript)
    }

    pub fn load_transcript(&self, id: &str) -> Option<Transcript> {
        read_json(&self.transcript_path(id))
    }

    pub fn save_minutes(&self, id: &str, minutes: &MinutesDocument) -> AppResult<()> {
        if self.get(id).is_none() {
            return Ok(());
        }
        self.ensure_record_dir(id)?;
        write_json_atomic(&self.minutes_path(id), minutes)
    }

    pub fn load_minutes(&self, id: &str) -> Option<MinutesDocument> {
        read_json(&self.minutes_path(id))
    }

    pub fn save_waveform(&self, id: &str, peaks: &[f32]) -> AppResult<()> {
        if self.get(id).is_none() {
            return Ok(());
        }
        self.ensure_record_dir(id)?;
        write_json_atomic(&self.waveform_path(id), &peaks)
    }

    pub fn load_waveform(&self, id: &str) -> Vec<f32> {
        read_json::<Vec<f32>>(&self.waveform_path(id)).unwrap_or_default()
    }
}

fn sort_records(records: &mut [RecordingSummary]) {
    records.sort_by(|a, b| {
        b.created_at
            .cmp(&a.created_at)
            .then_with(|| b.id.cmp(&a.id))
    });
}

fn sanitize_id(id: &str) -> String {
    id.chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_')
        .collect()
}

pub fn now_iso() -> String {
    Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Millis, true)
}

pub fn write_json_atomic<T: serde::Serialize>(path: &Path, value: &T) -> AppResult<()> {
    let parent = path
        .parent()
        .ok_or_else(|| "无效的文件路径。".to_string())?;
    fs::create_dir_all(parent).map_err(|e| format!("无法创建目录：{e}"))?;
    let bytes = serde_json::to_vec_pretty(value).map_err(|e| format!("序列化数据失败：{e}"))?;
    let file_name = path.file_name().and_then(|n| n.to_str()).unwrap_or("data");
    let tmp = parent.join(format!(".{file_name}.{}.tmp", uuid::Uuid::new_v4()));
    fs::write(&tmp, bytes).map_err(|e| format!("写入数据失败：{e}"))?;
    if let Err(err) = fs::rename(&tmp, path) {
        let _ = fs::remove_file(&tmp);
        return Err(format!("保存数据失败：{err}"));
    }
    Ok(())
}

pub fn read_json<T: serde::de::DeserializeOwned>(path: &Path) -> Option<T> {
    let bytes = fs::read(path).ok()?;
    serde_json::from_slice(&bytes).ok()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::SourceKind;

    fn temp_dir(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("sonora-test-{name}-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn summary(id: &str, status: RecordingStatus) -> RecordingSummary {
        RecordingSummary {
            id: id.into(),
            title: "测试会议".into(),
            source: SourceKind::Microphone,
            created_at: "2026-12-15T06:00:00.000Z".into(),
            duration_ms: 1000,
            status,
            summary: String::new(),
            word_count: 0,
            topic_count: 0,
            action_count: 0,
            action_done_count: 0,
            agent_label: None,
            error: None,
            notice: None,
            title_locked: false,
            has_audio: true,
            updated_at: "2026-12-15T06:00:00.000Z".into(),
        }
    }

    #[test]
    fn persists_records_and_clears_interrupted_jobs() {
        let dir = temp_dir("index");
        {
            let store = Store::open(&dir).unwrap();
            store.insert(summary("a", RecordingStatus::Ready)).unwrap();
            store
                .insert(summary("b", RecordingStatus::Generating))
                .unwrap();
            assert_eq!(store.list().len(), 2);
        }
        let reopened = Store::open(&dir).unwrap();
        let b = reopened.get("b").unwrap();
        assert_eq!(b.status, RecordingStatus::Failed);
        assert!(b.error.unwrap().contains("意外中断"));
        let a = reopened.get("a").unwrap();
        assert_eq!(a.status, RecordingStatus::Ready);
    }

    #[test]
    fn stores_transcript_minutes_and_waveform_and_removes_directory() {
        let dir = temp_dir("files");
        let store = Store::open(&dir).unwrap();
        store
            .insert(summary("rec-1", RecordingStatus::Transcribing))
            .unwrap();
        store.ensure_record_dir("rec-1").unwrap();
        fs::write(store.audio_path("rec-1"), b"RIFF").unwrap();
        let transcript = Transcript {
            text: "你好世界".into(),
            language: "zh".into(),
            engine: "local".into(),
            segments: vec![],
            created_at: now_iso(),
            edited: false,
        };
        store.save_transcript("rec-1", &transcript).unwrap();
        assert_eq!(store.load_transcript("rec-1").unwrap().text, "你好世界");
        let doc = crate::minutes::parse_minutes(
            r#"{"title":"标题","summary":"摘要","highlights":["一"]}"#,
            "meeting",
            "agent",
            "fallback",
        );
        store.save_minutes("rec-1", &doc).unwrap();
        assert_eq!(store.load_minutes("rec-1").unwrap().title, "标题");
        store.save_waveform("rec-1", &[0.1, 0.9, 0.4]).unwrap();
        assert_eq!(store.load_waveform("rec-1"), vec![0.1, 0.9, 0.4]);

        fs::write(store.compressed_audio_path("rec-1"), b"m4a").unwrap();
        assert!(store
            .stored_audio_path("rec-1")
            .unwrap()
            .ends_with("audio.wav"));
        store.remove_audio("rec-1").unwrap();
        assert!(store.stored_audio_path("rec-1").is_none());
        assert!(store.load_transcript("rec-1").is_some());
        assert!(store.load_minutes("rec-1").is_some());

        let removed = store.remove("rec-1").unwrap();
        assert!(removed.is_some());
        assert!(store.get("rec-1").is_none());
        assert!(!store.record_dir("rec-1").exists());
    }

    #[test]
    fn sanitizes_ids_for_paths() {
        assert_eq!(sanitize_id("../../etc/passwd"), "etcpasswd");
    }
}
