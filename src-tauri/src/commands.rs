use crate::agent;
use crate::audio;
use crate::capture;
use crate::export::{self, ExportMeta};
use crate::jobs::{self, Work};
use crate::minutes;
use crate::model_manager;
use crate::models::*;
use crate::secrets::{agent_secret_key, stt_secret_key};
use crate::settings::{self, AgentConfig, Shortcuts, TranscriptionConfig, TranscriptionEngineKind};
use crate::shortcuts as shortcut_binding;
use crate::state::AppState;
use crate::store::now_iso;
use chrono::{Datelike, Local, Timelike};
use serde::Deserialize;
use std::path::{Path, PathBuf};
use std::sync::atomic::Ordering;
use std::sync::Arc;
use tauri::{AppHandle, Emitter, State};
use uuid::Uuid;

fn short_local_now() -> String {
    let now = Local::now();
    format!(
        "{}月{}日 {:02}:{:02}",
        now.month(),
        now.day(),
        now.hour(),
        now.minute()
    )
}

pub async fn build_bootstrap(app: &AppHandle, state: &AppState) -> Bootstrap {
    let settings = state.settings_snapshot();
    let meeting = tauri::async_runtime::spawn_blocking(capture::detect_tencent_meeting)
        .await
        .unwrap_or_else(|_| MeetingStatus {
            running: false,
            app_name: "腾讯会议".into(),
            bundle_id: "com.tencent.meeting".into(),
            message: Some("检测腾讯会议时出错。".into()),
        });
    let custom_model_active = !settings.transcription.custom_model_path.trim().is_empty()
        && Path::new(settings.transcription.custom_model_path.trim()).is_file();
    let mut progress = state.progress_snapshot();
    // Drop finished progress entries that belong to removed records; keep errors only for
    // existing records. Active jobs are always kept so a UI reload resumes correctly.
    let recordings = state.store.list();
    let valid_ids: std::collections::HashSet<&str> =
        recordings.iter().map(|r| r.id.as_str()).collect();
    progress.retain(|id, p| p.active || (valid_ids.contains(id.as_str()) && p.stage == "error"));
    let _ = app;
    Bootstrap {
        app_version: state.app_version.clone(),
        data_dir: state.data_dir.to_string_lossy().to_string(),
        recordings,
        secrets: state.secret_status(&settings),
        agent_presets: settings::agent_presets().to_vec(),
        stt_presets: settings::stt_presets().to_vec(),
        templates: minutes::templates(),
        models: state.model_infos(&settings),
        agent_configured: state.agent_ready(&settings),
        agent_summary: state.agent_summary(&settings),
        transcription_ready: state.transcription_ready(&settings),
        transcription_summary: state.transcription_summary(&settings),
        cloud_stt_configured: agent::resolve_stt_key(
            &state.secrets,
            &settings.transcription.cloud_provider_id,
        )
        .is_some(),
        custom_model_active,
        default_shortcuts: Shortcuts::default(),
        settings,
        meeting,
        platform: std::env::consts::OS.to_string(),
        progress,
    }
}

#[tauri::command]
pub async fn bootstrap(app: AppHandle, state: State<'_, Arc<AppState>>) -> AppResult<Bootstrap> {
    let state = state.inner().clone();
    Ok(build_bootstrap(&app, &state).await)
}

#[tauri::command]
pub async fn detect_meeting() -> AppResult<MeetingStatus> {
    tauri::async_runtime::spawn_blocking(capture::detect_tencent_meeting)
        .await
        .map_err(|e| format!("检测腾讯会议失败：{e}"))
}

#[tauri::command]
pub async fn open_tencent_meeting() -> AppResult<()> {
    #[cfg(target_os = "macos")]
    {
        let status = std::process::Command::new("/usr/bin/open")
            .args(["-b", "com.tencent.meeting"])
            .status();
        match status {
            Ok(s) if s.success() => Ok(()),
            _ => {
                // Fall back to the default application name in case the bundle id lookup fails.
                std::process::Command::new("/usr/bin/open")
                    .args(["-a", "TencentMeeting"])
                    .status()
                    .map_err(|e| format!("无法打开腾讯会议：{e}"))
                    .and_then(|s| {
                        if s.success() {
                            Ok(())
                        } else {
                            Err("无法打开腾讯会议，请确认已安装腾讯会议桌面端。".into())
                        }
                    })
            }
        }
    }
    #[cfg(not(target_os = "macos"))]
    {
        Err("当前平台不支持自动打开腾讯会议，请手动启动。".into())
    }
}

#[tauri::command]
pub async fn start_recording(
    app: AppHandle,
    state: State<'_, Arc<AppState>>,
    source: SourceKind,
    include_mic: bool,
) -> AppResult<RecordingStartInfo> {
    let state = state.inner().clone();
    let _gate = state.recording_gate.lock().await;
    if state
        .recorder
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .is_some()
    {
        return Err("已有一段录音正在进行，请先完成或放弃它。".into());
    }
    let settings = state.settings_snapshot();
    let live_model_path = if settings.live_preview
        && settings.transcription.engine == TranscriptionEngineKind::Local
    {
        crate::transcribe::resolve_local_model(&settings, &state.store.models_dir())
    } else {
        None
    };
    let language = settings.transcription.language.clone();
    let recording_id = Uuid::new_v4().to_string();
    let session_id = Uuid::new_v4().to_string();
    let record_dir = state.store.ensure_record_dir(&recording_id)?;
    let wav_path = record_dir.join("audio.wav");
    crate::mini::clear_preview(&state);
    let requested_source = source.clone();
    let app_for_start = app.clone();
    let id_for_start = recording_id.clone();
    let session_for_start = session_id.clone();
    let result = tauri::async_runtime::spawn_blocking(move || {
        capture::start_capture_thread(
            app_for_start,
            id_for_start,
            session_for_start,
            source,
            include_mic,
            wav_path,
            live_model_path,
            language,
        )
    })
    .await
    .map_err(|e| format!("启动录音任务失败：{e}"))?;

    let active = match result {
        Ok(active) => active,
        Err(err) => {
            let _ = std::fs::remove_dir_all(&record_dir);
            return Err(err);
        }
    };
    let replaced = state
        .recorder
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .replace(active);
    if replaced.is_some() {
        let _ = std::fs::remove_dir_all(&record_dir);
        return Err("保存录音会话失败：已有录音会话存在。".into());
    }
    // Persist the requested source (not the effective fallback) as the last used source.
    let mut new_settings = state.settings_snapshot();
    new_settings.last_source = requested_source;
    let _ = state.replace_settings(new_settings);
    let info = state
        .recorder
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .as_ref()
        .map(|r| r.info.clone())
        .ok_or_else(|| "录音会话意外丢失。".to_string())?;
    let _ = recording_id;
    Ok(info)
}

#[tauri::command]
pub fn pause_recording(state: State<'_, Arc<AppState>>) -> AppResult<()> {
    let guard = state.recorder.lock().unwrap_or_else(|e| e.into_inner());
    let active = guard
        .as_ref()
        .ok_or_else(|| "当前没有正在进行的录音。".to_string())?;
    active.controls.paused.store(true, Ordering::Relaxed);
    Ok(())
}

#[tauri::command]
pub fn resume_recording(state: State<'_, Arc<AppState>>) -> AppResult<()> {
    let guard = state.recorder.lock().unwrap_or_else(|e| e.into_inner());
    let active = guard
        .as_ref()
        .ok_or_else(|| "当前没有正在进行的录音。".to_string())?;
    active.controls.paused.store(false, Ordering::Relaxed);
    Ok(())
}

async fn stop_recording_inner(app: AppHandle, state: Arc<AppState>) -> AppResult<RecordingSummary> {
    let _gate = state.recording_gate.lock().await;
    let active = state
        .recorder
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .take()
        .ok_or_else(|| "当前没有正在进行的录音。".to_string())?;
    let info = active.info;
    let controls = active.controls;
    controls.live_abort.store(true, Ordering::Relaxed);
    controls.stop.store(true, Ordering::Relaxed);
    let handle = controls
        .handle
        .ok_or_else(|| "录音线程不可用。".to_string())?;
    let record_dir = state.store.record_dir(&info.recording_id);
    let joined = tauri::async_runtime::spawn_blocking(move || handle.join()).await;
    let loop_result = match joined {
        Ok(Ok(Ok(result))) => result,
        Ok(Ok(Err(err))) => {
            let _ = std::fs::remove_dir_all(&record_dir);
            return Err(err);
        }
        Ok(Err(_)) => {
            let _ = std::fs::remove_dir_all(&record_dir);
            return Err("录音线程异常退出，录音未能保存。请重试。".into());
        }
        Err(err) => {
            let _ = std::fs::remove_dir_all(&record_dir);
            return Err(format!("等待录音结束失败：{err}"));
        }
    };
    if loop_result.discarded {
        let _ = std::fs::remove_dir_all(&record_dir);
        return Err("录音已放弃。".into());
    }
    if loop_result.frames == 0 || loop_result.duration_ms < 600 {
        let _ = std::fs::remove_dir_all(&record_dir);
        return Err("录音太短，没有保存。请至少录制 1 秒后重试。".into());
    }

    let wav_path = state.store.audio_path(&info.recording_id);
    let wav_for_peaks = wav_path.clone();
    let peaks = tauri::async_runtime::spawn_blocking(move || {
        audio::compute_waveform_peaks(&wav_for_peaks, 96).unwrap_or_default()
    })
    .await
    .unwrap_or_default();

    let now = now_iso();
    let summary = RecordingSummary {
        id: info.recording_id.clone(),
        title: jobs::default_title(&info.source, &short_local_now()),
        source: info.source.clone(),
        created_at: now.clone(),
        duration_ms: loop_result.duration_ms,
        status: RecordingStatus::Transcribing,
        summary: String::new(),
        word_count: 0,
        topic_count: 0,
        action_count: 0,
        action_done_count: 0,
        agent_label: None,
        error: None,
        notice: loop_result.capture_error.as_ref().map(|e| {
            minutes::truncate_chars(&format!("录音过程中出现异常，已保存可用的部分：{e}"), 300)
        }),
        title_locked: false,
        has_audio: wav_path.is_file(),
        updated_at: now,
    };
    state.store.insert(summary.clone())?;
    let _ = state.store.save_waveform(&info.recording_id, &peaks);
    let _ = app.emit("recording:updated", &summary);
    jobs::spawn_job(
        app.clone(),
        state.clone(),
        info.recording_id.clone(),
        Work::Retry,
    );
    Ok(summary)
}

#[tauri::command]
pub async fn stop_recording(
    app: AppHandle,
    state: State<'_, Arc<AppState>>,
) -> AppResult<RecordingSummary> {
    stop_recording_inner(app, state.inner().clone()).await
}

#[tauri::command]
pub async fn stop_recording_from_mini(
    app: AppHandle,
    state: State<'_, Arc<AppState>>,
) -> AppResult<RecordingSummary> {
    let result = stop_recording_inner(app.clone(), state.inner().clone()).await;
    // The main window owns the detail view and overlay lifecycle; let it react even while
    // minimized so the finished recording opens as soon as the user returns.
    match &result {
        Ok(summary) => {
            let _ = app.emit("mini:recording-stopped", summary);
        }
        Err(message) => {
            let _ = app.emit("mini:recording-failed", message);
        }
    }
    result
}

#[tauri::command]
pub fn mini_snapshot(state: State<'_, Arc<AppState>>) -> MiniRecorderSnapshot {
    let guard = state.recorder.lock().unwrap_or_else(|e| e.into_inner());
    match guard.as_ref() {
        Some(active) => MiniRecorderSnapshot {
            active: true,
            info: Some(active.info.clone()),
            paused: active.controls.paused.load(Ordering::Relaxed),
            preview: crate::mini::latest_preview(&state),
        },
        None => MiniRecorderSnapshot {
            active: false,
            info: None,
            paused: false,
            preview: None,
        },
    }
}

#[tauri::command]
pub fn focus_main_window(app: AppHandle) {
    crate::menu::show_main_window(&app);
    crate::mini::hide(&app);
}

#[tauri::command]
pub async fn discard_recording(state: State<'_, Arc<AppState>>) -> AppResult<()> {
    let state = state.inner().clone();
    let _gate = state.recording_gate.lock().await;
    let Some(active) = state
        .recorder
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .take()
    else {
        return Ok(());
    };
    let id = active.info.recording_id.clone();
    active.controls.live_abort.store(true, Ordering::Relaxed);
    active.controls.discard.store(true, Ordering::Relaxed);
    active.controls.stop.store(true, Ordering::Relaxed);
    if let Some(handle) = active.controls.handle {
        let _ = tauri::async_runtime::spawn_blocking(move || handle.join()).await;
    }
    let dir = state.store.record_dir(&id);
    let _ = std::fs::remove_dir_all(dir);
    Ok(())
}

fn allowed_import_extension(path: &Path) -> bool {
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_ascii_lowercase())
        .unwrap_or_default();
    matches!(
        ext.as_str(),
        "wav"
            | "mp3"
            | "m4a"
            | "aac"
            | "flac"
            | "ogg"
            | "opus"
            | "mp4"
            | "mov"
            | "m4v"
            | "mkv"
            | "webm"
            | "caf"
            | "aiff"
            | "aif"
            | "wma"
            | "amr"
            | "3gp"
    )
}

#[tauri::command]
pub async fn import_audio(
    app: AppHandle,
    state: State<'_, Arc<AppState>>,
    paths: Vec<String>,
) -> AppResult<Vec<String>> {
    let state = state.inner().clone();
    if paths.is_empty() {
        return Err("请选择至少一个音频或视频文件。".into());
    }
    if state
        .recorder
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .is_some()
    {
        return Err("请先完成或放弃当前录音，再导入文件。".into());
    }
    let mut validated: Vec<PathBuf> = Vec::new();
    for raw in &paths {
        let path = PathBuf::from(raw);
        if !path.is_file() {
            return Err(format!("找不到文件：{}", path.display()));
        }
        if !allowed_import_extension(&path) {
            let name = path.file_name().and_then(|n| n.to_str()).unwrap_or(raw);
            return Err(format!("「{name}」不是支持的音频或视频文件。"));
        }
        validated.push(path);
    }
    let mut ids = Vec::new();
    for path in validated {
        let id = Uuid::new_v4().to_string();
        let summary = RecordingSummary {
            id: id.clone(),
            title: crate::state::file_stem_name(&path),
            source: SourceKind::Import,
            created_at: now_iso(),
            duration_ms: 0,
            status: RecordingStatus::Transcribing,
            summary: String::new(),
            word_count: 0,
            topic_count: 0,
            action_count: 0,
            action_done_count: 0,
            agent_label: None,
            error: None,
            notice: None,
            title_locked: false,
            has_audio: false,
            updated_at: now_iso(),
        };
        state.store.insert(summary.clone())?;
        let _ = app.emit("recording:updated", &summary);
        jobs::spawn_job(
            app.clone(),
            state.clone(),
            id.clone(),
            Work::Import { source_path: path },
        );
        ids.push(id);
    }
    Ok(ids)
}

async fn make_detail(state: &AppState, id: &str) -> AppResult<RecordingDetail> {
    let summary = state
        .store
        .get(id)
        .ok_or_else(|| "录音不存在或已被删除。".to_string())?;
    let transcript = state.store.load_transcript(id);
    let minutes_doc = state.store.load_minutes(id);
    let audio_path = state.store.stored_audio_path(id);
    let mut summary = summary;
    summary.has_audio = audio_path.is_some();
    let wav_path = state.store.audio_path(id);
    let mut waveform = state.store.load_waveform(id);
    if waveform.is_empty() && wav_path.is_file() {
        let wav = wav_path;
        waveform = tauri::async_runtime::spawn_blocking(move || {
            audio::compute_waveform_peaks(&wav, 96).unwrap_or_default()
        })
        .await
        .unwrap_or_default();
        if !waveform.is_empty() {
            let _ = state.store.save_waveform(id, &waveform);
        }
    }
    let settings = state.settings_snapshot();
    let recommended_template = minutes_doc
        .as_ref()
        .map(|m| m.template_id.clone())
        .unwrap_or(settings.default_template.clone());
    Ok(RecordingDetail {
        summary,
        transcript,
        minutes: minutes_doc,
        audio_path: audio_path
            .map(|path| path.to_string_lossy().into_owned())
            .unwrap_or_default(),
        waveform,
        recommended_template,
    })
}

#[tauri::command]
pub async fn get_recording(
    state: State<'_, Arc<AppState>>,
    id: String,
) -> AppResult<RecordingDetail> {
    let state = state.inner().clone();
    make_detail(&state, &id).await
}

#[tauri::command]
pub async fn delete_recording(
    app: AppHandle,
    state: State<'_, Arc<AppState>>,
    id: String,
) -> AppResult<()> {
    let state = state.inner().clone();
    state
        .cancelled_jobs
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .insert(id.clone());
    state.store.remove(&id)?;
    state
        .progress
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .remove(&id);
    let _ = app.emit("recording:deleted", &id);
    Ok(())
}

#[tauri::command]
pub async fn delete_recording_audio(
    app: AppHandle,
    state: State<'_, Arc<AppState>>,
    id: String,
) -> AppResult<RecordingDetail> {
    ensure_not_busy(&state, &id)?;
    let _permit = state
        .pipeline_sem
        .acquire()
        .await
        .map_err(|e| e.to_string())?;
    ensure_not_busy(&state, &id)?;
    state.store.remove_audio(&id)?;
    let has_audio = state.store.stored_audio_path(&id).is_some();
    if let Some(updated) = state
        .store
        .update(&id, |summary| summary.has_audio = has_audio)?
    {
        let _ = app.emit("recording:updated", &updated);
    }
    make_detail(&state, &id).await
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StorageUsage {
    total_bytes: u64,
    audio_bytes: u64,
    model_bytes: u64,
}

#[tauri::command]
pub async fn storage_usage(state: State<'_, Arc<AppState>>) -> AppResult<StorageUsage> {
    let root = state.data_dir.clone();
    tauri::async_runtime::spawn_blocking(move || {
        fn total(path: &Path, include_file: &impl Fn(&Path) -> bool) -> u64 {
            let Ok(meta) = std::fs::symlink_metadata(path) else {
                return 0;
            };
            if meta.is_file() {
                return if include_file(path) { meta.len() } else { 0 };
            }
            if !meta.is_dir() {
                return 0;
            }
            std::fs::read_dir(path)
                .into_iter()
                .flatten()
                .flatten()
                .map(|entry| total(&entry.path(), include_file))
                .fold(0, u64::saturating_add)
        }
        Ok(StorageUsage {
            total_bytes: total(&root, &|_| true),
            audio_bytes: total(&root.join("library"), &|path| {
                path.file_name()
                    .is_some_and(|name| name == "audio.wav" || name == "audio.m4a")
            }),
            model_bytes: total(&root.join("models"), &|_| true),
        })
    })
    .await
    .map_err(|e| format!("统计存储占用失败：{e}"))?
}

#[tauri::command]
pub async fn has_saved_key(
    state: State<'_, Arc<AppState>>,
    provider_id: String,
    cloud: bool,
) -> AppResult<bool> {
    let state = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let key = if cloud {
            stt_secret_key(&provider_id)
        } else {
            agent_secret_key(&provider_id)
        };
        state.secrets.get(&key).is_some()
    })
    .await
    .map_err(|e| format!("读取密钥状态失败：{e}"))
}

#[tauri::command]
pub async fn rename_recording(
    app: AppHandle,
    state: State<'_, Arc<AppState>>,
    id: String,
    title: String,
) -> AppResult<RecordingSummary> {
    let state = state.inner().clone();
    let trimmed = title.trim();
    if trimmed.is_empty() {
        return Err("标题不能为空。".into());
    }
    if trimmed.chars().count() > 80 {
        return Err("标题不能超过 80 个字。".into());
    }
    let updated = state
        .store
        .update(&id, |summary| {
            summary.title = trimmed.to_string();
            summary.title_locked = true;
        })?
        .ok_or_else(|| "录音不存在或已被删除。".to_string())?;
    let _ = app.emit("recording:updated", &updated);
    Ok(updated)
}

#[tauri::command]
pub async fn set_action_done(
    app: AppHandle,
    state: State<'_, Arc<AppState>>,
    id: String,
    action_id: String,
    done: bool,
) -> AppResult<MinutesDocument> {
    let state = state.inner().clone();
    let mut doc = state
        .store
        .load_minutes(&id)
        .ok_or_else(|| "还没有生成纪要。".to_string())?;
    let item = doc
        .action_items
        .iter_mut()
        .find(|a| a.id == action_id)
        .ok_or_else(|| "找不到这个行动项，纪要可能已经更新。".to_string())?;
    item.done = done;
    state.store.save_minutes(&id, &doc)?;
    let done_count = doc.action_items.iter().filter(|a| a.done).count();
    let action_count = doc.action_items.len();
    let updated = state.store.update(&id, |summary| {
        summary.action_done_count = done_count;
        summary.action_count = action_count;
    })?;
    if let Some(summary) = updated {
        let _ = app.emit("recording:updated", &summary);
    }
    Ok(doc)
}

#[tauri::command]
pub async fn save_transcript(
    app: AppHandle,
    state: State<'_, Arc<AppState>>,
    id: String,
    segments: Vec<TranscriptSegment>,
) -> AppResult<RecordingDetail> {
    let state = state.inner().clone();
    let existing = state
        .store
        .load_transcript(&id)
        .ok_or_else(|| "还没有可编辑的转写内容。".to_string())?;
    let mut cleaned: Vec<TranscriptSegment> = Vec::new();
    for seg in segments {
        let text = seg.text.trim().to_string();
        if text.is_empty() {
            continue;
        }
        let start_ms = seg.start_ms.min(seg.end_ms);
        let end_ms = seg.end_ms.max(seg.start_ms);
        cleaned.push(TranscriptSegment {
            start_ms,
            end_ms,
            text,
        });
    }
    if cleaned.is_empty() {
        return Err("转写内容不能为空。如果整段录音没有可用内容，可以直接删除这条录音。".into());
    }
    let text = cleaned
        .iter()
        .map(|s| s.text.trim())
        .collect::<Vec<_>>()
        .join("\n");
    let transcript = Transcript {
        text,
        language: existing.language,
        engine: existing.engine,
        segments: cleaned,
        created_at: existing.created_at,
        edited: true,
    };
    if state.store.get(&id).is_none() {
        return Err("录音不存在或已被删除。".into());
    }
    state.store.save_transcript(&id, &transcript)?;
    let words = transcript.word_count();
    let updated = state.store.update(&id, |summary| {
        summary.word_count = words;
        summary.notice = Some("转写已保存。如果修改较大，可以重新生成纪要。".into());
    })?;
    if let Some(summary) = updated {
        let _ = app.emit("recording:updated", &summary);
    }
    make_detail(&state, &id).await
}

fn ensure_not_busy(state: &AppState, id: &str) -> AppResult<RecordingSummary> {
    let summary = state
        .store
        .get(id)
        .ok_or_else(|| "录音不存在或已被删除。".to_string())?;
    if summary.status.is_busy() {
        return Err("这段录音正在处理中，请稍候。".into());
    }
    Ok(summary)
}

#[tauri::command]
pub async fn retry_recording(
    app: AppHandle,
    state: State<'_, Arc<AppState>>,
    id: String,
) -> AppResult<()> {
    let state = state.inner().clone();
    ensure_not_busy(&state, &id)?;
    state.store.update(&id, |summary| {
        summary.error = None;
        summary.notice = None;
    })?;
    jobs::spawn_job(app, state, id, Work::Retry);
    Ok(())
}

#[tauri::command]
pub async fn regenerate_minutes(
    app: AppHandle,
    state: State<'_, Arc<AppState>>,
    id: String,
    template_id: Option<String>,
) -> AppResult<()> {
    let state = state.inner().clone();
    ensure_not_busy(&state, &id)?;
    if state.store.load_transcript(&id).is_none() {
        return Err("还没有转写内容，请先生成转写。".into());
    }
    if let Some(template) = &template_id {
        if minutes::template_by_id(template).is_none() {
            return Err(format!("未知的纪要风格：{template}"));
        }
    }
    jobs::spawn_job(app, state, id, Work::Regenerate { template_id });
    Ok(())
}

#[tauri::command]
pub async fn transcribe_recording(
    app: AppHandle,
    state: State<'_, Arc<AppState>>,
    id: String,
) -> AppResult<()> {
    let state = state.inner().clone();
    ensure_not_busy(&state, &id)?;
    if state.store.stored_audio_path(&id).is_none() {
        return Err("找不到音频文件，无法重新转写。".into());
    }
    state.store.update(&id, |summary| {
        summary.error = None;
        summary.notice = None;
    })?;
    jobs::spawn_job(app, state, id, Work::Retranscribe);
    Ok(())
}

fn render_minutes_content(state: &AppState, id: &str, format: &str) -> AppResult<(String, String)> {
    let summary = state
        .store
        .get(id)
        .ok_or_else(|| "录音不存在或已被删除。".to_string())?;
    let doc = state
        .store
        .load_minutes(id)
        .ok_or_else(|| "还没有生成纪要，先生成后再导出。".to_string())?;
    let filename = export::sanitize_filename(&doc.title);
    let content = match format {
        "markdown" | "md" => {
            let mut md = minutes::markdown_for_minutes(&doc);
            md.push_str(&format!(
                "\n> 录音来源：{} · 时长 {}\n",
                summary.source.label(),
                export::format_duration(summary.duration_ms)
            ));
            md
        }
        "html" => export::render_html(&doc, &ExportMeta::from_summary(&summary)),
        other => return Err(format!("不支持的导出格式：{other}")),
    };
    Ok((content, filename))
}

#[tauri::command]
pub fn render_minutes(
    state: State<'_, Arc<AppState>>,
    id: String,
    format: String,
) -> AppResult<String> {
    render_minutes_content(&state, &id, &format).map(|(content, _)| content)
}

#[tauri::command]
pub fn export_minutes(
    state: State<'_, Arc<AppState>>,
    id: String,
    format: String,
    path: String,
) -> AppResult<String> {
    let mut target = PathBuf::from(path.trim());
    if target.as_os_str().is_empty() {
        return Err("请选择导出位置。".into());
    }
    if format == "docx" {
        let summary = state.store.get(&id).ok_or("录音不存在或已被删除。")?;
        let doc = state
            .store
            .load_minutes(&id)
            .ok_or("还没有生成纪要，先生成后再导出。")?;
        if !target
            .extension()
            .is_some_and(|ext| ext.eq_ignore_ascii_case("docx"))
        {
            target.set_extension("docx");
        }
        let bytes = crate::word::render(&doc, &summary.title)?;
        export::write_export_bytes(&target, &bytes)?;
    } else {
        let (content, _) = render_minutes_content(&state, &id, &format)?;
        export::write_export(&target, &content)?;
    }
    Ok(target.to_string_lossy().to_string())
}

#[tauri::command]
pub fn open_path(path: String) -> AppResult<()> {
    let target = PathBuf::from(path.trim());
    if !target.exists() {
        return Err("文件不存在，可能已被移动或删除。".into());
    }
    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("/usr/bin/open")
            .arg(&target)
            .spawn()
            .map(|_| ())
            .map_err(|e| format!("无法打开文件：{e}"))
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = target;
        Err("当前平台暂不支持自动打开文件，请手动打开。".into())
    }
}

#[tauri::command]
pub fn reveal_path(path: String) -> AppResult<()> {
    let target = PathBuf::from(path.trim());
    if !target.exists() {
        return Err("文件或目录不存在。".into());
    }
    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("/usr/bin/open")
            .args(["-R"])
            .arg(&target)
            .spawn()
            .map(|_| ())
            .map_err(|e| format!("无法在访达中显示：{e}"))
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = target;
        Err("当前平台暂不支持在文件管理器中显示。".into())
    }
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveAgentPayload {
    pub agent: AgentConfig,
    pub auto_summarize: bool,
    pub default_template: String,
    #[serde(default)]
    pub api_key: Option<String>,
    #[serde(default)]
    pub clear_api_key: bool,
}

#[tauri::command]
pub async fn save_agent_settings(
    app: AppHandle,
    state: State<'_, Arc<AppState>>,
    payload: SaveAgentPayload,
) -> AppResult<Bootstrap> {
    let state = state.inner().clone();
    settings::validate_agent_config(&payload.agent)?;
    if minutes::template_by_id(&payload.default_template).is_none() {
        return Err("未知的纪要风格。".into());
    }
    let mut next = state.settings_snapshot();
    next.agent = payload.agent.clone();
    next.auto_summarize = payload.auto_summarize;
    next.default_template = payload.default_template;
    if payload.clear_api_key {
        state
            .secrets
            .delete(&agent_secret_key(&payload.agent.provider_id))?;
    } else if let Some(key) = payload
        .api_key
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        state
            .secrets
            .set(&agent_secret_key(&payload.agent.provider_id), key)?;
    }
    state.replace_settings(next)?;
    Ok(build_bootstrap(&app, &state).await)
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveTranscriptionPayload {
    pub transcription: TranscriptionConfig,
    #[serde(default)]
    pub cloud_api_key: Option<String>,
    #[serde(default)]
    pub clear_cloud_api_key: bool,
}

#[tauri::command]
pub async fn save_transcription_settings(
    app: AppHandle,
    state: State<'_, Arc<AppState>>,
    payload: SaveTranscriptionPayload,
) -> AppResult<Bootstrap> {
    let state = state.inner().clone();
    let mut transcription = payload.transcription;
    // When switching presets the frontend fills base URL and model, but keep sane fallbacks here.
    if let Some(preset) = settings::stt_preset_by_id(&transcription.cloud_provider_id) {
        if !preset.base_url.is_empty() && transcription.cloud_base_url.trim().is_empty() {
            transcription.cloud_base_url = preset.base_url.clone();
        }
        if !preset.model.is_empty() && transcription.cloud_model.trim().is_empty() {
            transcription.cloud_model = preset.model.clone();
        }
    } else {
        return Err("未知的云端转写平台。".into());
    }
    settings::validate_transcription_config(&transcription)?;
    let mut next = state.settings_snapshot();
    let key_changed_clear = payload.clear_cloud_api_key;
    if key_changed_clear {
        state
            .secrets
            .delete(&stt_secret_key(&transcription.cloud_provider_id))?;
    } else if let Some(key) = payload
        .cloud_api_key
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        state
            .secrets
            .set(&stt_secret_key(&transcription.cloud_provider_id), key)?;
    }
    next.transcription = transcription;
    state.replace_settings(next)?;
    Ok(build_bootstrap(&app, &state).await)
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveShortcutsPayload {
    pub shortcuts: Shortcuts,
}

#[tauri::command]
pub async fn save_shortcuts(
    app: AppHandle,
    state: State<'_, Arc<AppState>>,
    payload: SaveShortcutsPayload,
) -> AppResult<Bootstrap> {
    let state = state.inner().clone();
    let normalized = shortcut_binding::apply_shortcuts(&app, &state, &payload.shortcuts)?;
    let mut next = state.settings_snapshot();
    next.shortcuts = normalized;
    state.replace_settings(next)?;
    Ok(build_bootstrap(&app, &state).await)
}

#[tauri::command]
pub fn set_shortcut_capture(
    app: AppHandle,
    state: State<'_, Arc<AppState>>,
    active: bool,
) -> AppResult<()> {
    shortcut_binding::set_shortcut_capture(&app, &state, active)
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SavePreferencesPayload {
    pub live_preview: bool,
    #[serde(default)]
    pub show_menu_bar_icon: Option<bool>,
    #[serde(default)]
    pub show_dock_icon: Option<bool>,
}

#[tauri::command]
pub async fn save_preferences(
    app: AppHandle,
    state: State<'_, Arc<AppState>>,
    payload: SavePreferencesPayload,
) -> AppResult<Bootstrap> {
    let state = state.inner().clone();
    let mut next = state.settings_snapshot();
    next.live_preview = payload.live_preview;
    if let Some(show) = payload.show_menu_bar_icon {
        next.show_menu_bar_icon = show;
    }
    if let Some(show) = payload.show_dock_icon {
        next.show_dock_icon = show;
    }
    let show_menu_bar_icon = next.show_menu_bar_icon;
    let show_dock_icon = next.show_dock_icon;
    state.replace_settings(next)?;
    crate::menu::apply_visibility(&app, show_menu_bar_icon, show_dock_icon);
    Ok(build_bootstrap(&app, &state).await)
}

#[tauri::command]
pub async fn test_agent(
    state: State<'_, Arc<AppState>>,
    config: AgentConfig,
    api_key: Option<String>,
) -> AppResult<TestResult> {
    let state = state.inner().clone();
    Ok(agent::test_agent(&state.http, &config, &state.secrets, api_key.as_deref()).await)
}

#[tauri::command]
pub async fn list_agent_models(
    state: State<'_, Arc<AppState>>,
    config: AgentConfig,
    api_key: Option<String>,
) -> AppResult<Vec<String>> {
    let state = state.inner().clone();
    agent::list_models(&state.http, &config, &state.secrets, api_key.as_deref()).await
}

#[tauri::command]
pub async fn download_model(
    app: AppHandle,
    state: State<'_, Arc<AppState>>,
    model_id: String,
) -> AppResult<()> {
    let state = state.inner().clone();
    model_manager::start_download(app, state, model_id)
}

#[tauri::command]
pub fn cancel_model_download(state: State<'_, Arc<AppState>>, model_id: String) -> AppResult<()> {
    model_manager::cancel_download(&state, &model_id)
}

#[tauri::command]
pub async fn delete_model(
    app: AppHandle,
    state: State<'_, Arc<AppState>>,
    model_id: String,
) -> AppResult<Bootstrap> {
    let state = state.inner().clone();
    model_manager::delete_model(&state, &model_id)?;
    Ok(build_bootstrap(&app, &state).await)
}
