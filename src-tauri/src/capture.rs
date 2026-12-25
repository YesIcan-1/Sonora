use crate::audio::{self, WavStreamWriter, BYTES_PER_FRAME, SAMPLE_RATE};
use crate::mic::ChannelMixer;
use crate::models::{
    AppResult, LiveTranscriptPreview, MeetingStatus, RecorderTick, RecordingStartInfo, SourceKind,
};
use crate::transcribe;
use capture_system_or_process_audio::{
    converter::OutputConverter, discover_query, request, ByteOrder, CapabilityError,
    CaptureManager, CaptureTarget, Channel, DefaultDeviceMode, Discovery, DiscoveryQuery,
    DitherMode, Format, Layout, MixerConfig, OnRootExit, OutputConverterConfig, PlatformOs,
    ProcessScope, ReadError, SampleType, Stop,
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
    enhance_microphone: bool,
}

enum ReaderMessage {
    Block(Vec<i16>),
    Error(String),
}

/// Extra lift applied to the microphone track when mixing with internal audio.
const MIX_MIC_GAIN: f32 = 1.4;
/// 100 ms of 16 kHz mono PCM.
const BLOCK_FRAMES: usize = (SAMPLE_RATE / 10) as usize;

fn is_builtin_microphone_identity(id: &str, name: &str) -> bool {
    let id_lower = id.trim().to_ascii_lowercase();
    if id_lower == "builtinmicrophonedevice" || id_lower.contains("builtinmicrophone") {
        return true;
    }
    if id_lower.contains("aggregate")
        || id_lower.contains("private")
        || id_lower.contains("blackhole")
        || id_lower.contains("virtual")
        || id_lower.contains("loopback")
    {
        return false;
    }
    let name_lower = name.to_lowercase();
    [
        "macbook",
        "imac",
        "mac mini",
        "mac studio",
        "mac pro",
        "built-in",
        "builtin",
        "内建",
        "内置",
    ]
    .iter()
    .any(|keyword| name_lower.contains(keyword))
}

/// Prefers the Mac's built-in microphone array when available (better voice pickup than
/// Bluetooth/continuity mics, and uses the machine's own mic as requested); falls back to the
/// system default input device following OS switches.
fn preferred_microphone_target() -> CaptureTarget {
    let discovered = discover_query(&DiscoveryQuery::input_devices_for_os(PlatformOs::current()))
        .ok()
        .and_then(|catalog| {
            catalog.input_devices.into_iter().find(|target| {
                is_builtin_microphone_identity(
                    target.device_id().map(|s| s.as_ref()).unwrap_or(""),
                    target.name().map(|s| s.as_ref()).unwrap_or(""),
                )
            })
        });
    discovered.unwrap_or_else(|| CaptureTarget::microphone(DefaultDeviceMode::Follow))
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
            message: Some("未检测到正在运行的腾讯会议。内部音频会直接录制整台电脑的声音。".into()),
        },
    }
}

fn plan_targets(source: &SourceKind, include_mic: bool) -> AppResult<TargetPlan> {
    match source {
        SourceKind::Microphone => Ok(TargetPlan {
            targets: vec![CaptureTarget::microphone(DefaultDeviceMode::Pin)],
            effective_source: SourceKind::Microphone,
            display_name: "外部音频".into(),
            includes_system_audio: false,
            includes_microphone: true,
            enhance_microphone: true,
        }),
        SourceKind::TencentMeeting => {
            // Legacy source kept for compatibility; new recordings use internal audio capture.
            let mut targets = Vec::new();
            let meeting = find_tencent_meeting_target();
            let (meeting_found, display_name) = match meeting {
                Ok(target) => {
                    targets.push(target);
                    (true, "腾讯会议".to_string())
                }
                Err(_) => {
                    targets.push(CaptureTarget::default_output(DefaultDeviceMode::Follow));
                    (false, "内部音频".to_string())
                }
            };
            if include_mic {
                targets.push(preferred_microphone_target());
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
                enhance_microphone: false,
            })
        }
        SourceKind::System => {
            let mut targets = vec![CaptureTarget::default_output(DefaultDeviceMode::Follow)];
            if include_mic {
                targets.push(preferred_microphone_target());
            }
            Ok(TargetPlan {
                targets,
                effective_source: SourceKind::System,
                display_name: "内部音频".into(),
                includes_system_audio: true,
                includes_microphone: include_mic,
                enhance_microphone: false,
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
        CapabilityError::UnsupportedScope | CapabilityError::UnsupportedTargetKind | CapabilityError::TargetNotShareableApplication => "当前系统不支持这种采集方式，请尝试「外部音频」或「内部音频」。".into(),
        CapabilityError::UnsupportedFormat => "音频设备返回了不受支持的格式，请更换输入或输出设备后重试。".into(),
        other => format!("无法开始采集音频：{other:?}"),
    }
}

fn open_manager(target: &CaptureTarget, native_channels: bool) -> AppResult<CaptureManager> {
    let request = request(vec![target.clone()]).with_mixer_config(MixerConfig {
        silence_on_idle: true,
        ..MixerConfig::default()
    });
    if native_channels {
        // The HAL exposes the selected device's interleaved input without a library downmix.
        return CaptureManager::open(request).map_err(|e| map_capture_error(&e));
    }
    let mono = Format::new(
        SampleType::I16,
        capture_system_or_process_audio::ByteOrder::Little,
        SAMPLE_RATE,
        audio::CHANNELS,
        Layout::Known(Arc::from([Channel::Mono])),
    )
    .map_err(|e| format!("无法配置音频输出格式：{e:?}"))?;
    let request =
        request.with_output_converter(Some(OutputConverterConfig::new(mono, DitherMode::Tpdf)));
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
    live_model_path: Option<transcribe::LocalModel>,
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
        input_channels: None,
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

struct MicrophoneInput {
    converter: OutputConverter,
    mixer: ChannelMixer,
    converted: Vec<u8>,
    interleaved: Vec<i16>,
}

impl MicrophoneInput {
    fn new(source: &Format) -> AppResult<Self> {
        let channels = source.channels();
        let destination = Format::new(
            SampleType::I16,
            ByteOrder::Little,
            SAMPLE_RATE,
            channels,
            source.layout().clone(),
        )
        .map_err(|e| format!("麦克风采样格式不受支持：{e:?}"))?;
        let converter = OutputConverter::new(
            source.clone(),
            OutputConverterConfig::new(destination, DitherMode::None),
            (source.rate() / 10).max(BLOCK_FRAMES as u32) as usize,
        )
        .map_err(|e| format!("无法初始化麦克风重采样：{e:?}"))?;
        Ok(Self {
            converter,
            mixer: ChannelMixer::new(usize::from(channels)),
            converted: Vec::new(),
            interleaved: Vec::new(),
        })
    }

    fn push(&mut self, bytes: &[u8]) -> AppResult<()> {
        self.converter
            .convert_into(bytes, &mut self.converted)
            .map_err(|e| format!("无法处理麦克风音频：{e:?}"))?;
        self.interleaved.extend(pcm_samples(&self.converted));
        Ok(())
    }

    fn finish_block(&mut self, output: &mut Vec<i16>) {
        self.mixer.append(&self.interleaved, output);
        self.interleaved.clear();
    }
}

fn pcm_samples(bytes: &[u8]) -> impl Iterator<Item = i16> + '_ {
    bytes
        .chunks_exact(2)
        .map(|pair| i16::from_le_bytes([pair[0], pair[1]]))
}

#[allow(clippy::too_many_arguments)]
fn spawn_capture_reader(
    mut manager: CaptureManager,
    tx: SyncSender<ReaderMessage>,
    stop: Arc<AtomicBool>,
    reader_stop: Arc<AtomicBool>,
    native_mic: bool,
) -> JoinHandle<()> {
    std::thread::Builder::new()
        .name("sonora-audio-reader".into())
        .spawn(move || {
            let mut microphone: Option<MicrophoneInput> = None;
            let read_frames = if native_mic {
                manager
                    .output_format()
                    .map(|format| (format.rate() as usize / 10).max(1))
                    .unwrap_or(BLOCK_FRAMES)
            } else {
                BLOCK_FRAMES
            };
            'capture: while !stop.load(Ordering::Relaxed) && !reader_stop.load(Ordering::Relaxed) {
                match manager.read(read_frames, Duration::from_millis(150)) {
                    Ok(result) => {
                        if result.frames == 0 {
                            continue;
                        }
                        let mut samples = Vec::with_capacity(BLOCK_FRAMES);
                        for chunk in &result.chunks {
                            if native_mic {
                                let format = chunk.block.format();
                                if microphone
                                    .as_ref()
                                    .is_none_or(|input| input.converter.input_format() != format)
                                {
                                    if let Some(previous) = microphone.as_mut() {
                                        previous.finish_block(&mut samples);
                                    }
                                    match MicrophoneInput::new(format) {
                                        Ok(input) => microphone = Some(input),
                                        Err(error) => {
                                            let _ = tx.send(ReaderMessage::Error(error));
                                            break 'capture;
                                        }
                                    }
                                }
                                if let Err(error) = microphone.as_mut().unwrap().push(chunk.bytes())
                                {
                                    let _ = tx.send(ReaderMessage::Error(error));
                                    break 'capture;
                                }
                            } else {
                                samples.extend(pcm_samples(chunk.bytes()));
                            }
                        }
                        if let Some(input) = microphone.as_mut() {
                            input.finish_block(&mut samples);
                        }
                        if !samples.is_empty() && tx.send(ReaderMessage::Block(samples)).is_err() {
                            break;
                        }
                    }
                    Err(err) => {
                        if !stop.load(Ordering::Relaxed) && !reader_stop.load(Ordering::Relaxed) {
                            let _ = tx.send(ReaderMessage::Error(format!(
                                "采集音频时出错：{}",
                                read_error_message(&err)
                            )));
                        }
                        break;
                    }
                }
            }
            manager.stop(Stop::Drain);
            let _ = manager.wait_cleanup(Duration::from_secs(2));
        })
        .unwrap_or_else(|_| std::thread::spawn(|| {}))
}

#[allow(clippy::too_many_arguments)]
fn run_capture_loop(
    app: AppHandle,
    plan: TargetPlan,
    mut info: RecordingStartInfo,
    wav_path: PathBuf,
    live_model_path: Option<transcribe::LocalModel>,
    language: String,
    stop: Arc<AtomicBool>,
    paused: Arc<AtomicBool>,
    discard: Arc<AtomicBool>,
    live_abort: Arc<AtomicBool>,
    ready_tx: SyncSender<AppResult<RecordingStartInfo>>,
) -> AppResult<CaptureLoopResult> {
    // Open each target independently. macOS process taps and HAL microphone streams could not be
    // combined reliably by the capture library's own multi-input mixer on this system
    // (ServerUnavailable), so internal audio and microphone are read separately and mixed here.
    let mut managers: Vec<CaptureManager> = Vec::with_capacity(plan.targets.len());
    for target in &plan.targets {
        match open_manager(target, plan.enhance_microphone) {
            Ok(manager) => managers.push(manager),
            Err(err) => {
                for mut opened in managers {
                    opened.stop(Stop::Abort);
                    let _ = opened.wait_cleanup(Duration::from_secs(1));
                }
                let _ = ready_tx.send(Err(err.clone()));
                return Err(err);
            }
        }
    }
    if managers.is_empty() {
        let err = "没有可用的音频采集目标。".to_string();
        let _ = ready_tx.send(Err(err.clone()));
        return Err(err);
    }
    for manager in &managers {
        let format = manager
            .output_format()
            .cloned()
            .ok_or_else(|| "录音会话没有可用的输出格式。".to_string())?;
        if plan.enhance_microphone {
            info.input_channels = Some(format.channels());
        } else if format.rate() != SAMPLE_RATE
            || format.channels() != 1
            || format.sample() != SampleType::I16
        {
            let err = format!(
                "录音输出格式异常（{} Hz / {} 声道 / {:?}），已停止录音。",
                format.rate(),
                format.channels(),
                format.sample()
            );
            for mut opened in managers {
                opened.stop(Stop::Abort);
                let _ = opened.wait_cleanup(Duration::from_secs(1));
            }
            let _ = ready_tx.send(Err(err.clone()));
            return Err(err);
        }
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
            for mut opened in managers {
                opened.stop(Stop::Abort);
                let _ = opened.wait_cleanup(Duration::from_secs(1));
            }
            let _ = ready_tx.send(Err(err.clone()));
            return Err(err);
        }
    };

    // Local preview never blocks the capture stream.
    let mut live_tx: Option<mpsc::Sender<LivePreviewMessage>> = None;
    let mut live_handle: Option<JoinHandle<()>> = None;
    if let Some(model_path) = live_model_path {
        let (tx, rx) = mpsc::channel::<LivePreviewMessage>();
        live_tx = Some(tx);
        let app_live = app.clone();
        let abort_live = live_abort.clone();
        live_handle = Some(std::thread::spawn(move || match model_path {
            transcribe::LocalModel::Whisper(path) => {
                run_whisper_preview(app_live, path, language, rx, abort_live);
            }
            transcribe::LocalModel::SenseVoice(path) => {
                match crate::sensevoice::LivePreview::new(&path, &language) {
                    Ok(mut preview) => {
                        while let Ok(message) = rx.recv() {
                            if abort_live.load(Ordering::Relaxed) {
                                break;
                            }
                            preview.accept(&message.0, &abort_live, |update| {
                                if !abort_live.load(Ordering::Relaxed) {
                                    crate::mini::emit_preview(&app_live, update);
                                }
                            });
                        }
                    }
                    Err(err) => eprintln!("[sonora] live preview unavailable: {err}"),
                }
            }
        }));
    }

    let reader_stop = Arc::new(AtomicBool::new(false));
    let mut readers: Vec<JoinHandle<()>> = Vec::new();
    let mut receivers: Vec<mpsc::Receiver<ReaderMessage>> = Vec::new();
    for manager in managers.drain(..) {
        let (tx, rx) = mpsc::sync_channel::<ReaderMessage>(8);
        let handle = spawn_capture_reader(
            manager,
            tx,
            stop.clone(),
            reader_stop.clone(),
            plan.enhance_microphone,
        );
        readers.push(handle);
        receivers.push(rx);
    }

    if ready_tx.send(Ok(info)).is_err() {
        // Frontend gave up waiting; clean up immediately.
        reader_stop.store(true, Ordering::Relaxed);
        receivers.clear();
        for handle in readers {
            let _ = handle.join();
        }
        let _ = writer.finalize();
        return Ok(CaptureLoopResult {
            frames: 0,
            duration_ms: 0,
            capture_error: Some("录音启动被取消。".into()),
            discarded: true,
        });
    }

    let dual = receivers.len() > 1;
    let primary_rx = receivers.remove(0);
    let mic_rx = if dual {
        Some(receivers.remove(0))
    } else {
        None
    };
    let mut mic_available = dual;

    let mut capture_error: Option<String> = None;
    let mut smoothed_level = 0.0f32;
    let mut last_tick = Instant::now();
    let mut mic_enhancer = audio::MicEnhancer::new();

    while !stop.load(Ordering::Relaxed) {
        let mut block: Option<Vec<i16>> = None;
        match primary_rx.recv_timeout(Duration::from_millis(350)) {
            Ok(ReaderMessage::Block(samples)) => {
                if let (Some(rx), true) = (mic_rx.as_ref(), mic_available) {
                    let mic_samples = match rx.recv_timeout(Duration::from_millis(140)) {
                        Ok(ReaderMessage::Block(samples)) => Some(samples),
                        Ok(ReaderMessage::Error(message)) => {
                            if capture_error.is_none() {
                                capture_error = Some(message);
                            }
                            mic_available = false;
                            None
                        }
                        Err(mpsc::RecvTimeoutError::Timeout) => None,
                        Err(mpsc::RecvTimeoutError::Disconnected) => {
                            mic_available = false;
                            None
                        }
                    };
                    let combined = audio::mix_pcm_i16(
                        &samples,
                        mic_samples.as_deref().unwrap_or(&[]),
                        MIX_MIC_GAIN,
                    );
                    block = Some(combined);
                } else {
                    block = Some(samples);
                }
            }
            Ok(ReaderMessage::Error(message)) => {
                if !stop.load(Ordering::Relaxed) {
                    capture_error = Some(message);
                }
                break;
            }
            Err(mpsc::RecvTimeoutError::Timeout) => {}
            Err(mpsc::RecvTimeoutError::Disconnected) => {
                if !stop.load(Ordering::Relaxed) && capture_error.is_none() {
                    capture_error = Some("音频采集意外中断，已保存可用的部分。".into());
                }
                break;
            }
        }

        let is_paused = paused.load(Ordering::Relaxed);
        if let Some(samples) = block {
            if !is_paused && !discard.load(Ordering::Relaxed) {
                let mut samples = samples;
                if plan.enhance_microphone {
                    mic_enhancer.process_i16(&mut samples);
                }
                let mut bytes = Vec::with_capacity(samples.len() * BYTES_PER_FRAME);
                for sample in &samples {
                    bytes.extend_from_slice(&sample.to_le_bytes());
                }
                if let Err(err) = writer.write_pcm_bytes(&bytes) {
                    capture_error = Some(err);
                    break;
                }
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
    }

    reader_stop.store(true, Ordering::Relaxed);
    drop(primary_rx);
    drop(mic_rx);
    for handle in readers {
        let _ = handle.join();
    }
    live_abort.store(true, Ordering::Relaxed);
    drop(live_tx);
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

fn run_whisper_preview(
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
                        crate::mini::emit_preview(
                            &app,
                            LiveTranscriptPreview {
                                start_ms,
                                end_ms,
                                text,
                                partial: false,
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
    fn native_multichannel_capture_resamples_and_reaches_the_live_channel() {
        let source = Format::new(
            SampleType::F32,
            ByteOrder::Little,
            48_000,
            3,
            Layout::Unknown,
        )
        .unwrap();
        let mut input = MicrophoneInput::new(&source).unwrap();
        let data: Vec<u8> = (0..4800)
            .flat_map(|frame| {
                let signal = (frame as f32 * 0.054).sin() * 0.16;
                [0.0f32, 0.0f32, signal]
                    .into_iter()
                    .flat_map(f32::to_le_bytes)
            })
            .collect();
        let mut output = Vec::new();
        for packet in data.chunks(600 * source.bytes_per_frame()) {
            input.push(packet).unwrap();
        }
        input.finish_block(&mut output);
        assert!((1500..=1600).contains(&output.len()));
        assert!(output.iter().any(|&sample| sample > 4000));
    }

    #[test]
    fn microphone_plan_uses_only_microphone() {
        let plan = plan_targets(&SourceKind::Microphone, false).unwrap();
        assert_eq!(plan.targets.len(), 1);
        assert_eq!(plan.effective_source, SourceKind::Microphone);
        assert!(plan.includes_microphone);
        assert!(!plan.includes_system_audio);
        assert!(plan.enhance_microphone);
    }

    #[test]
    fn system_plan_optionally_mixes_microphone() {
        let plan = plan_targets(&SourceKind::System, true).unwrap();
        assert_eq!(plan.targets.len(), 2);
        assert_eq!(plan.effective_source, SourceKind::System);
        assert!(plan.includes_system_audio);
        assert!(plan.includes_microphone);
        assert!(!plan.enhance_microphone);
        let solo = plan_targets(&SourceKind::System, false).unwrap();
        assert_eq!(solo.targets.len(), 1);
        assert!(!solo.includes_microphone);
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

    #[test]
    fn detects_builtin_microphone_identities() {
        assert!(is_builtin_microphone_identity(
            "BuiltInMicrophoneDevice",
            "MacBook Pro麦克风"
        ));
        assert!(is_builtin_microphone_identity("", "MacBook Pro Microphone"));
        assert!(is_builtin_microphone_identity("", "内建麦克风"));
        assert!(!is_builtin_microphone_identity(
            "WkkkkksiPhone",
            "Wkkkkk's iPhone麦克风"
        ));
        assert!(!is_builtin_microphone_identity(
            "MiRemoteV",
            "MiRemoteV 2ch"
        ));
        assert!(!is_builtin_microphone_identity(
            "CADefaultDeviceAggregate-1",
            "MacBook Pro麦克风"
        ));
        assert!(!is_builtin_microphone_identity(
            "BlackHole2ch",
            "BlackHole 2ch"
        ));
    }
}
