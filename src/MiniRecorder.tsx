import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { LoaderCircle, Maximize2, Pause, Play, Square } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { formatClock } from "./lib/format";

type SourceKind = "microphone" | "tencent_meeting" | "system" | "import";

interface MiniInfo {
  recordingId: string;
  sessionId: string;
  source: SourceKind;
  displayName: string;
  includesSystemAudio: boolean;
  includesMicrophone: boolean;
  livePreview: boolean;
}

interface MiniSnapshot {
  active: boolean;
  info: MiniInfo | null;
  paused: boolean;
  preview?: { text: string } | null;
}

interface Tick {
  elapsedMs: number;
  level: number;
  paused: boolean;
}

const isTauri = typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

const SOURCE_FALLBACK: Record<SourceKind, string> = {
  microphone: "外部音频",
  tencent_meeting: "腾讯会议",
  system: "内部音频",
  import: "导入文件",
};

// Browser preview (and Playwright QA) renders the pill with a believable active session.
const DEMO_INFO: MiniInfo = {
  recordingId: "demo",
  sessionId: "demo",
  source: "tencent_meeting",
  displayName: "腾讯会议",
  includesSystemAudio: true,
  includesMicrophone: true,
  livePreview: true,
};

const BARS = [0.52, 0.86, 1, 0.72, 0.92, 0.48];

export default function MiniRecorder() {
  const [info, setInfo] = useState<MiniInfo | null>(isTauri ? null : DEMO_INFO);
  const [elapsedMs, setElapsedMs] = useState(isTauri ? 0 : 42_000);
  const [level, setLevel] = useState(isTauri ? 0 : 0.42);
  const [paused, setPaused] = useState(false);
  const [saved, setSaved] = useState(false);
  const [preview, setPreview] = useState(isTauri ? "" : "今天先确认项目进度和下一步安排。");
  const [busy, setBusy] = useState<"pause" | "stop" | "restore" | null>(null);

  const pausedRef = useRef(paused);
  const savedRef = useRef(saved);
  const demoPhaseRef = useRef(0);
  pausedRef.current = paused;
  savedRef.current = saved;

  // Real backend: initial session snapshot + live ticks from the capture loop.
  useEffect(() => {
    if (!isTauri) return;
    let disposed = false;
    const unlisten: (() => void)[] = [];
    let gotPreview = false;
    let gotTick = false;
    void (async () => {
      try {
        const snapshot = await invoke<MiniSnapshot>("mini_snapshot");
        if (!disposed && snapshot.info) {
          setInfo(snapshot.info);
          if (!gotTick) setPaused(snapshot.paused);
          if (!gotPreview) setPreview(snapshot.preview?.text ?? "");
        }
      } catch {
        // The window is destroyed by the backend once recording ends.
      }
      try {
        const stopListening = await listen<Tick>("recording:tick", (event) => {
          if (disposed) return;
          gotTick = true;
          setElapsedMs(event.payload.elapsedMs);
          setLevel(event.payload.level);
          setPaused(event.payload.paused);
        });
        if (disposed) stopListening();
        else unlisten.push(stopListening);
        const stopPreview = await listen<{ text: string }>("recording:live", ({ payload }) => {
          if (disposed || !payload.text.trim()) return;
          gotPreview = true;
          setPreview(payload.text);
        });
        if (disposed) stopPreview();
        else unlisten.push(stopPreview);
      } catch {
        // Ignore: the monitor will tear the window down when the session ends.
      }
    })();
    return () => {
      disposed = true;
      unlisten.forEach((stop) => stop());
    };
  }, []);

  // Browser preview: gently animate timer and level so the pill can be visually reviewed.
  useEffect(() => {
    if (isTauri) return;
    const id = window.setInterval(() => {
      if (pausedRef.current || savedRef.current) return;
      demoPhaseRef.current += 0.16;
      setElapsedMs((value) => value + 100);
      setLevel(
        0.24 +
          0.38 * Math.abs(Math.sin(demoPhaseRef.current)) +
          0.2 * Math.abs(Math.sin(demoPhaseRef.current * 2.6 + 1.1)),
      );
    }, 100);
    return () => window.clearInterval(id);
  }, []);

  const togglePause = useCallback(async () => {
    if (busy || saved) return;
    const next = !paused;
    if (!isTauri) {
      setPaused(next);
      if (next) setLevel(0);
      return;
    }
    setBusy("pause");
    try {
      await invoke(next ? "pause_recording" : "resume_recording");
      setPaused(next);
      if (next) setLevel(0);
    } catch {
      // Ticks from the capture loop remain authoritative if the command fails.
    } finally {
      setBusy(null);
    }
  }, [busy, paused, saved]);

  const finish = useCallback(async () => {
    if (busy || saved) return;
    if (!isTauri) {
      setBusy("stop");
      window.setTimeout(() => {
        setBusy(null);
        setPaused(true);
        setSaved(true);
        setLevel(0);
      }, 420);
      return;
    }
    setBusy("stop");
    try {
      await invoke("stop_recording_from_mini");
      // Backend monitor destroys this window once the recording session ends.
    } catch {
      setBusy(null);
    }
  }, [busy, saved]);

  const restoreMain = useCallback(async () => {
    if (busy === "restore") return;
    if (!isTauri) return;
    setBusy("restore");
    try {
      await invoke("focus_main_window");
    } catch {
      setBusy(null);
    }
  }, [busy]);

  const sourceLabel = info?.displayName?.trim() || (info ? SOURCE_FALLBACK[info.source] : "");
  const statusWord = saved ? "已保存" : paused ? "已暂停" : "正在录音";
  const subline = sourceLabel ? `${statusWord} · ${sourceLabel}` : statusWord;
  const live = !paused && !saved;

  return (
    <div className={`mini-shell${paused ? " is-paused" : ""}${saved ? " is-saved" : ""}`}>
      <div className="mini-pill" role="region" aria-label="声笺录音状态">
        <div className="mini-status" data-tauri-drag-region>
          <span className="mini-rec-dot" aria-hidden="true" />
          <div className="mini-copy" data-tauri-drag-region>
            <span className="mini-timer" aria-label={`已录制 ${formatClock(elapsedMs)}`}>
              {formatClock(elapsedMs)}
            </span>
            <span className="mini-sub" title={subline}>{subline}</span>
          </div>
        </div>

        <span className={`mini-bars${live ? "" : " is-idle"}`} aria-hidden="true">
          {BARS.map((weight, index) => {
            const scale = live
              ? Math.min(1, 0.14 + Math.max(0, Math.min(1, level)) * weight * 1.05)
              : 0.14;
            return (
              <i
                key={index}
                style={{
                  transform: `scaleY(${scale.toFixed(3)})`,
                  transitionDelay: live ? `${index * 12}ms` : "0ms",
                }}
              />
            );
          })}
        </span>

        <span className="mini-divider" aria-hidden="true" />

        <div className="mini-actions">
          <button
            type="button"
            className="mini-icon-btn"
            onClick={() => void togglePause()}
            disabled={busy !== null || saved}
            aria-label={paused ? "继续录音" : "暂停录音"}
            title={paused ? "继续录音" : "暂停录音"}
          >
            {paused ? <Play size={13} fill="currentColor" aria-hidden="true" /> : <Pause size={14} fill="currentColor" aria-hidden="true" />}
          </button>
          <button
            type="button"
            className="mini-stop-btn"
            onClick={() => void finish()}
            disabled={busy !== null || saved}
            aria-label="完成录音"
            title="完成录音并生成纪要"
          >
            {busy === "stop" ? (
              <LoaderCircle size={12} className="mini-spin" aria-hidden="true" />
            ) : (
              <Square size={9} fill="currentColor" aria-hidden="true" />
            )}
            <span>完成</span>
          </button>
          <button
            type="button"
            className="mini-icon-btn"
            onClick={() => void restoreMain()}
            disabled={busy === "restore"}
            aria-label="显示声笺"
            title="显示声笺窗口"
          >
            <Maximize2 size={13} strokeWidth={2.2} aria-hidden="true" />
          </button>
        </div>
      </div>
      {info?.livePreview && !saved ? (
        <p className="mini-preview" aria-live="polite" title={preview || undefined}>
          {preview || (paused ? "录音已暂停" : "正在等待语音…")}
        </p>
      ) : null}
    </div>
  );
}
