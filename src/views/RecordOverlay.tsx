import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Download,
  Mic,
  Monitor,
  Pause,
  Play,
  RefreshCw,
  Sparkles,
  Square,
  Video,
  X,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useApp } from "../app-context";
import { api, errorMessage } from "../lib/bridge";
import { formatClock, formatDuration, SOURCE_LABEL } from "../lib/format";
import type {
  LiveTranscriptPreview,
  MeetingStatus,
  ModelProgress,
  RecordingStartInfo,
  SourceKind,
} from "../lib/types";
import { LiveWaveform } from "../components/Wave";
import { Kbd, Modal, Spinner, Switch } from "../components/ui";

type Phase = "setup" | "starting" | "recording";

const SOURCE_OPTIONS: { value: SourceKind; title: string; desc: string; icon: typeof Mic }[] = [
  { value: "microphone", title: "现场录音", desc: "用麦克风记录当面交谈、灵感或课程", icon: Mic },
  { value: "tencent_meeting", title: "腾讯会议", desc: "采集会议声音，可同时录入你的麦克风", icon: Video },
  { value: "system", title: "系统声音", desc: "录制电脑里正在播放的任何声音", icon: Monitor },
];

function validSource(source?: SourceKind): source is SourceKind {
  return source === "microphone" || source === "tencent_meeting" || source === "system";
}

export default function RecordOverlay({
  autoStart = false,
  preferredSource,
  toggleSignal,
  onActiveChange,
}: {
  autoStart?: boolean;
  preferredSource?: SourceKind;
  toggleSignal: number;
  onActiveChange: (active: boolean) => void;
}) {
  const { bootstrap, progress, closeRecorder, openDetail, openSettings, refreshBootstrap, toast, confirm } = useApp();
  if (!bootstrap) return null;
  const settings = bootstrap.settings;

  const initialSource: SourceKind = validSource(preferredSource)
    ? preferredSource
    : validSource(settings.lastSource)
      ? settings.lastSource
      : "microphone";

  const [phase, setPhase] = useState<Phase>("setup");
  const [source, setSource] = useState<SourceKind>(initialSource);
  const [includeMic, setIncludeMic] = useState(initialSource !== "system");
  const [meeting, setMeeting] = useState<MeetingStatus>(bootstrap.meeting);
  const [meetingChecking, setMeetingChecking] = useState(false);
  const [info, setInfo] = useState<RecordingStartInfo | null>(null);
  const [elapsedMs, setElapsedMs] = useState(0);
  const [level, setLevel] = useState(0);
  const [paused, setPaused] = useState(false);
  const [liveParts, setLiveParts] = useState<LiveTranscriptPreview[]>([]);
  const [startError, setStartError] = useState<string | null>(null);
  const [stopping, setStopping] = useState(false);
  const [modelProgress, setModelProgress] = useState<ModelProgress | null>(null);
  const [pendingStart, setPendingStart] = useState(false);
  const [downloadError, setDownloadError] = useState<string | null>(null);

  const phaseRef = useRef<Phase>("setup");
  const sourceRef = useRef(source);
  const includeMicRef = useRef(includeMic);
  const stoppingRef = useRef(false);
  const pendingStartRef = useRef(false);
  const activeNotifiedRef = useRef(false);
  const didAutoStartRef = useRef(false);
  const lastToggleRef = useRef(toggleSignal);
  const livePanelRef = useRef<HTMLDivElement | null>(null);
  const cardRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const beginRecordingRef = useRef<(src: SourceKind, mic: boolean) => Promise<void>>(async () => undefined);
  const handlePrimaryRef = useRef<() => void>(() => undefined);
  const requestCloseRef = useRef<() => void>(() => undefined);
  const stopRef = useRef<() => Promise<void>>(async () => undefined);
  const stableClose = useCallback(() => { requestCloseRef.current(); }, []);
  phaseRef.current = phase;
  sourceRef.current = source;
  includeMicRef.current = includeMic;
  stoppingRef.current = stopping;
  pendingStartRef.current = pendingStart;

  const models = bootstrap.models;
  const currentLocalModel = models.find((m) => m.id === settings.transcription.localModelId);
  const canDownloadInline =
    settings.transcription.engine === "local" &&
    !settings.transcription.customModelPath.trim() &&
    Boolean(currentLocalModel);
  const downloadTargetId = canDownloadInline ? currentLocalModel!.id : null;
  const downloading = Boolean(
    modelProgress && modelProgress.status === "downloading" && modelProgress.modelId === downloadTargetId,
  );
  const downloadPercent = downloading ? Math.max(0, Math.min(100, Math.round(modelProgress!.percent))) : 0;

  const setActive = useCallback((active: boolean) => {
    activeNotifiedRef.current = active;
    onActiveChange(active);
  }, [onActiveChange]);

  const detectMeeting = useCallback(async () => {
    setMeetingChecking(true);
    try {
      const next = await api.detectMeeting();
      setMeeting(next);
    } catch {
      // Keep previous status; detection is best-effort.
    } finally {
      setMeetingChecking(false);
    }
  }, []);

  useEffect(() => {
    void detectMeeting();
  }, [detectMeeting]);

  const beginRecording = useCallback(async (src: SourceKind, mic: boolean) => {
    if (phaseRef.current === "recording" || phaseRef.current === "starting") return;
    setStartError(null);
    setDownloadError(null);
    setPhase("starting");
    phaseRef.current = "starting";
    setLiveParts([]);
    setElapsedMs(0);
    setLevel(0);
    setPaused(false);
    setInfo(null);
    try {
      const res = await api.startRecording(src, mic);
      setInfo(res);
      setPhase("recording");
      phaseRef.current = "recording";
      setActive(true);
      setSource(res.source === "system" && src === "tencent_meeting" ? "tencent_meeting" : res.source);
    } catch (err) {
      setPhase("setup");
      phaseRef.current = "setup";
      setStartError(errorMessage(err));
      setActive(false);
      void detectMeeting();
    }
  }, [detectMeeting, setActive]);
  beginRecordingRef.current = beginRecording;

  // Live events from the capture backend.
  useEffect(() => {
    const disposers: Array<() => void> = [];
    let cancelled = false;
    const register = async <K extends Parameters<typeof api.subscribe>[0]>(
      event: K,
      handler: Parameters<typeof api.subscribe<K>>[1],
    ) => {
      const unlisten = await api.subscribe(event, handler);
      if (cancelled) unlisten();
      else disposers.push(unlisten);
    };
    void (async () => {
      await register("recording:tick", (tick) => {
        setElapsedMs(tick.elapsedMs);
        setLevel(tick.level);
        setPaused(tick.paused);
      });
      await register("recording:live", (preview) => {
        setLiveParts((prev) => [...prev, preview]);
      });
    })();
    return () => {
      cancelled = true;
      disposers.forEach((d) => d());
    };
  }, []);

  // Model download progress (only react to the model relevant to this overlay).
  useEffect(() => {
    let cancelled = false;
    let unlisten: (() => void) | null = null;
    void api
      .subscribe("model:progress", (progressEvent) => {
        if (cancelled) return;
        if (!downloadTargetId || progressEvent.modelId !== downloadTargetId) return;
        setModelProgress(progressEvent);
        if (progressEvent.status === "done") {
          void refreshBootstrap();
          if (pendingStartRef.current) {
            pendingStartRef.current = false;
            setPendingStart(false);
            void beginRecordingRef.current(sourceRef.current, includeMicRef.current);
          }
        } else if (progressEvent.status === "error") {
          pendingStartRef.current = false;
          setPendingStart(false);
          setDownloadError(progressEvent.message ?? "模型下载失败，请检查网络后重试。");
          void refreshBootstrap();
        } else if (progressEvent.status === "cancelled") {
          pendingStartRef.current = false;
          setPendingStart(false);
        }
      })
      .then((fn) => {
        if (cancelled) fn();
        else unlisten = fn;
      });
    return () => {
      cancelled = true;
      unlisten?.();
    };
  }, [downloadTargetId, refreshBootstrap]);

  // Keep the live transcript scrolled to the latest lines.
  useEffect(() => {
    if (livePanelRef.current) {
      livePanelRef.current.scrollTop = livePanelRef.current.scrollHeight;
    }
  }, [liveParts]);

  // Leaving the overlay while starting shouldn't leave a dangling session.
  useEffect(() => {
    return () => {
      if (phaseRef.current === "recording") {
        // The parent only unmounts after stop/discard, so this is a defensive cleanup.
        void api.discardRecording().catch(() => undefined);
      }
    };
  }, []);

  const startModelDownload = useCallback(async (startAfter: boolean) => {
    if (!downloadTargetId) return;
    setDownloadError(null);
    setPendingStart(startAfter);
    pendingStartRef.current = startAfter;
    setModelProgress({
      modelId: downloadTargetId,
      status: "downloading",
      downloaded: 0,
      total: (currentLocalModel?.sizeMb ?? 0) * 1024 * 1024,
      percent: 0,
      message: "正在连接模型仓库…",
    });
    try {
      await api.downloadModel(downloadTargetId);
    } catch (err) {
      pendingStartRef.current = false;
      setPendingStart(false);
      setModelProgress(null);
      setDownloadError(errorMessage(err));
    }
  }, [currentLocalModel?.sizeMb, downloadTargetId]);

  const cancelDownload = async () => {
    if (!downloadTargetId) return;
    try {
      await api.cancelModelDownload(downloadTargetId);
    } catch (err) {
      toast(errorMessage(err), "error");
    }
  };

  const downloadingRef = useRef(downloading);
  downloadingRef.current = downloading;
  const startModelDownloadRef = useRef(startModelDownload);
  startModelDownloadRef.current = startModelDownload;

  const handlePrimary = useCallback(() => {
    if (phaseRef.current !== "setup" || stoppingRef.current) return;
    if (bootstrap.transcriptionReady) {
      void beginRecordingRef.current(sourceRef.current, sourceRef.current === "microphone" ? false : includeMicRef.current);
      return;
    }
    if (canDownloadInline && downloadTargetId && !currentLocalModel?.installed) {
      if (downloadingRef.current) return;
      void startModelDownloadRef.current(true);
      return;
    }
    closeRecorder();
    openSettings("transcription");
  }, [bootstrap.transcriptionReady, canDownloadInline, closeRecorder, currentLocalModel?.installed, downloadTargetId, openSettings]);
  handlePrimaryRef.current = handlePrimary;

  const doStop = useCallback(async () => {
    if (stoppingRef.current) return;
    stoppingRef.current = true;
    setStopping(true);
    try {
      const summary = await api.stopRecording();
      phaseRef.current = "setup";
      setActive(false);
      openDetail(summary.id, "minutes");
      toast(bootstrap.agentConfigured ? "录音已保存，正在本地转写并整理纪要…" : "录音已保存，正在本地转写…", "info");
    } catch (err) {
      stoppingRef.current = false;
      setStopping(false);
      setPhase("setup");
      phaseRef.current = "setup";
      setInfo(null);
      setStartError(errorMessage(err));
      setActive(false);
      toast(errorMessage(err), "error");
    }
  }, [bootstrap.agentConfigured, openDetail, setActive, toast]);
  stopRef.current = doStop;

  const requestClose = useCallback(async () => {
    // A confirmation dialog sits above this modal; let it handle Escape first.
    if (document.querySelector(".confirm-modal")) return;
    if (phaseRef.current === "setup") {
      closeRecorder();
      return;
    }
    if (phaseRef.current === "starting" || stoppingRef.current) return;
    if (phaseRef.current === "recording") {
      const ok = await confirm({
        title: "结束并保存这段录音？",
        message: "录音会保存，并在后台继续完成转写与纪要。",
        confirmLabel: "结束并保存",
        cancelLabel: "继续录音",
      });
      if (ok) void stopRef.current();
    }
  }, [closeRecorder, confirm]);
  requestCloseRef.current = () => { void requestClose(); };

  // Auto start (global shortcut / tray) once on mount when the engine is ready.
  useEffect(() => {
    if (didAutoStartRef.current) return;
    didAutoStartRef.current = true;
    if (autoStart && bootstrap.transcriptionReady) {
      void beginRecordingRef.current(initialSource, initialSource === "microphone" ? false : true);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Global "start / finish recording" shortcut while overlay is already open.
  useEffect(() => {
    if (toggleSignal === lastToggleRef.current) return;
    lastToggleRef.current = toggleSignal;
    if (phaseRef.current === "recording") {
      void stopRef.current();
    } else if (phaseRef.current === "setup") {
      handlePrimaryRef.current();
    }
  }, [toggleSignal]);

  const handlePauseResume = async () => {
    try {
      if (paused) {
        await api.resumeRecording();
        setPaused(false);
      } else {
        await api.pauseRecording();
        setPaused(true);
      }
    } catch (err) {
      toast(errorMessage(err), "error");
    }
  };

  const handleDiscard = async () => {
    const ok = await confirm({
      title: "放弃这段录音？",
      message: "已经录制的内容不会被保存，也不会生成转写或纪要。",
      confirmLabel: "放弃录音",
      tone: "danger",
    });
    if (!ok) return;
    try {
      await api.discardRecording();
    } catch (err) {
      toast(errorMessage(err), "error");
    } finally {
      phaseRef.current = "setup";
      setActive(false);
      closeRecorder();
      toast("已放弃录音", "info");
    }
  };

  const selectSource = (next: SourceKind) => {
    setSource(next);
    setStartError(null);
    if (next === "system") setIncludeMic(false);
    if (next === "tencent_meeting") setIncludeMic(true);
    if (next === "microphone") setStartError(null);
  };

  const handleSourceKeyDown = (e: React.KeyboardEvent, index: number) => {
    if (!["ArrowRight", "ArrowLeft", "ArrowDown", "ArrowUp"].includes(e.key)) return;
    e.preventDefault();
    let next = index;
    if (e.key === "ArrowRight" || e.key === "ArrowDown") next = (index + 1) % SOURCE_OPTIONS.length;
    else next = (index - 1 + SOURCE_OPTIONS.length) % SOURCE_OPTIONS.length;
    selectSource(SOURCE_OPTIONS[next].value);
    cardRefs.current[next]?.focus();
  };

  const currentModel = currentLocalModel;
  const canShowInlineDownload = canDownloadInline && currentModel && !bootstrap.transcriptionReady;

  const modeDetail = useMemo(() => {
    if (source === "microphone") return "仅使用默认麦克风";
    if (source === "tencent_meeting") return includeMic ? "腾讯会议 + 我的麦克风" : "仅腾讯会议的声音";
    return includeMic ? "系统声音 + 我的麦克风" : "仅系统声音";
  }, [source, includeMic]);

  const recordingSourceLabel = info?.displayName ?? SOURCE_LABEL[source];

  return (
    <Modal
      open
      onClose={stableClose}
      labelledBy="record-modal-title"
      className="record-modal"
      dismissible
      initialFocusSelector={phase === "recording" ? "[data-record-finish]" : "[data-record-primary]"}
    >
      <div className={`record-shell phase-${phase}`}>
        <header className="record-header">
          <div className="record-header-left">
            {phase === "setup" ? (
              <button type="button" className="icon-btn" aria-label="关闭录音工作台" title="关闭（Esc）" onClick={() => requestCloseRef.current()}>
                <X size={17} />
              </button>
            ) : (
              <span className="record-header-spacer" />
            )}
            <h1 id="record-modal-title">{phase === "setup" ? "新录音" : paused ? "已暂停" : "正在录音"}</h1>
          </div>
          <span className="record-private"><Sparkles size={12} aria-hidden="true" />音频只保存在这台 Mac</span>
        </header>

        {phase === "setup" ? (
          <div className="record-setup">
            <div className="record-intro">
              <h2>从哪里开始？</h2>
              <p>选一个来源。声笺负责录音与本地转写，再交给 Agent 整理成可以直接读的纪要。</p>
            </div>

            <div className="source-grid" role="radiogroup" aria-label="录音来源">
              {SOURCE_OPTIONS.map((opt, index) => {
                const Icon = opt.icon;
                const selected = source === opt.value;
                return (
                  <button
                    key={opt.value}
                    ref={(el) => { cardRefs.current[index] = el; }}
                    type="button"
                    role="radio"
                    aria-checked={selected}
                    tabIndex={selected ? 0 : -1}
                    className={`source-card${selected ? " is-selected" : ""}`}
                    onClick={() => selectSource(opt.value)}
                    onKeyDown={(e) => handleSourceKeyDown(e, index)}
                  >
                    <span className="source-card-icon" aria-hidden="true"><Icon size={19} strokeWidth={1.9} /></span>
                    <span className="source-card-title">{opt.title}</span>
                    <span className="source-card-desc">{opt.desc}</span>
                    {opt.value === "tencent_meeting" ? (
                      <span className={`meeting-status${meeting.running ? " is-running" : ""}`}>
                        <span className={`status-dot ${meeting.running ? "is-ok" : "is-idle"}`} aria-hidden="true" />
                        {meetingChecking ? "正在检测…" : meeting.running ? "已检测到腾讯会议" : "未检测到腾讯会议"}
                      </span>
                    ) : (
                      <span className="meeting-status">
                        <span className="status-dot is-idle" aria-hidden="true" />
                        {opt.value === "microphone" ? "默认输入设备" : "回环录制 · 无需声卡"}
                      </span>
                    )}
                    <span className={`source-card-check${selected ? " is-selected" : ""}`} aria-hidden="true">
                      {selected ? <Check size={12} strokeWidth={3} /> : null}
                    </span>
                  </button>
                );
              })}
            </div>

            {source !== "microphone" ? (
              <div className="record-option-card">
                <Switch
                  checked={includeMic}
                  onChange={setIncludeMic}
                  label="同时录入我的麦克风"
                  description={source === "tencent_meeting" ? "把会议里其他人的声音和你的发言混合成一条音轨；关闭后只录会议里传来的声音。" : "把电脑播放的声音和你的麦克风混合成一条音轨。"}
                />
                <span className="record-mode-chip">{modeDetail}</span>
              </div>
            ) : (
              <div className="record-option-card is-simple">
                <span className="record-mode-chip"><Mic size={12} aria-hidden="true" />默认麦克风 · 单声道 16 kHz</span>
              </div>
            )}

            {source === "tencent_meeting" && !meeting.running && !meetingChecking ? (
              <div className="inline-callout is-warning" role="status">
                <AlertTriangle size={15} aria-hidden="true" />
                <p>没有检测到正在运行的腾讯会议。现在开始会改为录制整台电脑的系统声音{includeMic ? "并混入你的麦克风" : ""}。</p>
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={async () => {
                    try {
                      await api.openTencentMeeting();
                      toast("正在打开腾讯会议，进入会议后请点「重新检测」。", "info");
                      window.setTimeout(() => { void detectMeeting(); }, 5000);
                    } catch (err) {
                      toast(errorMessage(err), "error");
                    }
                  }}
                >
                  打开腾讯会议
                </button>
                <button type="button" className="icon-btn subtle" aria-label="重新检测腾讯会议" title="重新检测" onClick={() => void detectMeeting()}>
                  <RefreshCw size={14} className={meetingChecking ? "spin" : ""} />
                </button>
              </div>
            ) : null}
            {source === "tencent_meeting" && (meeting.running || meetingChecking) ? (
              <div className="meeting-refresh-row">
                <button type="button" className="text-btn" onClick={() => void detectMeeting()} disabled={meetingChecking}>
                  <RefreshCw size={12} className={meetingChecking ? "spin" : ""} aria-hidden="true" />
                  {meetingChecking ? "正在检测腾讯会议…" : "已检测到腾讯会议，点击重新检测"}
                </button>
              </div>
            ) : null}

            <div className="readiness-list" aria-label="录音就绪情况">
              <div className={`readiness-row${bootstrap.transcriptionReady ? " is-ready" : " is-missing"}`}>
                <span className="readiness-icon" aria-hidden="true">
                  {bootstrap.transcriptionReady ? <CheckCircle2 size={16} /> : <AlertTriangle size={16} />}
                </span>
                <div className="readiness-copy">
                  <span className="readiness-label">转写</span>
                  <strong>{bootstrap.transcriptionSummary}</strong>
                  {!bootstrap.transcriptionReady ? (
                    <span className="readiness-hint">
                      {canShowInlineDownload
                        ? `本地模型 ${currentModel?.name}（约 ${currentModel?.sizeMb} MB）尚未下载，下载后即可离线转写。`
                        : settings.transcription.engine === "cloud"
                          ? "云端转写尚未配置完整，请补全接口地址、模型与密钥。"
                          : "自定义模型路径不可用，请到设置中重新选择模型文件。"}
                    </span>
                  ) : canDownloadInline && currentModel ? (
                    <span className="readiness-hint">已就绪 · 实时预览{settings.livePreview ? "已开启" : "已关闭"}</span>
                  ) : null}
                  {canShowInlineDownload ? (
                    <div className="readiness-progress">
                      {downloading ? (
                        <>
                          <div className="progress-track">
                            <span style={{ width: `${Math.max(4, downloadPercent)}%` }} />
                          </div>
                          <span className="progress-label" aria-live="polite">{downloadPercent}%</span>
                          <button type="button" className="text-btn is-danger" onClick={() => void cancelDownload()}>取消下载</button>
                        </>
                      ) : (
                        <button
                          type="button"
                          className="text-btn"
                          onClick={() => void startModelDownload(false)}
                          disabled={Boolean(pendingStart)}
                        >
                          <Download size={13} aria-hidden="true" />
                          下载 {currentModel?.name}（{currentModel?.sizeMb} MB）
                        </button>
                      )}
                    </div>
                  ) : null}
                  {downloadError ? <span className="readiness-error" role="alert">{downloadError}</span> : null}
                </div>
              </div>
              <div className={`readiness-row${bootstrap.agentConfigured ? " is-ready" : " is-optional"}`}>
                <span className="readiness-icon" aria-hidden="true">
                  {bootstrap.agentConfigured ? <CheckCircle2 size={16} /> : <Sparkles size={16} />}
                </span>
                <div className="readiness-copy">
                  <span className="readiness-label">纪要 Agent</span>
                  {bootstrap.agentConfigured ? (
                    <>
                      <strong>{bootstrap.agentSummary}</strong>
                      <span className="readiness-hint">转写完成后自动整理纪要；可以先录音，之后再更换平台。</span>
                    </>
                  ) : (
                    <>
                      <strong>尚未连接 Agent</strong>
                      <span className="readiness-hint">仍可正常录音和转写；连接 Agent 后才会生成纪要。</span>
                    </>
                  )}
                </div>
                <button type="button" className="text-btn" onClick={() => { closeRecorder(); openSettings("agent"); }}>
                  {bootstrap.agentConfigured ? "更换" : "去连接"}
                </button>
              </div>
            </div>

            {startError ? (
              <div className="inline-callout is-error" role="alert">
                <AlertTriangle size={15} aria-hidden="true" />
                <p>{startError}</p>
              </div>
            ) : null}

            <div className="record-footer">
              <button
                type="button"
                className="btn btn-primary btn-record-primary"
                data-record-primary
                disabled={downloading}
                onClick={() => handlePrimaryRef.current()}
              >
                {bootstrap.transcriptionReady ? (
                  <><span className="record-dot" aria-hidden="true" />开始录音</>
                ) : canShowInlineDownload && currentModel && !currentModel.installed ? (
                  <><Download size={15} aria-hidden="true" />下载模型并开始</>
                ) : (
                  <><Sparkles size={15} aria-hidden="true" />去补全转写配置</>
                )}
              </button>
              <button
                type="button"
                className="btn btn-secondary"
                onClick={() => {
                  closeRecorder();
                  openSettings("transcription");
                }}
              >
                转写设置
              </button>
            </div>
            <p className="record-footnote">
              按 <Kbd accelerator={settings.shortcuts.global.toggleRecording} /> 可在任意应用里开始或结束录音
              {autoStart && !bootstrap.transcriptionReady ? " · 模型就绪后会自动开始" : ""}
            </p>
          </div>
        ) : null}

        {phase === "recording" || phase === "starting" ? (
          <div className="record-live">
            <div className="record-live-top">
              <span className="record-mode-pill">
                {info?.includesSystemAudio ? <Video size={13} aria-hidden="true" /> : <Mic size={13} aria-hidden="true" />}
                {recordingSourceLabel}
                <span className="record-mode-sep" aria-hidden="true">·</span>
                {info?.source === "microphone" ? "默认麦克风" : info?.includesMicrophone ? "含麦克风" : "仅系统声音"}
              </span>
              <span className="record-live-badge">
                <span className={`rec-dot${paused ? " is-paused" : ""}`} aria-hidden="true" />
                {paused ? "已暂停" : "正在录音"}
                <span className="record-live-sep" aria-hidden="true">·</span>
                {info?.livePreview ? "实时预览" : "结束后转写"}
              </span>
            </div>

            <div className="record-timer" aria-live="off" aria-label={`已录制 ${formatDuration(elapsedMs)}`}>
              {formatClock(elapsedMs, true)}
            </div>

            <LiveWaveform level={level} active={phase === "recording"} paused={paused || phase === "starting"} className="record-wave" />

            <div className="record-live-panel">
              <div className="record-live-head">
                <span>{info?.livePreview ? "实时转写预览" : "转写提示"}</span>
                <span>{info?.livePreview ? "几秒一段，结束后由本地模型逐句精校并标点" : "云端转写会在录音完成后开始，请保持窗口或后台运行"}</span>
              </div>
              <div className="record-live-text" ref={livePanelRef} aria-live="polite" aria-atomic="false">
                {liveParts.length > 0 ? (
                  liveParts.map((p, i) => (
                    <p key={`${p.startMs}-${i}`}>
                      <span className="live-time">{formatClock(p.startMs)}</span>
                      <span>{p.text}</span>
                    </p>
                  ))
                ) : (
                  <div className="record-listening">
                    {phase === "starting" ? (
                      <><Spinner size={14} /> 正在打开音频采集…</>
                    ) : paused ? (
                      "录音已暂停。点「继续」接着录，计时和内容会从暂停处接上。"
                    ) : info?.livePreview ? (
                      <><span className="listening-dots" aria-hidden="true"><i /><i /><i /></span> 正在聆听… 第一段预览文字会在几秒后出现</>
                    ) : (
                      "正在录音。完成后会立即开始转写。"
                    )}
                  </div>
                )}
              </div>
            </div>

            <div className="record-controls">
              <button
                type="button"
                className="btn btn-secondary record-pause-btn"
                onClick={() => void handlePauseResume()}
                disabled={phase !== "recording" || stopping}
                aria-label={paused ? "继续录音" : "暂停录音"}
              >
                {paused ? <Play size={15} aria-hidden="true" /> : <Pause size={15} aria-hidden="true" />}
                {paused ? "继续" : "暂停"}
              </button>
              <button
                type="button"
                className="btn btn-primary record-finish-btn"
                data-record-finish
                onClick={() => void doStop()}
                disabled={stopping || phase === "starting"}
              >
                {stopping ? <Spinner size={15} /> : <Square size={13} fill="currentColor" aria-hidden="true" />}
                {stopping ? "正在完成…" : "完成录音"}
              </button>
            </div>
            <button type="button" className="text-btn record-discard-btn" onClick={() => void handleDiscard()} disabled={stopping}>
              放弃这段录音
            </button>
            <p className="record-footnote">
              录制中会持续保存到本机 · 按 Esc 结束并保存 · 再按一次 <Kbd accelerator={settings.shortcuts.global.toggleRecording} /> 完成录音
            </p>
          </div>
        ) : null}
      </div>
    </Modal>
  );
}
