use crate::audio::{self, SAMPLE_RATE};
use crate::models::{AppResult, LiveTranscriptPreview, Transcript, TranscriptSegment};
use crate::{store, transcribe};
use bzip2::read::BzDecoder;
use sha2::{Digest, Sha256};
use sherpa_onnx::{
    OfflineRecognizer, OfflineRecognizerConfig, SileroVadModelConfig, VadModelConfig,
    VoiceActivityDetector,
};
use std::fs::{self, File};
use std::io::{self, Read};
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

pub const MODEL_ID: &str = "sensevoice-small";
pub const ARCHIVE_NAME: &str = "sherpa-onnx-sense-voice-zh-en-ja-ko-yue-int8-2024-07-17";
pub const RELEASE_URL: &str = "https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models";
pub const ARCHIVE_BYTES: u64 = 163_002_883;
pub const VAD_BYTES: u64 = 643_854;
const ARCHIVE_SHA256: &str = "7d1efa2138a65b0b488df37f8b89e3d91a60676e416f515b952358d83dfd347e";
const VAD_SHA256: &str = "9e2449e1087496d8d4caba907f23e0bd3f78d91fa552479bb9c23ac09cbb1fd6";
pub const MODEL_DIR: &str = "sensevoice-small-int8";
const WEIGHTS: &str = "model.int8.onnx";
const TOKENS: &str = "tokens.txt";
pub const VAD: &str = "silero_vad.onnx";
const VAD_WINDOW: usize = 512;
const STEPS_PER_SECOND: usize = SAMPLE_RATE as usize;
const PREVIEW_INTERVAL: usize = STEPS_PER_SECOND * 3 / 2;
const SPEECH_PREROLL: usize = STEPS_PER_SECOND / 2;
const SPEECH_TAIL: usize = STEPS_PER_SECOND / 5;
const NO_SPEECH: &str = "没有识别到清晰的语音。请检查录音音量或输入来源后重试。";

pub fn model_installed(dir: &Path) -> bool {
    [(WEIGHTS, 100_000_000), (TOKENS, 1000), (VAD, VAD_BYTES)]
        .iter()
        .all(|(name, min_size)| {
            fs::metadata(dir.join(name)).is_ok_and(|m| m.is_file() && m.len() >= *min_size)
        })
}

pub fn install(
    archive_path: &Path,
    vad: &[u8],
    destination: &Path,
    cancel: &AtomicBool,
) -> AppResult<()> {
    let check_cancel = || {
        if cancel.load(Ordering::Relaxed) {
            Err("已取消下载".to_string())
        } else {
            Ok(())
        }
    };
    let mut archive_file = File::open(archive_path).map_err(|err| err.to_string())?;
    if archive_file
        .metadata()
        .map_err(|err| err.to_string())?
        .len()
        != ARCHIVE_BYTES
        || format!("{:x}", Sha256::digest(vad)) != VAD_SHA256
    {
        return Err("语音模型或检测组件下载不完整。".into());
    }
    let mut digest = Sha256::new();
    let mut buffer = [0u8; 64 * 1024];
    loop {
        check_cancel()?;
        let read = archive_file
            .read(&mut buffer)
            .map_err(|err| err.to_string())?;
        if read == 0 {
            break;
        }
        digest.update(&buffer[..read]);
    }
    if format!("{:x}", digest.finalize()) != ARCHIVE_SHA256 {
        return Err("语音模型校验失败，请重新下载。".into());
    }

    let staging = destination.with_extension(format!("staging-{}", uuid::Uuid::new_v4()));
    fs::create_dir(&staging).map_err(|err| err.to_string())?;
    let result = (|| {
        let file = File::open(archive_path).map_err(|err| err.to_string())?;
        let mut archive = tar::Archive::new(BzDecoder::new(file));
        for entry in archive.entries().map_err(|err| err.to_string())? {
            check_cancel()?;
            let mut entry = entry.map_err(|err| err.to_string())?;
            let path = entry.path().map_err(|err| err.to_string())?;
            let wanted = [WEIGHTS, TOKENS]
                .into_iter()
                .find(|name| path == Path::new(ARCHIVE_NAME).join(name));
            if let Some(name) = wanted {
                if !entry.header().entry_type().is_file() {
                    return Err("语音模型压缩包格式不正确。".into());
                }
                let mut target = File::create(staging.join(name)).map_err(|err| err.to_string())?;
                io::copy(&mut entry, &mut target).map_err(|err| err.to_string())?;
            }
        }
        fs::write(staging.join(VAD), vad).map_err(|err| err.to_string())?;
        if !model_installed(&staging) {
            return Err("语音模型压缩包缺少必要文件。".into());
        }
        check_cancel()?;
        fs::rename(&staging, destination).map_err(|err| format!("保存语音模型失败：{err}"))?;
        Ok(())
    })();
    if result.is_err() {
        let _ = fs::remove_dir_all(&staging);
    }
    result
}

struct CachedRecognizer {
    path: std::path::PathBuf,
    modified: Option<std::time::SystemTime>,
    language: String,
    recognizer: Arc<Mutex<OfflineRecognizer>>,
}

static CACHE: Mutex<Option<CachedRecognizer>> = Mutex::new(None);

pub fn clear_cache() {
    *CACHE.lock().unwrap_or_else(|err| err.into_inner()) = None;
}

fn recognizer(path: &Path, language: &str) -> AppResult<Arc<Mutex<OfflineRecognizer>>> {
    if !model_installed(path) {
        return Err("SenseVoice 模型不完整，请重新下载。".into());
    }
    let modified = fs::metadata(path.join(WEIGHTS))
        .and_then(|meta| meta.modified())
        .ok();
    let mut cache = CACHE.lock().unwrap_or_else(|err| err.into_inner());
    if let Some(entry) = cache.as_ref() {
        if entry.path == path && entry.language == language && entry.modified == modified {
            return Ok(entry.recognizer.clone());
        }
    }

    let mut config = OfflineRecognizerConfig::default();
    config.model_config.model_type = Some("sense_voice".into());
    config.model_config.sense_voice.model = Some(path.join(WEIGHTS).to_string_lossy().into_owned());
    config.model_config.sense_voice.language = Some(language.into());
    config.model_config.sense_voice.use_itn = true;
    config.model_config.tokens = Some(path.join(TOKENS).to_string_lossy().into_owned());
    config.model_config.num_threads = num_cpus::get().clamp(1, 4) as i32;
    let recognizer = OfflineRecognizer::create(&config)
        .ok_or_else(|| "无法加载 SenseVoice 模型，请重新下载。".to_string())?;
    let recognizer = Arc::new(Mutex::new(recognizer));
    *cache = Some(CachedRecognizer {
        path: path.to_path_buf(),
        modified,
        language: language.into(),
        recognizer: recognizer.clone(),
    });
    Ok(recognizer)
}

fn milliseconds(samples: usize) -> u64 {
    samples as u64 * 1000 / SAMPLE_RATE as u64
}

pub struct Session {
    recognizer: Arc<Mutex<OfflineRecognizer>>,
    vad: VoiceActivityDetector,
    language: String,
    detected_language: Option<String>,
    last_segment_end: usize,
}

impl Session {
    pub fn new(path: &Path, language: &str, live: bool) -> AppResult<Self> {
        let recognizer = recognizer(path, language)?;
        let config = VadModelConfig {
            silero_vad: SileroVadModelConfig {
                model: Some(path.join(VAD).to_string_lossy().into_owned()),
                threshold: 0.35,
                min_silence_duration: if live { 0.45 } else { 0.65 },
                min_speech_duration: 0.20,
                window_size: VAD_WINDOW as i32,
                max_speech_duration: if live { 12.0 } else { 24.0 },
            },
            sample_rate: SAMPLE_RATE as i32,
            num_threads: 1,
            ..Default::default()
        };
        let vad = VoiceActivityDetector::create(&config, 32.0)
            .ok_or_else(|| "无法初始化 SenseVoice 语音检测，请重新下载模型。".to_string())?;
        Ok(Self {
            recognizer,
            vad,
            language: language.into(),
            detected_language: None,
            last_segment_end: 0,
        })
    }

    fn decode(&mut self, samples: &[f32]) -> String {
        let result = {
            let recognizer = self
                .recognizer
                .lock()
                .unwrap_or_else(|err| err.into_inner());
            let stream = recognizer.create_stream();
            stream.accept_waveform(SAMPLE_RATE as i32, samples);
            recognizer.decode(&stream);
            stream.get_result()
        };
        let Some(result) = result else {
            return String::new();
        };
        let detected = result.lang.trim_start_matches("<|").trim_end_matches("|>");
        if self.detected_language.is_none() && matches!(detected, "zh" | "yue" | "en" | "ja" | "ko")
        {
            self.detected_language = Some(detected.to_string());
        }
        let text = transcribe::clean_segment_text(&result.text);
        if self.language == "zh" || matches!(detected, "zh" | "yue") {
            transcribe::simplify_chinese(&text)
        } else {
            text
        }
    }

    fn drain(&mut self, origin: usize, audio: &[f32]) -> Vec<TranscriptSegment> {
        let mut segments = Vec::new();
        while let Some(speech) = self.vad.front() {
            self.vad.pop();
            let start = speech.start().max(0) as usize;
            let audio_end = origin + audio.len();
            let end = (start + speech.samples().len()).min(audio_end);
            if start >= end {
                continue;
            }
            // The VAD detects speech after observing a few frames. Keep the quiet onset and
            // the trailing phoneme around a segment without re-decoding the prior segment.
            let clip_start = start
                .saturating_sub(SPEECH_PREROLL)
                .max(self.last_segment_end.min(start))
                .max(origin);
            let clip_end = (end + SPEECH_TAIL).min(audio_end);
            let (samples, segment_start) = if clip_start <= start {
                (&audio[clip_start - origin..clip_end - origin], clip_start)
            } else {
                (speech.samples(), start)
            };
            self.last_segment_end = end;
            let start_ms = milliseconds(segment_start);
            let end_ms = milliseconds(end);
            let text = self.decode(samples);
            if !text.is_empty() {
                segments.push(TranscriptSegment {
                    start_ms,
                    end_ms,
                    text,
                });
            }
        }
        segments
    }
}

pub fn transcribe(
    path: &Path,
    wav: &Path,
    language: &str,
    label: &str,
    mut progress: impl FnMut(f32),
) -> AppResult<Transcript> {
    let samples = audio::read_wav_mono_16k(wav)?;
    if samples.len() < STEPS_PER_SECOND / 5 {
        return Err("录音太短，无法转写。".into());
    }
    if audio::is_silent(&samples) {
        return Err(NO_SPEECH.into());
    }
    let mut session = Session::new(path, language, false)?;
    let mut segments = Vec::new();
    let batch_size = VAD_WINDOW * 16;
    for (index, batch) in samples.chunks(batch_size).enumerate() {
        if batch.len() % VAD_WINDOW == 0 {
            session.vad.accept_waveform(batch);
        } else {
            let mut tail = batch.to_vec();
            tail.resize(batch.len().next_multiple_of(VAD_WINDOW), 0.0);
            session.vad.accept_waveform(&tail);
        }
        segments.extend(session.drain(0, &samples));
        progress(
            ((index + 1) * batch_size).min(samples.len()) as f32 / samples.len() as f32 * 0.98,
        );
    }
    session.vad.flush();
    segments.extend(session.drain(0, &samples));
    if segments.is_empty() {
        return Err(NO_SPEECH.into());
    }
    let text = segments
        .iter()
        .map(|segment| segment.text.as_str())
        .collect::<Vec<_>>()
        .join("\n");
    let language = if language == "auto" {
        session.detected_language.as_deref().unwrap_or("auto")
    } else {
        language
    };
    progress(1.0);
    Ok(Transcript {
        text,
        language: language.into(),
        engine: label.into(),
        segments,
        created_at: store::now_iso(),
        edited: false,
    })
}

/// Emits a replaceable draft while the utterance is in progress and commits the VAD segment
/// once the speaker pauses. The saved recording is decoded separately with full context.
pub struct LivePreview {
    session: Session,
    total_samples: usize,
    window: Vec<f32>,
    last_draft_at: usize,
    draft_visible: bool,
    residual: Vec<f32>,
}

impl LivePreview {
    pub fn new(path: &Path, language: &str) -> AppResult<Self> {
        Ok(Self {
            session: Session::new(path, language, true)?,
            total_samples: 0,
            window: Vec::new(),
            last_draft_at: 0,
            draft_visible: false,
            residual: Vec::new(),
        })
    }

    pub fn accept(
        &mut self,
        pcm: &[i16],
        abort: &AtomicBool,
        mut emit: impl FnMut(LiveTranscriptPreview),
    ) {
        self.residual
            .extend(pcm.iter().map(|sample| *sample as f32 / 32768.0));
        let count = self.residual.len() / VAD_WINDOW * VAD_WINDOW;
        for frame in self.residual[..count].chunks_exact(VAD_WINDOW) {
            if abort.load(Ordering::Relaxed) {
                return;
            }
            self.total_samples += frame.len();
            self.session.vad.accept_waveform(frame);
            self.window.extend_from_slice(frame);
            let origin = self.total_samples - self.window.len();
            let segments = self.session.drain(origin, &self.window);
            for segment in segments {
                emit(LiveTranscriptPreview {
                    start_ms: segment.start_ms,
                    end_ms: segment.end_ms,
                    text: segment.text,
                    partial: false,
                });
                self.draft_visible = false;
                self.window
                    .drain(..self.window.len().saturating_sub(SPEECH_PREROLL));
                self.last_draft_at = self.total_samples;
            }
            if !self.session.vad.detected() {
                if self.window.len() > SPEECH_PREROLL {
                    self.window.drain(..self.window.len() - SPEECH_PREROLL);
                }
                if self.draft_visible {
                    emit(LiveTranscriptPreview {
                        start_ms: 0,
                        end_ms: 0,
                        text: String::new(),
                        partial: true,
                    });
                    self.draft_visible = false;
                }
            } else if self.window.len() >= PREVIEW_INTERVAL
                && self.total_samples - self.last_draft_at >= PREVIEW_INTERVAL
            {
                let start_ms = milliseconds(self.total_samples - self.window.len());
                let text = self.session.decode(&self.window);
                self.last_draft_at = self.total_samples;
                if !text.is_empty() {
                    self.draft_visible = true;
                    emit(LiveTranscriptPreview {
                        start_ms,
                        end_ms: milliseconds(self.total_samples),
                        text,
                        partial: true,
                    });
                }
            }
        }
        self.residual.drain(..count);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    #[ignore = "requires the published model archive, Silero VAD, and a Mandarin WAV"]
    fn real_model_install_preview_and_full_transcription() {
        let fixture = |name| std::path::PathBuf::from(std::env::var(name).expect(name));
        let archive = fixture("SONORA_TEST_SENSEVOICE_ARCHIVE");
        let vad = fs::read(fixture("SONORA_TEST_SENSEVOICE_VAD")).expect("Silero VAD");
        let wav = fixture("SONORA_TEST_SENSEVOICE_WAV");
        let temp = std::env::temp_dir().join(format!("sonora-sensevoice-{}", uuid::Uuid::new_v4()));
        fs::create_dir(&temp).unwrap();
        let path = temp.join(MODEL_DIR);
        let abort = AtomicBool::new(false);
        let started = std::time::Instant::now();
        let result = (|| {
            install(&archive, &vad, &path, &abort)?;
            assert!(model_installed(&path));

            let mut live = LivePreview::new(&path, "zh")?;
            let samples = audio::read_wav_mono_16k(&wav)?;
            let mut pcm: Vec<i16> = samples
                .iter()
                .map(|value| (value * 32767.0) as i16)
                .collect();
            pcm.resize(pcm.len() + STEPS_PER_SECOND, 0);
            let mut updates = Vec::new();
            let live_started = std::time::Instant::now();
            for chunk in pcm.chunks(731) {
                live.accept(chunk, &abort, |update| updates.push(update));
            }
            assert!(updates
                .iter()
                .any(|update| update.partial && !update.text.is_empty()));
            assert!(updates
                .iter()
                .any(|update| !update.partial && !update.text.is_empty()));
            eprintln!(
                "Preview processed {:.2}s of input in {:.2}s, first draft at {:.2}s",
                samples.len() as f64 / SAMPLE_RATE as f64,
                live_started.elapsed().as_secs_f64(),
                updates
                    .iter()
                    .find(|update| !update.text.is_empty())
                    .unwrap()
                    .end_ms as f64
                    / 1000.0
            );

            let full_started = std::time::Instant::now();
            let reference = std::env::var("SONORA_TEST_SENSEVOICE_REFERENCE").ok();
            if let Some(phrase) = &reference {
                let final_preview = updates
                    .iter()
                    .filter(|update| !update.partial)
                    .map(|update| update.text.as_str())
                    .collect::<String>();
                assert!(
                    final_preview.contains(phrase),
                    "live final: {final_preview}"
                );
            }
            let result = transcribe(&path, &wav, "zh", "SenseVoice Small", |_| {})?;
            if let Some(phrase) = reference {
                assert!(
                    result.text.contains(&phrase),
                    "full result: {}",
                    result.text
                );
            }
            assert_eq!(result.language, "zh");
            assert!(result.text.chars().any(|ch| ('一'..='龥').contains(&ch)));
            assert!(result
                .segments
                .iter()
                .all(|segment| segment.end_ms <= milliseconds(samples.len())));
            eprintln!(
                "Full transcription in {:.2}s: {}",
                full_started.elapsed().as_secs_f64(),
                result.text
            );
            Ok::<(), String>(())
        })();
        clear_cache();
        fs::remove_dir_all(temp).unwrap();
        result.expect("SenseVoice integration");
        eprintln!(
            "Model integration finished in {:.2}s",
            started.elapsed().as_secs_f64()
        );
    }
}
