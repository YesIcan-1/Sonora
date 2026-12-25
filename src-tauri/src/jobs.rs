use crate::agent::{self, ChatMessage, CompletionOptions};
use crate::audio;
use crate::minutes;
use crate::models::{
    AppResult, JobProgress, MinutesDocument, RecordingStatus, RecordingSummary, SourceKind,
    Transcript,
};
use crate::settings::{AppSettings, TranscriptionEngineKind};
use crate::state::AppState;
use crate::transcribe;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicI32, Ordering};
use std::sync::Arc;
use tauri::{AppHandle, Emitter};

#[derive(Clone, Debug)]
pub enum Work {
    Import { source_path: PathBuf },
    Retry,
    Regenerate { template_id: Option<String> },
    Retranscribe,
}

pub fn spawn_job(app: AppHandle, state: Arc<AppState>, id: String, work: Work) {
    tauri::async_runtime::spawn(async move {
        run_job(app, state, id, work).await;
    });
}

#[allow(clippy::too_many_arguments)]
fn emit_progress(
    app: &AppHandle,
    state: &AppState,
    id: &str,
    stage: &str,
    progress: f64,
    message: impl Into<String>,
    active: bool,
    error: Option<String>,
) {
    let payload = JobProgress {
        recording_id: id.to_string(),
        stage: stage.to_string(),
        progress: progress.clamp(0.0, 1.0),
        message: message.into(),
        active,
        error,
    };
    state.set_progress(payload.clone());
    let _ = app.emit("job:progress", &payload);
}

fn update_and_emit<F>(
    app: &AppHandle,
    state: &AppState,
    id: &str,
    f: F,
) -> AppResult<Option<RecordingSummary>>
where
    F: FnOnce(&mut RecordingSummary),
{
    let updated = state.store.update(id, f)?;
    if let Some(summary) = updated.as_ref() {
        let _ = app.emit("recording:updated", summary);
    }
    Ok(updated)
}

fn short_summary(text: &str, max: usize) -> String {
    let flattened = text.split_whitespace().collect::<Vec<_>>().join(" ");
    minutes::truncate_chars(&flattened, max)
}

fn finish_failure(app: &AppHandle, state: &AppState, id: &str, err: String) {
    if state.is_cancelled(id) || state.store.get(id).is_none() {
        return;
    }
    let has_transcript = state.store.load_transcript(id).is_some();
    let has_minutes = state.store.load_minutes(id).is_some();
    let failed_hard = !has_transcript && !has_minutes;
    let notice_text = format!("上次操作未完成：{}", minutes::truncate_chars(&err, 260));
    let _ = update_and_emit(app, state, id, |summary| {
        if failed_hard {
            summary.status = RecordingStatus::Failed;
            summary.error = Some(minutes::truncate_chars(&err, 700));
            summary.notice = None;
        } else {
            summary.status = if has_minutes {
                RecordingStatus::Ready
            } else {
                RecordingStatus::Transcribed
            };
            summary.error = None;
            summary.notice = Some(notice_text.clone());
        }
    });
    emit_progress(app, state, id, "error", 0.0, "处理未完成", false, Some(err));
}

async fn run_job(app: AppHandle, state: Arc<AppState>, id: String, work: Work) {
    if state.is_cancelled(&id) || state.store.get(&id).is_none() {
        return;
    }
    let initial_status = match &work {
        Work::Import { .. } | Work::Retranscribe => RecordingStatus::Transcribing,
        Work::Retry => {
            if state.store.load_transcript(&id).is_some() {
                RecordingStatus::Generating
            } else {
                RecordingStatus::Transcribing
            }
        }
        Work::Regenerate { .. } => RecordingStatus::Generating,
    };
    let _ = update_and_emit(&app, &state, &id, |summary| {
        summary.status = initial_status.clone();
        summary.error = None;
        summary.notice = None;
    });
    emit_progress(
        &app,
        &state,
        &id,
        "queued",
        0.0,
        "排队等待处理…",
        true,
        None,
    );

    let permit = match state.pipeline_sem.clone().acquire_owned().await {
        Ok(permit) => permit,
        Err(_) => return,
    };
    if state.is_cancelled(&id) || state.store.get(&id).is_none() {
        drop(permit);
        return;
    }

    let settings = state.settings_snapshot();
    let result = run_job_inner(&app, &state, &id, &work, &settings).await;
    drop(permit);

    if let Err(err) = result {
        if !state.is_cancelled(&id) {
            finish_failure(&app, &state, &id, err);
        }
    }
}

async fn run_job_inner(
    app: &AppHandle,
    state: &Arc<AppState>,
    id: &str,
    work: &Work,
    settings: &AppSettings,
) -> AppResult<()> {
    let existing_minutes = state.store.load_minutes(id);
    let existing_template = existing_minutes.as_ref().map(|m| m.template_id.clone());
    let had_minutes = existing_minutes.is_some();

    match work {
        Work::Import { source_path } => {
            prepare_import(app, state, id, source_path).await?;
            let transcript = run_transcription(app, state, id, settings).await?;
            let template = settings.default_template.clone();
            maybe_summarize_after_transcription(
                app,
                state,
                id,
                settings,
                &transcript,
                &template,
                false,
            )
            .await?;
        }
        Work::Retry => {
            let has_transcript = state
                .store
                .load_transcript(id)
                .map(|t| !t.text.trim().is_empty() && !t.segments.is_empty())
                .unwrap_or(false);
            if has_transcript {
                let transcript = state.store.load_transcript(id).unwrap();
                let template =
                    existing_template.unwrap_or_else(|| settings.default_template.clone());
                maybe_summarize_after_transcription(
                    app,
                    state,
                    id,
                    settings,
                    &transcript,
                    &template,
                    had_minutes,
                )
                .await?;
            } else {
                ensure_audio(state, id)?;
                let transcript = run_transcription(app, state, id, settings).await?;
                let template = settings.default_template.clone();
                maybe_summarize_after_transcription(
                    app,
                    state,
                    id,
                    settings,
                    &transcript,
                    &template,
                    false,
                )
                .await?;
            }
        }
        Work::Regenerate { template_id } => {
            let template = template_id
                .clone()
                .or(existing_template)
                .unwrap_or_else(|| settings.default_template.clone());
            run_summarize(app, state, id, settings, &template).await?;
        }
        Work::Retranscribe => {
            ensure_audio(state, id)?;
            let transcript = run_transcription(app, state, id, settings).await?;
            let template = existing_template.unwrap_or_else(|| settings.default_template.clone());
            maybe_summarize_after_transcription(
                app,
                state,
                id,
                settings,
                &transcript,
                &template,
                had_minutes,
            )
            .await?;
        }
    }
    Ok(())
}

fn ensure_audio(state: &AppState, id: &str) -> AppResult<()> {
    if state.store.stored_audio_path(id).is_some() {
        Ok(())
    } else {
        Err("找不到这段录音的音频文件，可能已被移动或删除。".into())
    }
}

/// Upgrade already-transcribed WAV recordings in the background.
pub fn compact_saved_audio(app: AppHandle, state: Arc<AppState>) {
    tauri::async_runtime::spawn(async move {
        for record in state.store.list() {
            if !state.store.audio_path(&record.id).is_file() {
                continue;
            }
            let Ok(_permit) = state.pipeline_sem.acquire().await else {
                return;
            };
            let ready = state
                .store
                .get(&record.id)
                .is_some_and(|record| !record.status.is_busy());
            let has_transcript = state
                .store
                .load_transcript(&record.id)
                .is_some_and(|t| !t.text.trim().is_empty() && !t.segments.is_empty());
            if ready && has_transcript && !state.is_cancelled(&record.id) {
                match compact_recording(&state, &record.id).await {
                    Ok(true) => {
                        let _ = update_and_emit(&app, &state, &record.id, |_| {});
                    }
                    Ok(false) => {}
                    Err(err) => eprintln!("[sonora] 历史音频压缩未完成：{err}"),
                }
            }
        }
    });
}

async fn compact_recording(state: &AppState, id: &str) -> AppResult<bool> {
    let input = state.store.audio_path(id);
    if !input.is_file() {
        return Ok(false);
    }
    let output = state.store.compressed_audio_path(id);
    tauri::async_runtime::spawn_blocking(move || audio::compress_wav(&input, &output))
        .await
        .map_err(|e| format!("压缩任务异常终止：{e}"))?
}

async fn prepare_import(
    app: &AppHandle,
    state: &Arc<AppState>,
    id: &str,
    source_path: &Path,
) -> AppResult<()> {
    emit_progress(
        app,
        state,
        id,
        "preparing",
        0.02,
        "正在解码音频…",
        true,
        None,
    );
    let src = source_path.to_path_buf();
    let dest = state.store.audio_path(id);
    let duration_ms =
        tauri::async_runtime::spawn_blocking(move || audio::normalize_audio_file(&src, &dest))
            .await
            .map_err(|e| format!("音频解码任务异常终止：{e}"))??;
    if duration_ms < 500 {
        return Err("音频太短（不足 0.5 秒），无法生成有效转写。".into());
    }
    if state.is_cancelled(id) {
        return Err("任务已取消。".into());
    }
    let wav_for_waveform = state.store.audio_path(id);
    let peaks = tauri::async_runtime::spawn_blocking(move || {
        audio::compute_waveform_peaks(&wav_for_waveform, 96).unwrap_or_default()
    })
    .await
    .unwrap_or_default();
    let _ = state.store.save_waveform(id, &peaks);
    update_and_emit(app, state, id, |summary| {
        summary.duration_ms = duration_ms;
        summary.has_audio = true;
        summary.error = None;
    })?;
    Ok(())
}

struct LocalProgress {
    app: AppHandle,
    state: Arc<AppState>,
    id: String,
    last_step: AtomicI32,
}

impl LocalProgress {
    fn report(&self, fraction: f32) {
        let pct = (fraction.clamp(0.0, 1.0) * 100.0).round() as i32;
        // Throttle to whole percents to avoid flooding IPC during long transcriptions.
        let prev = self.last_step.swap(pct, Ordering::Relaxed);
        if pct == prev || (pct - prev).abs() < 1 && pct != 100 {
            return;
        }
        let progress = 0.06 + 0.56 * (pct as f64 / 100.0);
        emit_progress(
            &self.app,
            &self.state,
            &self.id,
            "transcribing",
            progress,
            format!("本地转写中… {pct}%"),
            true,
            None,
        );
    }
}

async fn run_transcription(
    app: &AppHandle,
    state: &Arc<AppState>,
    id: &str,
    settings: &AppSettings,
) -> AppResult<Transcript> {
    ensure_audio(state, id)?;
    if state.is_cancelled(id) {
        return Err("任务已取消。".into());
    }
    emit_progress(
        app,
        state,
        id,
        "transcribing",
        0.05,
        "正在准备转写引擎…",
        true,
        None,
    );
    let stored = state
        .store
        .stored_audio_path(id)
        .ok_or("找不到音频文件。")?;
    let decoded = tauri::async_runtime::spawn_blocking(move || audio::transcription_wav(stored))
        .await
        .map_err(|e| format!("音频解码任务异常终止：{e}"))??;
    let transcript = match settings.transcription.engine {
        TranscriptionEngineKind::Local => {
            let model = transcribe::resolve_local_model(settings, &state.store.models_dir())
                .ok_or_else(|| {
                    "尚未下载本地转写模型。请在「设置 → 本地转写」中下载模型，或先切换到云端转写。"
                        .to_string()
                })?;
            let engine_label = transcribe::local_model_label(&settings.transcription);
            let wav_path = decoded.path.clone();
            let language = settings.transcription.language.clone();
            let progress_bridge = Arc::new(LocalProgress {
                app: app.clone(),
                state: state.clone(),
                id: id.to_string(),
                last_step: AtomicI32::new(-1),
            });
            let reporter = progress_bridge.clone();
            let result = tauri::async_runtime::spawn_blocking(move || {
                let callback = Box::new(move |fraction: f32| reporter.report(fraction));
                match model {
                    transcribe::LocalModel::SenseVoice(path) => crate::sensevoice::transcribe(
                        &path,
                        &wav_path,
                        &language,
                        &engine_label,
                        callback,
                    ),
                    transcribe::LocalModel::Whisper(path) => transcribe::transcribe_local(
                        &path,
                        &wav_path,
                        &language,
                        &engine_label,
                        None,
                        Some(callback),
                    ),
                }
            })
            .await
            .map_err(|e| format!("转写任务异常终止：{e}"))??;
            result
        }
        TranscriptionEngineKind::Cloud => {
            let engine_state = state.clone();
            let reporter_app = app.clone();
            let reporter_state = state.clone();
            let reporter_id = id.to_string();
            let last = Arc::new(AtomicI32::new(-1));
            let progress = Box::new(move |fraction: f32| {
                let pct = (fraction.clamp(0.0, 1.0) * 100.0).round() as i32;
                let prev = last.swap(pct, Ordering::Relaxed);
                if pct == prev {
                    return;
                }
                let progress = 0.06 + 0.56 * (pct as f64 / 100.0);
                emit_progress(
                    &reporter_app,
                    &reporter_state,
                    &reporter_id,
                    "transcribing",
                    progress,
                    if pct >= 92 {
                        "正在解析云端转写结果…".to_string()
                    } else if pct >= 25 {
                        "云端转写中…".to_string()
                    } else {
                        "正在上传音频到转写服务…".to_string()
                    },
                    true,
                    None,
                );
            });
            let wav_path = &decoded.path;
            transcribe::transcribe_cloud(
                &engine_state.http,
                wav_path,
                &engine_state.settings_snapshot().transcription,
                &engine_state.secrets,
                Some(progress),
            )
            .await?
        }
    };
    if state.is_cancelled(id) || state.store.get(id).is_none() {
        return Err("任务已取消。".into());
    }
    if transcript.segments.is_empty() || transcript.text.trim().is_empty() {
        return Err("没有识别到清晰的语音。请检查录音音量或输入来源后重试。".into());
    }
    state.store.save_transcript(id, &transcript)?;
    if state.store.audio_path(id).is_file() && !state.is_cancelled(id) {
        emit_progress(
            app,
            state,
            id,
            "transcribing",
            0.62,
            "正在压缩已转写的音频…",
            true,
            None,
        );
        if let Err(err) = compact_recording(state, id).await {
            eprintln!("[sonora] 音频压缩未完成：{err}");
        }
    }
    let words = transcript.word_count();
    let _ = update_and_emit(app, state, id, |summary| {
        summary.word_count = words;
    })?;
    emit_progress(app, state, id, "transcribing", 0.63, "转写完成", true, None);
    Ok(transcript)
}

async fn maybe_summarize_after_transcription(
    app: &AppHandle,
    state: &Arc<AppState>,
    id: &str,
    settings: &AppSettings,
    _transcript: &Transcript,
    template_id: &str,
    had_minutes: bool,
) -> AppResult<()> {
    let agent_ready = state.agent_ready(settings);
    let should_summarize = agent_ready && (settings.auto_summarize || had_minutes);
    if should_summarize {
        run_summarize(app, state, id, settings, template_id).await
    } else {
        let notice = if settings.auto_summarize && !agent_ready {
            Some("转写已完成。连接 Agent 后即可生成纪要。".to_string())
        } else {
            None
        };
        let _ = update_and_emit(app, state, id, |summary| {
            summary.status = RecordingStatus::Transcribed;
            summary.error = None;
            summary.notice = notice.clone();
        })?;
        emit_progress(
            app,
            state,
            id,
            "done",
            1.0,
            if agent_ready {
                "转写完成"
            } else {
                "转写完成，等待连接 Agent"
            },
            false,
            None,
        );
        Ok(())
    }
}

async fn run_summarize(
    app: &AppHandle,
    state: &Arc<AppState>,
    id: &str,
    settings: &AppSettings,
    template_id: &str,
) -> AppResult<()> {
    if state.is_cancelled(id) {
        return Err("任务已取消。".into());
    }
    let transcript = state
        .store
        .load_transcript(id)
        .ok_or_else(|| "还没有转写内容，无法生成纪要。".to_string())?;
    if transcript.text.trim().is_empty() || transcript.segments.is_empty() {
        return Err("转写内容为空，无法生成纪要。".into());
    }
    if !state.agent_ready(settings) {
        return Err("尚未连接 Agent。请先在「设置 → Agent 与纪要」中配置并测试平台。".into());
    }
    let template_id = minutes::resolve_template_id(template_id);
    let config = &settings.agent;
    let label = agent::agent_label(config);
    let state_snapshot = state
        .store
        .get(id)
        .ok_or_else(|| "录音已被删除。".to_string())?;

    let _ = update_and_emit(app, state, id, |summary| {
        summary.status = RecordingStatus::Generating;
        summary.error = None;
        summary.notice = None;
    })?;
    emit_progress(
        app,
        state,
        id,
        "summarizing",
        0.66,
        "正在整理论点…",
        true,
        None,
    );

    let formatted = minutes::format_transcript_for_prompt(&transcript);
    let chunks = minutes::chunk_transcript(&formatted);
    let condensed = chunks.len() > 1;
    let material: String = if condensed {
        let total = chunks.len();
        let mut notes = String::new();
        for (index, chunk) in chunks.iter().enumerate() {
            if state.is_cancelled(id) {
                return Err("任务已取消。".into());
            }
            let start = 0.66 + (index as f64 / total as f64) * 0.22;
            emit_progress(
                app,
                state,
                id,
                "summarizing",
                start,
                format!("内容较长，正在提炼第 {}/{} 段…", index + 1, total),
                true,
                None,
            );
            let messages = vec![
                ChatMessage::system(minutes::chunk_system_prompt()),
                ChatMessage::user(minutes::chunk_user_prompt(index, total, chunk)),
            ];
            let options = CompletionOptions {
                json_mode: false,
                max_tokens: 1600,
                timeout_secs: 180,
            };
            let note = agent::complete(
                &state.http,
                config,
                &state.secrets,
                None,
                &messages,
                &options,
            )
            .await?;
            notes.push_str(&format!(
                "【片段 {}/{}】\n{}\n\n",
                index + 1,
                total,
                note.trim()
            ));
        }
        notes
    } else {
        formatted
    };

    if state.is_cancelled(id) {
        return Err("任务已取消。".into());
    }
    emit_progress(
        app,
        state,
        id,
        "summarizing",
        0.9,
        "Agent 正在整理纪要…",
        true,
        None,
    );
    let messages = vec![
        ChatMessage::system(minutes::system_prompt(&template_id)),
        ChatMessage::user(minutes::final_user_prompt(&material, condensed)),
    ];
    let options = CompletionOptions {
        json_mode: true,
        max_tokens: 8192,
        timeout_secs: 300,
    };
    let raw = agent::complete(
        &state.http,
        config,
        &state.secrets,
        None,
        &messages,
        &options,
    )
    .await?;
    if state.is_cancelled(id) {
        return Err("任务已取消。".into());
    }

    let fallback_title = state_snapshot.title.clone();
    let doc: MinutesDocument = match minutes::try_parse_minutes(
        &raw,
        &template_id,
        &label,
        &fallback_title,
    ) {
        Some(doc) => doc,
        None => {
            emit_progress(
                app,
                state,
                id,
                "summarizing",
                0.95,
                "正在校正纪要格式…",
                true,
                None,
            );
            let repair_messages = vec![
                ChatMessage::system(
                    "你是 JSON 修复助手。你只输出一个合法的 JSON 对象，不要使用代码块，不要输出任何解释。遵守用户给出的字段结构说明，保留原有信息，不添加原文没有的事实。",
                ),
                ChatMessage::user(minutes::repair_user_prompt(&raw)),
            ];
            let repair_options = CompletionOptions {
                json_mode: true,
                max_tokens: 8192,
                timeout_secs: 180,
            };
            match agent::complete(
                &state.http,
                config,
                &state.secrets,
                None,
                &repair_messages,
                &repair_options,
            )
            .await
            {
                Ok(fixed) => {
                    if let Some(doc) =
                        minutes::try_parse_minutes(&fixed, &template_id, &label, &fallback_title)
                    {
                        doc
                    } else {
                        minutes::parse_minutes(&raw, &template_id, &label, &fallback_title)
                    }
                }
                Err(_) => minutes::parse_minutes(&raw, &template_id, &label, &fallback_title),
            }
        }
    };

    if state.is_cancelled(id) || state.store.get(id).is_none() {
        return Err("任务已取消。".into());
    }
    state.store.save_minutes(id, &doc)?;

    let index_summary = short_summary(&doc.summary, 260);
    let doc_title = doc.title.trim().to_string();
    let topic_count = doc.topics.len();
    let action_count = doc.action_items.len();
    let action_done = doc.action_items.iter().filter(|a| a.done).count();
    let agent_label = doc.generated_by.clone();
    let _ = update_and_emit(app, state, id, |summary| {
        if !summary.title_locked && !doc_title.is_empty() {
            summary.title = doc_title.clone();
        }
        summary.summary = index_summary.clone();
        summary.topic_count = topic_count;
        summary.action_count = action_count;
        summary.action_done_count = action_done;
        summary.agent_label = Some(agent_label.clone());
        summary.status = RecordingStatus::Ready;
        summary.error = None;
        summary.notice = None;
    })?;
    emit_progress(app, state, id, "done", 1.0, "纪要已生成", false, None);
    Ok(())
}

/// Convenience for callers that only need the title/label fields from a source kind.
pub fn default_title(source: &SourceKind, created_at_local: &str) -> String {
    match source {
        SourceKind::Microphone => format!("外部音频 · {created_at_local}"),
        SourceKind::TencentMeeting => format!("腾讯会议 · {created_at_local}"),
        SourceKind::System => format!("内部音频 · {created_at_local}"),
        SourceKind::Import => "导入音频".to_string(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn short_summary_collapses_whitespace_and_truncates() {
        let text = "第一行\n\n第二行   有空格".repeat(20);
        let out = short_summary(&text, 30);
        assert!(out.chars().count() <= 31);
        assert!(!out.contains('\n'));
    }

    #[test]
    fn default_titles_are_readable() {
        assert_eq!(
            default_title(&SourceKind::TencentMeeting, "12月15日 14:20"),
            "腾讯会议 · 12月15日 14:20"
        );
        assert_eq!(default_title(&SourceKind::Import, "x"), "导入音频");
    }
}
