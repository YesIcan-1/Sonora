use crate::agent::{friendly_http_error, join_openai_url};
use crate::audio::{self, SAMPLE_RATE};
use crate::models::{AppResult, Transcript, TranscriptSegment};
use crate::secrets::SecretStore;
use crate::settings::{self, AppSettings, TranscriptionConfig, TranscriptionEngineKind};
use crate::store::now_iso;
use reqwest::multipart::{Form, Part};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use whisper_rs::{FullParams, SamplingStrategy, WhisperContext, WhisperContextParameters};
use zhhz::{Config as ZhConfig, Converter as ZhConverter};

struct CachedModel {
    path: PathBuf,
    len: u64,
    modified: Option<std::time::SystemTime>,
    context: Arc<WhisperContext>,
}

static MODEL_CACHE: OnceLock<Mutex<Option<CachedModel>>> = OnceLock::new();
static INFER_LOCK: OnceLock<Mutex<()>> = OnceLock::new();
static LOG_HOOKS: OnceLock<()> = OnceLock::new();
static SIMPLIFIED_CONVERTER: OnceLock<Mutex<ZhConverter>> = OnceLock::new();

/// Converts Traditional Chinese text to Simplified Chinese (OpenCC t2s rules via zhhz).
pub fn simplify_chinese(text: &str) -> String {
    if text.is_empty() {
        return String::new();
    }
    let converter =
        SIMPLIFIED_CONVERTER.get_or_init(|| Mutex::new(ZhConverter::new(ZhConfig::T2s)));
    let guard = converter.lock().unwrap_or_else(|e| e.into_inner());
    guard.convert(text)
}

/// Returns true when Whisper produced a real-speech segment rather than silence hallucination.
fn segment_has_speech(samples: &[f32], start_ms: u64, end_ms: u64) -> bool {
    if samples.is_empty() || end_ms <= start_ms {
        return false;
    }
    let start = ((start_ms * SAMPLE_RATE as u64) / 1000) as usize;
    let end = (((end_ms.max(start_ms + 300)) * SAMPLE_RATE as u64) / 1000) as usize;
    let start = start.min(samples.len());
    let end = end.min(samples.len());
    if end <= start {
        return false;
    }
    let slice = &samples[start..end];
    let sum: f32 = slice.iter().map(|s| s * s).sum();
    let rms = (sum / slice.len() as f32).sqrt();
    // Pure digital silence is ~0.00002; synthesized silence / quiet room noise stays well below
    // this threshold, while even soft speech is an order of magnitude above it.
    rms >= 0.0012
}

fn init_logging() {
    LOG_HOOKS.get_or_init(|| {
        // Routes whisper.cpp / ggml logs into whisper-rs hooks. Without a log crate feature
        // compiled in this effectively silences the very chatty per-token stderr output.
        whisper_rs::install_logging_hooks();
    });
}

fn model_cache() -> &'static Mutex<Option<CachedModel>> {
    MODEL_CACHE.get_or_init(|| Mutex::new(None))
}

fn infer_lock() -> &'static Mutex<()> {
    INFER_LOCK.get_or_init(|| Mutex::new(()))
}

/// Drops the cached Whisper context so Metal resources are released before process exit.
pub fn clear_model_cache() {
    crate::sensevoice::clear_cache();
    if let Some(cache) = MODEL_CACHE.get() {
        let mut guard = cache.lock().unwrap_or_else(|e| e.into_inner());
        *guard = None;
    }
}

#[derive(Debug, PartialEq, Eq)]
pub enum LocalModel {
    Whisper(PathBuf),
    SenseVoice(PathBuf),
}

pub fn model_installed(def: &settings::ModelDef, path: &Path) -> bool {
    if def.id == crate::sensevoice::MODEL_ID {
        crate::sensevoice::model_installed(path)
    } else {
        std::fs::metadata(path).is_ok_and(|meta| meta.is_file() && meta.len() > 1024 * 1024)
    }
}

pub fn local_model_label(config: &TranscriptionConfig) -> String {
    if !config.custom_model_path.trim().is_empty() {
        let path = Path::new(config.custom_model_path.trim());
        if path.is_file() {
            let name = path
                .file_stem()
                .and_then(|part| part.to_str())
                .unwrap_or("自定义模型");
            return format!("本地 Whisper · {name}");
        }
    }
    settings::model_by_id(&config.local_model_id)
        .map(|model| format!("本地 · {}", model.name))
        .unwrap_or_else(|| "本地转写".into())
}

pub fn resolve_local_model(settings: &AppSettings, models_dir: &Path) -> Option<LocalModel> {
    let custom = settings.transcription.custom_model_path.trim();
    if !custom.is_empty() {
        let path = PathBuf::from(custom);
        if path.is_file() {
            return Some(LocalModel::Whisper(path));
        }
    }
    let def = settings::model_by_id(&settings.transcription.local_model_id)?;
    let path = models_dir.join(def.file_name);
    model_installed(def, &path).then(|| {
        if def.id == crate::sensevoice::MODEL_ID {
            LocalModel::SenseVoice(path)
        } else {
            LocalModel::Whisper(path)
        }
    })
}

pub fn cloud_stt_requires_key(provider_id: &str) -> bool {
    settings::stt_preset_by_id(provider_id)
        .map(|p| p.requires_key)
        .unwrap_or(false)
}

pub fn cloud_stt_key(secrets: &SecretStore, provider_id: &str) -> Option<String> {
    crate::agent::resolve_stt_key(secrets, provider_id)
}

pub fn cloud_stt_configured(settings: &AppSettings, secrets: &SecretStore) -> bool {
    let c = &settings.transcription;
    if c.engine != TranscriptionEngineKind::Cloud {
        return false;
    }
    let has_endpoint = !c.cloud_base_url.trim().is_empty() && !c.cloud_model.trim().is_empty();
    let has_key = !cloud_stt_requires_key(&c.cloud_provider_id)
        || cloud_stt_key(secrets, &c.cloud_provider_id).is_some();
    has_endpoint && has_key
}

fn load_context(model_path: &Path) -> AppResult<Arc<WhisperContext>> {
    let meta = std::fs::metadata(model_path).map_err(|e| format!("无法读取本地模型文件：{e}"))?;
    let len = meta.len();
    if len < 1024 * 1024 {
        return Err("本地模型文件不完整或已损坏，请在「设置 → 本地转写」中重新下载。".into());
    }
    let modified = meta.modified().ok();
    {
        let guard = model_cache().lock().unwrap_or_else(|e| e.into_inner());
        if let Some(cached) = guard.as_ref() {
            if cached.path == model_path && cached.len == len && cached.modified == modified {
                return Ok(cached.context.clone());
            }
        }
    }
    // Load outside the cache lock, but inside the caller's inference lock.
    let parameters = WhisperContextParameters::default();
    let context = WhisperContext::new_with_params(model_path, parameters)
        .map_err(|e| format!("加载本地模型失败：{e}。请确认模型文件完整，或重新下载。"))?;
    let context = Arc::new(context);
    let mut guard = model_cache().lock().unwrap_or_else(|e| e.into_inner());
    *guard = Some(CachedModel {
        path: model_path.to_path_buf(),
        len,
        modified,
        context: context.clone(),
    });
    Ok(context)
}

fn language_code(language: &str) -> Option<&'static str> {
    match language {
        "zh" => Some("zh"),
        "en" => Some("en"),
        "ja" => Some("ja"),
        "ko" => Some("ko"),
        _ => None,
    }
}

fn initial_prompt_for(language: &str) -> Option<&'static str> {
    match language {
        "zh" => Some("以下是普通话的会议或谈话录音，请使用简体中文并加上标点。"),
        "en" => Some(
            "The following is a recording of a meeting or conversation. Use proper punctuation.",
        ),
        "ja" => Some("以下は日本語の会議または会話の録音です。句読点を付けてください。"),
        "ko" => Some("다음은 한국어 회의 또는 대화 녹음입니다. 문장 부호를 사용하세요."),
        _ => None,
    }
}

pub fn clean_segment_text(input: &str) -> String {
    let mut text = input.to_string();
    for marker in [
        "[BLANK_AUDIO]",
        "(BLANK_AUDIO)",
        "[blank_audio]",
        "[Music]",
        "[MUSIC]",
        "[音楽]",
        "(音乐)",
        "[音乐]",
        "（音乐）",
        "[Silence]",
        "[silence]",
        "[ Silence ]",
        "♪",
    ] {
        text = text.replace(marker, "");
    }
    let trimmed = text.trim();
    let lower = trimmed.to_lowercase();
    for hallucination in [
        "amara.org",
        "字幕由",
        "请不吝点赞",
        "订阅 转发",
        "明镜需要您的支持",
        "明镜与点点栏目",
    ] {
        if lower.contains(hallucination) {
            return String::new();
        }
    }
    let cleaned: String = trimmed.split_whitespace().collect::<Vec<_>>().join(" ");
    if cleaned.is_empty() {
        return String::new();
    }
    let only_punctuation = cleaned.chars().all(|c| {
        c.is_whitespace()
            || matches!(
                c,
                '.' | ','
                    | '!'
                    | '?'
                    | ';'
                    | ':'
                    | '。'
                    | '，'
                    | '！'
                    | '？'
                    | '；'
                    | '：'
                    | '、'
                    | '…'
                    | '-'
                    | '—'
                    | '·'
            )
    });
    if only_punctuation {
        return String::new();
    }
    cleaned
}

fn normalize_transcript_language(requested: &str, detected: Option<&str>) -> String {
    if requested != "auto" {
        return requested.to_string();
    }
    match detected {
        Some(code) if !code.is_empty() => code.to_string(),
        _ => "auto".to_string(),
    }
}

fn collect_segments(
    state: &whisper_rs::WhisperState,
    samples: &[f32],
    duration_ms: u64,
    simplify: bool,
) -> Vec<TranscriptSegment> {
    let mut segments: Vec<TranscriptSegment> = Vec::new();
    for segment in state.as_iter() {
        let Ok(raw_text) = segment.to_str_lossy() else {
            continue;
        };
        let raw = clean_segment_text(&raw_text);
        if raw.is_empty() {
            continue;
        }
        let start_ms = (segment.start_timestamp().max(0) as u64)
            .saturating_mul(10)
            .min(duration_ms);
        let end_ms = (segment.end_timestamp().max(0) as u64)
            .saturating_mul(10)
            .min(duration_ms);
        // Whisper commonly invents phrases over silence, especially the smaller models.
        // Drop zero-length and low-energy segments so only actual speech reaches the minutes.
        if !segment_has_speech(samples, start_ms, end_ms) {
            continue;
        }
        // Skip immediate duplicates produced at 30-second window boundaries.
        if let Some(last) = segments.last() {
            if last.text == raw && start_ms <= last.end_ms.saturating_add(1200) {
                continue;
            }
        }
        let text = if simplify {
            simplify_chinese(&raw)
        } else {
            raw
        };
        let text = text.trim().to_string();
        if text.is_empty() {
            continue;
        }
        segments.push(TranscriptSegment {
            start_ms,
            end_ms,
            text,
        });
    }
    segments
}

/// Full local transcription of a normalized 16 kHz mono WAV file.
pub fn transcribe_local(
    model_path: &Path,
    wav_path: &Path,
    language: &str,
    engine_label: &str,
    abort: Option<Arc<AtomicBool>>,
    progress: Option<Box<dyn FnMut(f32) + Send>>,
) -> AppResult<Transcript> {
    let samples = audio::read_wav_mono_16k(wav_path)?;
    let duration_ms = samples.len() as u64 * 1000 / SAMPLE_RATE as u64;
    if samples.len() < SAMPLE_RATE as usize / 5 {
        return Err("录音太短，无法转写。".into());
    }
    if audio::is_silent(&samples) {
        return Err("没有检测到清晰的声音。请检查录音音量、静音状态或输入来源后重试。".into());
    }

    init_logging();
    let _infer_guard = infer_lock().lock().unwrap_or_else(|e| e.into_inner());
    if abort
        .as_ref()
        .map(|f| f.load(Ordering::Relaxed))
        .unwrap_or(false)
    {
        return Err("转写已取消。".into());
    }
    let context = load_context(model_path)?;
    let mut state = context
        .create_state()
        .map_err(|e| format!("无法初始化本地转写：{e}"))?;

    let mut params = FullParams::new(SamplingStrategy::Greedy { best_of: 1 });
    params.set_n_threads(num_cpus::get().clamp(2, 8) as i32);
    params.set_translate(false);
    params.set_language(language_code(language));
    params.set_print_special(false);
    params.set_print_progress(false);
    params.set_print_realtime(false);
    params.set_print_timestamps(false);
    params.set_suppress_blank(true);
    params.set_suppress_nst(true);
    if let Some(prompt) = initial_prompt_for(language) {
        params.set_initial_prompt(prompt);
    }
    if let Some(mut callback) = progress {
        let progress_cb: Box<dyn FnMut(i32)> = Box::new(move |percent: i32| {
            callback((percent.clamp(0, 100) as f32) / 100.0);
        });
        params.set_progress_callback_safe(progress_cb);
    }
    if let Some(flag) = abort.clone() {
        let abort_cb: Box<dyn FnMut() -> bool> = Box::new(move || flag.load(Ordering::Relaxed));
        params.set_abort_callback_safe(abort_cb);
    }

    state
        .full(params, &samples)
        .map_err(|e| format!("本地转写失败：{e}"))?;
    if abort
        .as_ref()
        .map(|f| f.load(Ordering::Relaxed))
        .unwrap_or(false)
    {
        return Err("转写已取消。".into());
    }
    let detected = whisper_rs::get_lang_str(state.full_lang_id_from_state());
    let resolved_language = normalize_transcript_language(language, detected);
    let simplify = resolved_language == "zh";
    let segments = collect_segments(&state, &samples, duration_ms, simplify);
    if segments.is_empty() {
        return Err("没有识别到清晰的语音。请检查录音音量或输入来源后重试。".into());
    }
    let text = segments
        .iter()
        .map(|s| s.text.trim())
        .collect::<Vec<_>>()
        .join("\n");
    Ok(Transcript {
        text,
        language: resolved_language,
        engine: engine_label.to_string(),
        segments,
        created_at: now_iso(),
        edited: false,
    })
}

/// Transcribes a short PCM buffer for the recording preview. Returns empty text when silent.
pub fn transcribe_preview(
    model_path: &Path,
    language: &str,
    samples: &[f32],
    abort: &Arc<AtomicBool>,
) -> AppResult<String> {
    if samples.len() < (SAMPLE_RATE as usize / 3) || audio::is_silent(samples) {
        return Ok(String::new());
    }
    init_logging();
    let _infer_guard = infer_lock().lock().unwrap_or_else(|e| e.into_inner());
    if abort.load(Ordering::Relaxed) {
        return Ok(String::new());
    }
    let context = load_context(model_path)?;
    let mut state = context
        .create_state()
        .map_err(|e| format!("无法初始化实时预览：{e}"))?;
    let mut params = FullParams::new(SamplingStrategy::Greedy { best_of: 1 });
    params.set_n_threads(num_cpus::get().clamp(2, 6) as i32);
    params.set_translate(false);
    params.set_language(language_code(language));
    params.set_print_special(false);
    params.set_print_progress(false);
    params.set_print_realtime(false);
    params.set_print_timestamps(false);
    params.set_suppress_blank(true);
    params.set_suppress_nst(true);
    if let Some(prompt) = initial_prompt_for(language) {
        params.set_initial_prompt(prompt);
    }
    let abort_flag = abort.clone();
    let abort_cb: Box<dyn FnMut() -> bool> = Box::new(move || abort_flag.load(Ordering::Relaxed));
    params.set_abort_callback_safe(abort_cb);
    if let Err(err) = state.full(params, samples) {
        if abort.load(Ordering::Relaxed) {
            return Ok(String::new());
        }
        return Err(format!("实时预览转写失败：{err}"));
    }
    if abort.load(Ordering::Relaxed) {
        return Ok(String::new());
    }
    let detected = whisper_rs::get_lang_str(state.full_lang_id_from_state());
    let simplify = normalize_transcript_language(language, detected) == "zh";
    let mut parts: Vec<String> = Vec::new();
    for segment in state.as_iter() {
        let Ok(raw_text) = segment.to_str_lossy() else {
            continue;
        };
        let raw = clean_segment_text(&raw_text);
        if raw.is_empty() {
            continue;
        }
        let text = if simplify {
            simplify_chinese(&raw)
        } else {
            raw
        };
        if !text.is_empty() && parts.last().map(|p| p != &text).unwrap_or(true) {
            parts.push(text);
        }
    }
    Ok(parts.join(""))
}

/// Cloud transcription through any OpenAI-compatible /audio/transcriptions endpoint.
pub async fn transcribe_cloud(
    http: &reqwest::Client,
    wav_path: &Path,
    config: &TranscriptionConfig,
    secrets: &SecretStore,
    progress: Option<Box<dyn Fn(f32) + Send + Sync>>,
) -> AppResult<Transcript> {
    let model = config.cloud_model.trim();
    let base = config.cloud_base_url.trim();
    if base.is_empty() || model.is_empty() {
        return Err("云端转写尚未配置完整的接口地址与模型。".into());
    }
    let requires_key = cloud_stt_requires_key(&config.cloud_provider_id);
    let key = cloud_stt_key(secrets, &config.cloud_provider_id);
    if requires_key && key.is_none() {
        return Err("尚未配置云端转写的 API Key。请在「设置 → 本地转写」中填写。".into());
    }
    if let Some(p) = progress.as_ref() {
        p(0.08);
    }
    let bytes = tokio::fs::read(wav_path)
        .await
        .map_err(|e| format!("无法读取音频文件：{e}"))?;
    let file_part = Part::bytes(bytes)
        .file_name("audio.wav")
        .mime_str("audio/wav")
        .map_err(|e| format!("构建上传请求失败：{e}"))?;
    let mut form = Form::new()
        .part("file", file_part)
        .text("model", model.to_string())
        .text("response_format", "verbose_json".to_string());
    if config.language != "auto" {
        form = form.text("language", config.language.clone());
    }
    let url = join_openai_url(base, "audio/transcriptions");
    let mut request = http.post(&url).multipart(form);
    if let Some(key) = key.as_deref().filter(|k| !k.trim().is_empty()) {
        let value = reqwest::header::HeaderValue::from_str(&format!("Bearer {key}"))
            .map_err(|_| "云端转写 API Key 含有无效字符。".to_string())?;
        request = request.header(reqwest::header::AUTHORIZATION, value);
    }
    if let Some(p) = progress.as_ref() {
        p(0.25);
    }
    let response = request.send().await.map_err(|e| {
        if e.is_timeout() {
            "云端转写请求超时，请检查网络或稍后重试。".to_string()
        } else {
            "无法连接到云端转写服务，请检查网络与接口地址。".to_string()
        }
    })?;
    let status = response.status().as_u16();
    let body = response.text().await.unwrap_or_default();
    if !(200..300).contains(&status) {
        return Err(friendly_http_error(status, &body));
    }
    if let Some(p) = progress.as_ref() {
        p(0.92);
    }
    let duration_ms = audio::wav_duration_ms(wav_path).unwrap_or(0);
    let parsed: Option<serde_json::Value> = serde_json::from_str(&body).ok();
    let mut segments: Vec<TranscriptSegment> = Vec::new();
    let mut detected_language: Option<String> = None;
    if let Some(json) = &parsed {
        if let Some(lang) = json.get("language").and_then(|v| v.as_str()) {
            detected_language = Some(lang.to_string());
        }
        if let Some(items) = json.get("segments").and_then(|v| v.as_array()) {
            for item in items {
                let text =
                    clean_segment_text(item.get("text").and_then(|v| v.as_str()).unwrap_or(""));
                if text.is_empty() {
                    continue;
                }
                let start_s = item
                    .get("start")
                    .and_then(|v| v.as_f64())
                    .unwrap_or(0.0)
                    .max(0.0);
                let end_s = item
                    .get("end")
                    .and_then(|v| v.as_f64())
                    .unwrap_or(start_s)
                    .max(start_s);
                let start_ms = ((start_s * 1000.0).round() as u64).min(duration_ms);
                let end_ms = ((end_s * 1000.0).round() as u64)
                    .min(duration_ms)
                    .max(start_ms);
                segments.push(TranscriptSegment {
                    start_ms,
                    end_ms,
                    text,
                });
            }
        }
    }
    if segments.is_empty() {
        let full_text = parsed
            .as_ref()
            .and_then(|json| {
                json.get("text")
                    .and_then(|v| v.as_str())
                    .map(str::to_string)
            })
            .unwrap_or_else(|| body.clone());
        let cleaned = clean_segment_text(&full_text);
        if cleaned.is_empty() {
            return Err("云端转写没有识别到清晰的语音。".into());
        }
        segments.push(TranscriptSegment {
            start_ms: 0,
            end_ms: duration_ms,
            text: cleaned,
        });
    }
    let text = segments
        .iter()
        .map(|s| s.text.trim())
        .collect::<Vec<_>>()
        .join("\n");
    if let Some(p) = progress.as_ref() {
        p(1.0);
    }
    let resolved_language =
        normalize_transcript_language(&config.language, detected_language.as_deref());
    Ok(Transcript {
        text,
        language: resolved_language,
        engine: format!("云端转写 · {}", model),
        segments,
        created_at: now_iso(),
        edited: false,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cleans_whisper_noise_markers() {
        assert_eq!(clean_segment_text("  [BLANK_AUDIO] "), "");
        assert_eq!(clean_segment_text("♪"), "");
        assert_eq!(clean_segment_text("..."), "");
        assert_eq!(clean_segment_text("字幕由Amara.org社区提供"), "");
        assert_eq!(
            clean_segment_text(" 大家好，  今天开会。 "),
            "大家好， 今天开会。"
        );
    }

    #[test]
    fn resolves_custom_model_before_catalog_model() {
        let dir = std::env::temp_dir().join(format!("sonora-model-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let custom = dir.join("custom.bin");
        std::fs::write(&custom, b"fake").unwrap();
        let mut settings = AppSettings::default();
        settings.transcription.custom_model_path = custom.to_string_lossy().to_string();
        assert_eq!(
            resolve_local_model(&settings, &dir),
            Some(LocalModel::Whisper(custom))
        );
        settings.transcription.custom_model_path = String::new();
        assert_eq!(resolve_local_model(&settings, &dir), None);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn simplifies_traditional_chinese() {
        assert_eq!(
            simplify_chinese("先回顧上周的數據，發布節奏"),
            "先回顾上周的数据，发布节奏"
        );
        assert_eq!(simplify_chinese("Hello 世界"), "Hello 世界");
        assert_eq!(simplify_chinese(""), "");
    }

    #[test]
    fn language_normalization_prefers_requested_code() {
        assert_eq!(normalize_transcript_language("zh", Some("en")), "zh");
        assert_eq!(normalize_transcript_language("auto", Some("en")), "en");
        assert_eq!(normalize_transcript_language("auto", None), "auto");
    }

    /// End-to-end local Whisper check. Requires:
    /// SONORA_TEST_MODEL=/path/to/ggml-tiny.bin SONORA_TEST_WAV=/path/to/16k.wav
    /// Run with: cargo test transcribe_real_model -- --ignored --nocapture
    #[test]
    #[ignore]
    fn transcribe_real_model() {
        let model = std::env::var("SONORA_TEST_MODEL").expect("SONORA_TEST_MODEL not set");
        let wav = std::env::var("SONORA_TEST_WAV").expect("SONORA_TEST_WAV not set");
        let progress_calls = std::sync::Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let progress_counter = progress_calls.clone();
        let transcript = transcribe_local(
            Path::new(&model),
            Path::new(&wav),
            "zh",
            "本地 Whisper · Tiny",
            None,
            Some(Box::new(move |fraction| {
                progress_counter.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
                let _ = fraction;
            })),
        )
        .expect("local transcription failed");
        clear_model_cache();
        println!(
            "engine={} language={} words={}",
            transcript.engine,
            transcript.language,
            transcript.word_count()
        );
        for seg in &transcript.segments {
            println!("[{}..{}] {}", seg.start_ms, seg.end_ms, seg.text);
        }
        assert!(!transcript.text.trim().is_empty());
        assert!(
            transcript.text.contains("周会")
                || transcript.text.contains("发布")
                || transcript.text.contains("数据")
        );
        assert!(transcript.segments.iter().any(|s| s.end_ms > s.start_ms));
        println!(
            "progress callbacks: {}",
            progress_calls.load(std::sync::atomic::Ordering::Relaxed)
        );
    }
}
