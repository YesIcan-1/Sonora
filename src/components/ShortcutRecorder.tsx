import { Keyboard, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { api, errorMessage } from "../lib/bridge";
import { acceleratorFromEvent, displayShortcut, validateAccelerator } from "../lib/shortcuts";

const MODIFIER_KEYS = new Set(["Meta", "Control", "Alt", "Shift", "CapsLock", "Fn", "OS"]);

export function ShortcutRecorder({
  value,
  label,
  onChange,
  onError,
  disabled = false,
}: {
  value: string;
  label: string;
  onChange: (next: string) => Promise<void> | void;
  onError: (message: string) => void;
  disabled?: boolean;
}) {
  const [recording, setRecording] = useState(false);
  const [hint, setHint] = useState<string | null>(null);
  const recordingRef = useRef(false);
  const onChangeRef = useRef(onChange);
  const onErrorRef = useRef(onError);
  onChangeRef.current = onChange;
  onErrorRef.current = onError;

  const stopCapture = useCallback((restoreBackend: boolean) => {
    recordingRef.current = false;
    setRecording(false);
    setHint(null);
    if (restoreBackend) {
      void api.setShortcutCapture(false).catch(() => {
        // Nothing actionable here; next save will restore shortcuts.
      });
    }
  }, []);

  const startCapture = async () => {
    if (disabled || recordingRef.current) return;
    try {
      await api.setShortcutCapture(true);
    } catch (err) {
      onError(errorMessage(err));
      return;
    }
    recordingRef.current = true;
    setRecording(true);
    setHint(null);
  };

  useEffect(() => {
    if (!recording) return;
    const handler = (e: KeyboardEvent) => {
      if (!recordingRef.current) return;
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        stopCapture(true);
        return;
      }
      if (MODIFIER_KEYS.has(e.key)) {
        e.preventDefault();
        e.stopPropagation();
        return;
      }
      e.preventDefault();
      e.stopPropagation();
      const accel = acceleratorFromEvent(e);
      if (!accel) {
        setHint("这个按键无法用作快捷键，请换一个组合。");
        return;
      }
      const result = validateAccelerator(accel);
      if (!result.ok || !result.normalized) {
        setHint(result.error ?? "快捷键无效。");
        return;
      }
      const next = result.normalized;
      stopCapture(true);
      void Promise.resolve(onChangeRef.current(next)).catch((err) => onErrorRef.current(errorMessage(err)));
    };
    window.addEventListener("keydown", handler, true);
    return () => window.removeEventListener("keydown", handler, true);
  }, [recording, stopCapture]);

  // Restore backend state if the component unmounts mid-capture.
  useEffect(() => {
    return () => {
      if (recordingRef.current) {
        recordingRef.current = false;
        void api.setShortcutCapture(false).catch(() => undefined);
      }
    };
  }, []);

  return (
    <div className="shortcut-field">
      <div className="shortcut-control">
        <button
          type="button"
          className={`shortcut-recorder${recording ? " is-recording" : ""}`}
          aria-label={`${label} 快捷键：${recording ? "正在录制" : displayShortcut(value).join(" ")}。点击修改`}
          aria-pressed={recording}
          disabled={disabled}
          onClick={() => (recording ? stopCapture(true) : void startCapture())}
          title={recording ? "按下新的组合键，Esc 取消" : "点击后按下新的快捷键组合"}
        >
          {recording ? (
            <>
              <span className="recording-pulse" aria-hidden="true" />
              <span className="shortcut-placeholder">请按下快捷键…</span>
            </>
          ) : (
            <span className="kbd-group">
              {displayShortcut(value).map((k, i) => (
                <kbd key={`${k}-${i}`}>{k}</kbd>
              ))}
            </span>
          )}
        </button>
        {recording ? (
          <button
            type="button"
            className="icon-btn subtle"
            aria-label="取消录制快捷键"
            title="取消（Esc）"
            onClick={() => stopCapture(true)}
          >
            <X size={14} />
          </button>
        ) : (
          <Keyboard size={14} className="shortcut-keyboard-icon" aria-hidden="true" />
        )}
      </div>
      {recording || hint ? (
        <p className={`shortcut-hint${hint ? " is-error" : ""}`} role={hint ? "alert" : undefined}>
          {hint ?? "按下带 ⌘ / ⌥ / ⌃ 的组合键，Esc 取消。"}
        </p>
      ) : null}
    </div>
  );
}
