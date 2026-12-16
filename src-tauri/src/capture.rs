use crate::audio::{self, WavStreamWriter, BYTES_PER_FRAME, SAMPLE_RATE};
use crate::models::{
    AppResult, LiveTranscriptPreview, MeetingStatus, RecorderTick, RecordingStartInfo, SourceKind,
};
use crate::transcribe;
use capture_system_or_process_audio::{
    request, CapabilityError, CaptureManager, CaptureTarget, Channel, DefaultDeviceMode, Discovery,
    DitherMode, Format, Layout, MixerConfig, OnRootExit, OutputConverterConfig, ProcessScope,
    ReadError, SampleType, Stop,
};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{self, SyncSender};
use std::sync::Arc;
use std::thread::JoinHandle;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter};

pub struct CaptureControls {
    pub stop: Arc<AtomicBool>,
    pub paused: Arc<AtomicBool>,
    pub discard: Arc<AtomicBool>,
    pub live_abort: Arc<AtomicBool>,
    pub handle: Option<JoinHandle<AppResult<CaptureLoopResult>>>,
}

pub struct ActiveRecording {
    pub info: RecordingStartInfo,
    pub controls: CaptureControls,
}

pub struct CaptureLoopResult {
    pub frames: u64,
    pub duration_ms: u64,
    pub capture_error: Option<String>,
    pub discarded: bool,
}

struct LivePreviewMessage(Vec<i16>);

#[derive(Clone)]
struct TargetPlan {
    targets: Vec<CaptureTarget>,
    effective_source: SourceKind,
    display_name: String,
    includes_system_audio: bool,
    includes_microphone: bool,
}

pub fn find_tencent_meeting_target() -> Result<CaptureTarget, String> {
    let discovery = Discovery::new();
    discovery
        .find_app("com.tencent.meeting", ProcessScope::Tree, OnRootExit::Stop)
        .or_else(|_| discovery.find_app("腾讯会议", ProcessScope::Tree, OnRootExit::Stop))
        .map_err(|e| format!("{e:?}"))
}

pub fn detect_tencent_meeting() -> MeetingStatus {
    match find_tencent_meeting_target() {
        Ok(target) => {
            let name = target
                .name()
                .map(|n| n.to_string())
                .filter(|n| !n.is_empty())
                .unwrap_or_else(|| "腾讯会议".to_string());
            MeetingStatus {
                running: true,
                app_name: name,
                bundle_id: "com.tencent.meeting".into(),
                message: None,
            }
        }
        Err(_) => MeetingStatus {
            running: false,
            app_name: "腾讯会议".into(),
            bundle_id: "com.tencent.meeting".into(),
            message: Some("未检测到正在运行的腾讯会议。开始录音时可改用系统声音录制。".into()),
        },
    }
}

fn plan_targets(source: &SourceKind, include_mic: bool) -> AppResult<TargetPlan> {
    let mic = || CaptureTarget::microphone(DefaultDeviceMode::Follow);
    match source {
        SourceKind::Microphone => Ok(TargetPlan {
            targets: vec![mic()],
            effective_source: SourceKind::Microphone,
            display_name: "现场录音".into(),
            includes_system_audio: false,
            includes_microphone: true,
        }),
        SourceKind::TencentMeeting => {
            let mut targets = Vec::new();
            let meeting = find_tencent_meeting_target();
            let (meeting_found, display_name) = match meeting {
                Ok(target) => {
                    targets.push(target);
                    (true, "腾讯会议".to_string())
                }
                Err(_) => {
                    targets.push(CaptureTarget::default_output(DefaultDeviceMode::Follow));
                    (false, "系统声音（未检测到腾讯会议）".to_string())
                }
            };
            if include_mic {
                targets.push(mic());
            }
            Ok(TargetPlan {
                targets,
                effective_source: if meeting_found {
                    SourceKind::TencentMeeting
                } else {
                    SourceKind::System
                },
                display_name,
                includes_system_audio: true,
                includes_microphone: include_mic,
            })
        }
        SourceKind::System => {
            let mut targets = vec![CaptureTarget::default_output(DefaultDeviceMode::Follow)];
            if include_mic {
                targets.push(mic());
            }
            Ok(TargetPlan {
                targets,
                effective_source: SourceKind::System,
                display_name: "系统声音".into(),
                includes_system_audio: true,
                includes_microphone: include_mic,
            })
        }
        SourceKind::Import => Err("导入文件不需要启动录音采集。".into()),
    }
}

fn map_capture_error(err: &CapabilityError) -> String {
    match err {
        CapabilityError::PermissionDenied => "没有获得音频录制权限。请在「系统设置 → 隐私与安全性 → 麦克风 / 屏幕与系统录音」中允许「声笺」，然后重试。".into(),
        CapabilityError::NoSuchProcess | CapabilityError::PidReused | CapabilityError::StaleNativeObject(_) => "目标应用刚刚退出或发生变化，请重新检测后再试。".into(),
        CapabilityError::DeviceUnavailable => "没有找到可用的音频输入或输出设备，请检查麦克风、扬声器或耳机连接。".into(),
        CapabilityError::BackendVersionTooOld { required, observed, .. } => format!(
            "当前系统版本不支持该采集方式（需要 {}.{}.{}，当前 {}.{}.{}）。请升级 macOS 或改用其他录音来源。",
            required.0, required.1, required.2, observed.0, observed.1, observed.2
        ),
        CapabilityError::UnsupportedScope | CapabilityError::UnsupportedTargetKind | CapabilityError::TargetNotShareableApplication => "当前系统不支持这种采集方式，请尝试「现场录音」或「系统声音」。".into(),
        CapabilityError::UnsupportedFormat => "音频设备返回了不受支持的格式，请更换输入或输出设备后重试。".into(),
        other => format!("无法开始采集音频：{other:?}"),
    }
}

fn open_manager(plan: &TargetPlan) -> AppResult<CaptureManager> {
    let mono = Format::new(
        SampleType::I16,
        capture_system_or_process_audio::ByteOrder::Little,
        SAMPLE_RATE,
        audio::CHANNELS,
        Layout::Known(Arc::from([Channel::Mono])),
    )
    .map_err(|e| format!("无法配置音频输出格式：{e:?}"))?;
    let request = request(plan.targets.clone())
        .with_mixer_config(MixerConfig {
            silence_on_idle: true,
            ..MixerConfig::default()
        })
        .with_output_converter(Some(OutputConverterConfig::new(mono, DitherMode::Tpdf)));
    CaptureManager::open(request).map_err(|e| map_capture_error(&e))
}

fn read_error_message(err: &ReadError) -> String {
    format!("{err:?}")
}

/// Starts capture on a background thread. Blocks until the OS capture session is ready (or fails)
/// so permission errors are reported immediately to the UI.
#[allow(clippy::too_many_arguments)]
pub fn start_capture_thread(
    app: AppHandle,
    recording_id: String,
    session_id: String,
    source: SourceKind,
    include_mic: bool,
    wav_path: PathBuf,
    live_model_path: Option<PathBuf>,
    language: String,
) -> AppResult<ActiveRecording> {
    let plan = plan_targets(&source, include_mic)?;
    let live_requested = live_model_path.is_some();

    let controls = CaptureControls {
        stop: Arc::new(AtomicBool::new(false)),
        paused: Arc::new(AtomicBool::new(false)),
        discard: Arc::new(AtomicBool::new(false)),
        live_abort: Arc::new(AtomicBool::new(false)),
        handle: None,
    };
    let stop = controls.stop.clone();
    let paused = controls.paused.clone();
    let discard = controls.discard.clone();
    let live_abort = controls.live_abort.clone();

    let (ready_tx, ready_rx) = mpsc::sync_channel::<AppResult<RecordingStartInfo>>(1);
    let plan_for_thread = plan.clone();
    let info_for_thread = RecordingStartInfo {
        recording_id: recording_id.clone(),
        session_id,
        source: plan.effective_source.clone(),
        display_name: plan.display_name.clone(),
        includes_system_audio: plan.includes_system_audio,
        includes_microphone: plan.includes_microphone,
        live_preview: live_requested,
    };
    let info_clone = info_for_thread.clone();
    let handle = std::thread::Builder::new()
        .name("sonora-capture".into())
        .spawn(move || {
            run_capture_loop(
                app,
                plan_for_thread,
                info_clone,
                wav_path,
                live_model_path,
                language,
                stop,
                paused,
                discard,
                live_abort,
                ready_tx,
            )
        })
        .map_err(|e| format!("无法启动录音线程：{e}"))?;

    // Wait for readiness (permission prompts can take a few seconds on first run).
    let ready = ready_rx
        .recv_timeout(Duration::from_secs(60))
        .map_err(|_| "等待录音设备就绪超时。请检查系统权限或音频设备后重试。".to_string())??;

    Ok(ActiveRecording {
        info: ready,
        controls: CaptureControls {
            handle: Some(handle),
            ..controls
        },
    })
}

#[allow(clippy::too_many_arguments)]
fn run_capture_loop(
    app: AppHandle,
    plan: TargetPlan,
    info: RecordingStartInfo,
    wav_path: PathBuf,
    live_model_path: Option<PathBuf>,
    language: String,
    stop: Arc<AtomicBool>,
    paused: Arc<AtomicBool>,
    discard: Arc<AtomicBool>,
    live_abort: Arc<AtomicBool>,
    ready_tx: SyncSender<AppResult<RecordingStartInfo>>,
) -> AppResult<CaptureLoopResult> {
    let mut manager = match open_manager(&plan) {
        Ok(manager) => manager,
        Err(err) => {
            let _ = ready_tx.send(Err(err.clone()));
            return Err(err);
        }
    };
    let format = manager
        .output_format()
        .cloned()
        .ok_or_else(|| "录音会话没有可用的输出格式。".to_string())?;
    if format.rate() != SAMPLE_RATE || format.channels() != 1 || format.sample() != SampleType::I16
    {
        let err = format!(
            "录音输出格式异常（{} Hz / {} 声道 / {:?}），已停止录音。",
            format.rate(),
            format.channels(),
            format.sample()
        );
        let _ = ready_tx.send(Err(err.clone()));
        return Err(err);
    }
    if let Some(parent) = wav_path.parent() {
        if let Err(e) = std::fs::create_dir_all(parent) {
            let err = format!("无法创建录音目录：{e}");
            let _ = ready_tx.send(Err(err.clone()));
            return Err(err);
        }
    }
    let mut writer = match WavStreamWriter::create(&wav_path) {
        Ok(writer) => writer,
        Err(err) => {
            let _ = ready_tx.send(Err(err.clone()));
            return Err(err);
        }
    };

    // Live preview thread (local Whisper only).
    let mut live_tx: Option<mpsc::Sender<LivePreviewMessage>> = None;
    let mut live_handle: Option<JoinHandle<()>> = None;
    if let Some(model_path) = live_model_path {
        let (tx, rx) = mpsc::channel::<LivePreviewMessage>();
        live_tx = Some(tx);
        let app_live = app.clone();
        let abort_live = live_abort.clone();
        live_handle = Some(std::thread::spawn(move || {
            run_live_preview(app_live, model_path, language, rx, abort_live);
        }));
    }

    if ready_tx.send(Ok(info)).is_err() {
        // Frontend gave up waiting; clean up immediately.
        manager.stop(Stop::Abort);
        let _ = manager.wait_cleanup(Duration::from_secs(1));
        let _ = writer.finalize();
        return Ok(CaptureLoopResult {
            frames: 0,
            duration_ms: 0,
            capture_error: Some("录音启动被取消。".into()),
            discarded: true,
        });
    }

    let frames_per_read = (SAMPLE_RATE / 10) as usize; // 100 ms
    let mut capture_error: Option<String> = None;
    let mut smoothed_level = 0.0f32;
    let mut last_tick = Instant::now();

    while !stop.load(Ordering::Relaxed) {
        let result = match manager.read(frames_per_read, Duration::from_millis(150)) {
            Ok(result) => result,
            Err(err) => {
                if !stop.load(Ordering::Relaxed) {
                    capture_error = Some(format!("采集音频时出错：{}", read_error_message(&err)));
                }
                break;
            }
        };
        let is_paused = paused.load(Ordering::Relaxed);

        let mut bytes: Vec<u8> = Vec::new();
        if result.frames > 0 && !is_paused && !discard.load(Ordering::Relaxed) {
            bytes.reserve(result.frames.min(frames_per_read * 4) * BYTES_PER_FRAME);
            for chunk in &result.chunks {
                bytes.extend_from_slice(chunk.bytes());
            }
            if !bytes.is_empty() {
                let aligned = bytes.len() - (bytes.len() % BYTES_PER_FRAME);
                bytes.truncate(aligned);
                if let Err(err) = writer.write_pcm_bytes(&bytes) {
                    capture_error = Some(err);
                    break;
                }
                let samples: Vec<i16> = bytes
                    .chunks_exact(2)
                    .map(|pair| i16::from_le_bytes([pair[0], pair[1]]))
                    .collect();
                let level = audio::visual_level_from_i16(&samples);
                smoothed_level = smoothed_level * 0.45 + level * 0.55;
                if let Some(tx) = live_tx.as_ref() {
                    let _ = tx.send(LivePreviewMessage(samples));
                }
            }
        } else if !is_paused {
            smoothed_level *= 0.85;
        }

        if last_tick.elapsed() >= Duration::from_millis(90) {
            let _ = app.emit(
                "recording:tick",
                &RecorderTick {
                    elapsed_ms: writer.elapsed_ms(),
                    level: if is_paused {
                        0.0
                    } else {
                        smoothed_level.clamp(0.0, 1.0)
                    },
                    paused: is_paused,
                },
            );
            last_tick = Instant::now();
        }
        if bytes.is_empty() {
            // `read` blocks up to 150ms; this also keeps the loop responsive when idle.
        }
    }

    live_abort.store(true, Ordering::Relaxed);
    drop(live_tx);
    manager.stop(Stop::Drain);
    let _ = manager.wait_cleanup(Duration::from_secs(2));
    let discarded = discard.load(Ordering::Relaxed);
    let frames = writer.finalize()?;
    if let Some(handle) = live_handle {
        let _ = handle.join();
    }
    let _ = app.emit(
        "recording:tick",
        &RecorderTick {
            elapsed_ms: frames * 1000 / SAMPLE_RATE as u64,
            level: 0.0,
            paused: false,
        },
    );
    Ok(CaptureLoopResult {
        frames,
        duration_ms: frames * 1000 / SAMPLE_RATE as u64,
        capture_error,
        discarded,
    })
}

fn run_live_preview(
    app: AppHandle,
    model_path: PathBuf,
    language: String,
    rx: mpsc::Receiver<LivePreviewMessage>,
    abort: Arc<AtomicBool>,
) {
    const WINDOW_SAMPLES: usize = SAMPLE_RATE as usize * 8;
    let mut pending: Vec<f32> = Vec::with_capacity(WINDOW_SAMPLES + 4096);
    let mut cursor_ms: u64 = 0;
    let mut reported_error = false;
    while let Ok(message) = rx.recv() {
        if abort.load(Ordering::Relaxed) {
            break;
        }
        pending.extend(message.0.into_iter().map(|s| s as f32 / 32768.0));
        while pending.len() >= WINDOW_SAMPLES {
            if abort.load(Ordering::Relaxed) {
                return;
            }
            let window: Vec<f32> = pending.drain(..WINDOW_SAMPLES).collect();
            let start_ms = cursor_ms;
            let end_ms = start_ms + (WINDOW_SAMPLES as u64 * 1000 / SAMPLE_RATE as u64);
            cursor_ms = end_ms;
            match transcribe::transcribe_preview(&model_path, &language, &window, &abort) {
                Ok(text) => {
                    let text = text.trim().to_string();
                    if !text.is_empty() && !abort.load(Ordering::Relaxed) {
                        let _ = app.emit(
                            "recording:live",
                            &LiveTranscriptPreview {
                                start_ms,
                                end_ms,
                                text,
                            },
                        );
                    }
                }
                Err(err) => {
                    if !reported_error && !abort.load(Ordering::Relaxed) {
                        reported_error = true;
                        eprintln!("[sonora] live preview unavailable: {err}");
                    }
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn microphone_plan_uses_only_microphone() {
        let plan = plan_targets(&SourceKind::Microphone, false).unwrap();
        assert_eq!(plan.targets.len(), 1);
        assert_eq!(plan.effective_source, SourceKind::Microphone);
        assert!(plan.includes_microphone);
        assert!(!plan.includes_system_audio);
    }

    #[test]
    fn system_plan_optionally_mixes_microphone() {
        let plan = plan_targets(&SourceKind::System, true).unwrap();
        assert_eq!(plan.targets.len(), 2);
        assert_eq!(plan.effective_source, SourceKind::System);
        assert!(plan.includes_system_audio);
        assert!(plan.includes_microphone);
    }

    #[test]
    fn import_is_rejected_for_capture() {
        assert!(plan_targets(&SourceKind::Import, true).is_err());
    }

    #[test]
    fn permission_errors_are_actionable() {
        let msg = map_capture_error(&CapabilityError::PermissionDenied);
        assert!(msg.contains("系统设置"));
        assert!(msg.contains("麦克风"));
    }
}
