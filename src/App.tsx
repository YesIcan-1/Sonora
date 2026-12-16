import { AlertTriangle, CheckCircle2, Info, X } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AppContext, type ConfirmOptions, type RecordOverlayRequest, type SettingsTab, type ToastItem, type View } from "./app-context";
import Sidebar from "./components/Sidebar";
import { BrandMark, Modal, Spinner } from "./components/ui";
import DetailView from "./views/DetailView";
import HomeView from "./views/HomeView";
import RecordOverlay from "./views/RecordOverlay";
import SettingsView from "./views/SettingsView";
import { api, errorMessage, isShortcutCaptureActive, isTauri } from "./lib/bridge";
import { eventMatchesAccelerator, getShortcut, SHORTCUT_ACTIONS } from "./lib/shortcuts";
import type { Bootstrap, ExportFormat, JobProgress, RecordingSummary, SourceKind } from "./lib/types";

let toastSeq = 1;

function sortRecordings(list: RecordingSummary[]): RecordingSummary[] {
  return [...list].sort((a, b) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : 0));
}

const MENU_ACTION_MAP: Record<string, string> = {
  new_recording: "new_recording",
  import_audio: "import_audio",
  generate_minutes: "generate_minutes",
  export_html: "export_html",
  copy_summary: "copy_summary",
  search: "search",
  show_summary: "show_summary",
  show_transcript: "show_transcript",
  open_settings: "open_settings",
  open_shortcuts: "open_shortcuts",
};

const SHORTCUT_ID_TO_ACTION: Record<string, string> = {
  "app.newRecording": "new_recording",
  "app.importAudio": "import_audio",
  "app.search": "search",
  "app.generateMinutes": "generate_minutes",
  "app.copySummary": "copy_summary",
  "app.exportHtml": "export_html",
  "app.showSummary": "show_summary",
  "app.showTranscript": "show_transcript",
};

export default function App() {
  const [bootstrap, setBootstrap] = useState<Bootstrap | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [recordings, setRecordings] = useState<RecordingSummary[]>([]);
  const [progress, setProgress] = useState<Record<string, JobProgress>>({});
  const [view, setView] = useState<View>({ name: "home" });
  const [detailTab, setDetailTabState] = useState<"minutes" | "transcript">("minutes");
  const [recordOverlay, setRecordOverlay] = useState<RecordOverlayRequest | null>(null);
  const [isRecordingActive, setIsRecordingActive] = useState(false);
  const [searchSignal, setSearchSignal] = useState(0);
  const [toggleSignal, setToggleSignal] = useState(0);
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const [confirmState, setConfirmState] = useState<{ options: ConfirmOptions; resolve: (value: boolean) => void } | null>(null);
  const mainRef = useRef<HTMLElement | null>(null);

  const bootstrapRef = useRef(bootstrap);
  const viewRef = useRef(view);
  const overlayRef = useRef(recordOverlay);
  const recordingActiveRef = useRef(isRecordingActive);
  const recordingsRef = useRef(recordings);
  const activeRecordingRef = useRef(false);
  bootstrapRef.current = bootstrap;
  viewRef.current = view;
  overlayRef.current = recordOverlay;
  recordingActiveRef.current = isRecordingActive || activeRecordingRef.current;
  recordingsRef.current = recordings;

  useEffect(() => {
    document.body.classList.toggle("is-browser-demo", !isTauri);
    return () => document.body.classList.remove("is-browser-demo");
  }, []);

  const toast = useCallback((message: string, tone: ToastItem["tone"] = "info") => {
    const id = toastSeq++;
    setToasts((prev) => [...prev.slice(-2), { id, message, tone }]);
    window.setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, tone === "error" ? 5200 : 3400);
  }, []);

  const dismissToast = useCallback((id: number) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const applyBootstrap = useCallback((next: Bootstrap) => {
    setBootstrap(next);
    setRecordings(sortRecordings(next.recordings));
    setProgress((prev) => ({ ...prev, ...next.progress }));
  }, []);

  const refreshBootstrap = useCallback(async () => {
    try {
      const next = await api.bootstrap();
      applyBootstrap(next);
    } catch (err) {
      toast(errorMessage(err), "error");
    }
  }, [applyBootstrap, toast]);

  // Initial load.
  useEffect(() => {
    let alive = true;
    setLoading(true);
    api
      .bootstrap()
      .then((next) => {
        if (!alive) return;
        applyBootstrap(next);
        setLoadError(null);
      })
      .catch((err) => {
        if (!alive) return;
        setLoadError(errorMessage(err));
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [applyBootstrap]);

  const confirm = useCallback((options: ConfirmOptions) => {
    return new Promise<boolean>((resolve) => {
      setConfirmState({ options, resolve });
    });
  }, []);

  const closeConfirm = useCallback((result: boolean) => {
    setConfirmState((current) => {
      current?.resolve(result);
      return null;
    });
  }, []);

  const navigateHome = useCallback(() => setView({ name: "home" }), []);

  const openDetail = useCallback((id: string, tab: "minutes" | "transcript" = "minutes") => {
    setDetailTabState(tab);
    setRecordOverlay(null);
    setView({ name: "detail", id });
  }, []);

  const openSettings = useCallback((tab?: SettingsTab) => {
    if (recordingActiveRef.current) {
      toast("请先完成或放弃当前录音，再打开设置。", "error");
      return;
    }
    setRecordOverlay(null);
    setView({ name: "settings", tab });
  }, [toast]);

  const setDetailTab = useCallback((tab: "minutes" | "transcript") => setDetailTabState(tab), []);

  const openRecorder = useCallback((opts?: { autoStart?: boolean; preferredSource?: SourceKind }) => {
    if (recordingActiveRef.current) {
      setToggleSignal((s) => s + 1);
      return;
    }
    setRecordOverlay({
      autoStart: opts?.autoStart,
      preferredSource: opts?.preferredSource,
      nonce: Date.now(),
    });
  }, []);

  const closeRecorder = useCallback(() => {
    setRecordOverlay(null);
    setIsRecordingActive(false);
    activeRecordingRef.current = false;
  }, []);

  const handleRecordingActiveChange = useCallback((active: boolean) => {
    activeRecordingRef.current = active;
    setIsRecordingActive(active);
  }, []);

  // Scroll the main pane to top when navigating.
  useEffect(() => {
    if (mainRef.current) mainRef.current.scrollTop = 0;
  }, [view]);

  const exportMinutesToFile = useCallback(async (id: string, format: ExportFormat) => {
    const summary = recordingsRef.current.find((r) => r.id === id);
    if (!summary) return;
    const safeName = (summary.title || "声笺纪要").replace(/[\\/:*?"<>|]/g, " ").trim().slice(0, 60) || "声笺纪要";
    try {
      const result = await api.exportMinutesFile(id, format, safeName);
      if (!result) return;
      if (isTauri && format === "html") {
        try {
          await api.openPath(result.path);
        } catch {
          // Export succeeded; opening the browser is a convenience.
        }
      }
      toast(format === "html" ? (isTauri ? "已导出网页并在浏览器打开" : "已导出网页（演示下载）") : "已导出 Markdown", "success");
    } catch (err) {
      toast(errorMessage(err), "error");
    }
  }, [toast]);

  const copyMinutesMarkdown = useCallback(async (id: string) => {
    try {
      const markdown = await api.renderMinutes(id, "markdown");
      await api.copyText(markdown);
      toast("已复制纪要 Markdown", "success");
    } catch (err) {
      toast(errorMessage(err), "error");
    }
  }, [toast]);

  const regenerateFor = useCallback(async (id: string, templateId?: string | null) => {
    const current = bootstrapRef.current;
    if (!current?.agentConfigured) {
      toast("尚未连接 Agent。请先在「设置 → Agent 与纪要」中配置。", "error");
      openSettings("agent");
      return;
    }
    try {
      await api.regenerateMinutes(id, templateId ?? null);
      toast(templateId ? "正在按新风格重新生成…" : "正在重新生成纪要…", "info");
    } catch (err) {
      toast(errorMessage(err), "error");
    }
  }, [openSettings, toast]);

  const importAudioFlow = useCallback(async () => {
    if (recordingActiveRef.current) {
      toast("请先完成或放弃当前录音，再导入文件。", "error");
      return;
    }
    if (overlayRef.current) setRecordOverlay(null);
    try {
      const paths = await api.pickAudioFiles();
      if (!paths.length) return;
      const ids = await api.importAudio(paths);
      if (ids.length) {
        openDetail(ids[0], "minutes");
        toast(ids.length === 1 ? "已导入文件，正在本地转写…" : `已导入 ${ids.length} 个文件，正在依次处理…`, "info");
      }
    } catch (err) {
      toast(errorMessage(err), "error");
    }
  }, [openDetail, toast]);

  const runActionRef = useRef<(action: string) => void>(() => undefined);

  const handleAction = useCallback((action: string) => {
    const active = recordingActiveRef.current;
    const overlayOpen = Boolean(overlayRef.current);
    const detailVisible = viewRef.current.name === "detail" && !overlayOpen;
    switch (action) {
      case "toggle_recording": {
        if (overlayOpen) {
          setToggleSignal((s) => s + 1);
        } else {
          const last = bootstrapRef.current?.settings.lastSource;
          const source: SourceKind = last === "tencent_meeting" ? "tencent_meeting" : last === "system" ? "system" : "microphone";
          setRecordOverlay({ autoStart: true, preferredSource: source, nonce: Date.now() });
        }
        return;
      }
      case "new_recording": {
        if (active) return;
        setRecordOverlay((prev) => (prev ? prev : { nonce: Date.now() }));
        return;
      }
      case "import_audio": {
        if (active) {
          toast("请先完成或放弃当前录音，再导入文件。", "error");
          return;
        }
        void importAudioFlow();
        return;
      }
      case "open_settings":
      case "open_shortcuts": {
        if (active) {
          toast("请先完成或放弃当前录音，再打开设置。", "error");
          return;
        }
        setRecordOverlay(null);
        setView({ name: "settings", tab: action === "open_shortcuts" ? "shortcuts" : undefined });
        return;
      }
      case "search": {
        if (active) return;
        setRecordOverlay(null);
        setView({ name: "home" });
        setSearchSignal((s) => s + 1);
        return;
      }
      case "generate_minutes":
        if (!detailVisible) return;
        void regenerateFor((viewRef.current as { id: string }).id);
        return;
      case "copy_summary":
        if (!detailVisible) return;
        void copyMinutesMarkdown((viewRef.current as { id: string }).id);
        return;
      case "export_html":
        if (!detailVisible) return;
        void exportMinutesToFile((viewRef.current as { id: string }).id, "html");
        return;
      case "show_summary":
        if (viewRef.current.name === "detail" && !active) setDetailTabState("minutes");
        return;
      case "show_transcript":
        if (viewRef.current.name === "detail" && !active) setDetailTabState("transcript");
        return;
      default:
        return;
    }
  }, [copyMinutesMarkdown, exportMinutesToFile, importAudioFlow, regenerateFor, toast]);

  runActionRef.current = handleAction;

  // Backend events: summaries, jobs, shortcuts and menu commands.
  useEffect(() => {
    const disposers: Array<() => void> = [];
    let cancelled = false;
    const subscribeAll = async () => {
      const register = async <K extends Parameters<typeof api.subscribe>[0]>(
        event: K,
        handler: Parameters<typeof api.subscribe<K>>[1],
      ) => {
        const unlisten = await api.subscribe(event, handler);
        if (cancelled) unlisten();
        else disposers.push(unlisten);
      };
      await register("recording:updated", (summary) => {
        setRecordings((prev) => {
          const exists = prev.some((r) => r.id === summary.id);
          return sortRecordings(exists ? prev.map((r) => (r.id === summary.id ? summary : r)) : [summary, ...prev]);
        });
      });
      await register("recording:deleted", (id) => {
        setRecordings((prev) => prev.filter((r) => r.id !== id));
        setProgress((prev) => {
          const next = { ...prev };
          delete next[id];
          return next;
        });
        if (viewRef.current.name === "detail" && viewRef.current.id === id) {
          setView({ name: "home" });
        }
      });
      await register("job:progress", (job) => {
        setProgress((prev) => ({ ...prev, [job.recordingId]: job }));
        if (!job.active && job.stage === "error" && job.error) {
          toast(job.error, "error");
        }
      });
      await register("shortcut:action", (action) => {
        runActionRef.current(action);
      });
      await register("menu:action", (action) => {
        const mapped = MENU_ACTION_MAP[action] ?? action;
        runActionRef.current(mapped);
      });
      await register("mini:recording-stopped", (summary) => {
        setRecordOverlay(null);
        activeRecordingRef.current = false;
        setIsRecordingActive(false);
        openDetail(summary.id, "minutes");
        toast(
          bootstrapRef.current?.agentConfigured
            ? "录音已保存，正在本地转写并整理纪要…"
            : "录音已保存，正在本地转写…",
          "info",
        );
      });
      await register("mini:recording-failed", (message) => {
        setRecordOverlay(null);
        activeRecordingRef.current = false;
        setIsRecordingActive(false);
        toast(message, "error");
      });
    };
    void subscribeAll();
    return () => {
      cancelled = true;
      disposers.forEach((dispose) => dispose());
    };
  }, [openDetail, toast]);

  // In-app shortcuts for browser demo (Tauri handles them via native menu accelerators).
  useEffect(() => {
    if (isTauri) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (isShortcutCaptureActive()) return;
      const target = e.target as HTMLElement | null;
      if (target) {
        const tag = target.tagName;
        if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || target.isContentEditable) return;
      }
      if (e.repeat) return;
      const b = bootstrapRef.current;
      if (!b) return;
      for (const meta of SHORTCUT_ACTIONS) {
        if (meta.scope !== "app") continue;
        const accel = getShortcut(b.settings.shortcuts, meta.id);
        if (eventMatchesAccelerator(e, accel)) {
          e.preventDefault();
          e.stopPropagation();
          const action = SHORTCUT_ID_TO_ACTION[meta.id];
          if (action) runActionRef.current(action);
          return;
        }
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, []);

  const contextValue = useMemo(
    () => ({
      bootstrap,
      loading,
      loadError,
      recordings,
      progress,
      view,
      detailTab,
      recordOverlay,
      searchSignal,
      toggleSignal,
      applyBootstrap,
      refreshBootstrap,
      navigateHome,
      openDetail,
      openSettings,
      setDetailTab,
      openRecorder,
      closeRecorder,
      toast,
      confirm,
    }),
    [
      bootstrap, loading, loadError, recordings, progress, view, detailTab, recordOverlay,
      searchSignal, toggleSignal, applyBootstrap, refreshBootstrap, navigateHome, openDetail,
      openSettings, setDetailTab, openRecorder, closeRecorder, toast, confirm,
    ],
  );

  if (loading) {
    return (
      <div className="boot-screen">
        <BrandMark size={56} />
        <Spinner size={20} label="正在打开声笺" />
        <p>正在打开声笺…</p>
      </div>
    );
  }

  if (loadError && !bootstrap) {
    return (
      <div className="boot-screen boot-error" role="alert">
        <BrandMark size={56} />
        <h1>无法打开声笺</h1>
        <p>{loadError}</p>
        <button type="button" className="btn btn-primary" onClick={() => { setLoadError(null); setLoading(true); void refreshBootstrap().finally(() => setLoading(false)); }}>
          重试
        </button>
      </div>
    );
  }

  return (
    <AppContext.Provider value={contextValue}>
      <div className="app-shell">
        <div className="window-dots" aria-hidden="true"><span /><span /><span /></div>
        <Sidebar />
        <main className="main-area" ref={mainRef}>
          {view.name === "home" ? <HomeView /> : null}
          {view.name === "detail" ? <DetailView id={view.id} /> : null}
          {view.name === "settings" ? <SettingsView initialTab={view.tab ?? "agent"} /> : null}
        </main>
        {recordOverlay ? (
          <RecordOverlay
            key={recordOverlay.nonce}
            autoStart={Boolean(recordOverlay.autoStart)}
            preferredSource={recordOverlay.preferredSource}
            toggleSignal={toggleSignal}
            onActiveChange={handleRecordingActiveChange}
          />
        ) : null}
      </div>
      <div className="toast-viewport" aria-live="polite" aria-atomic="false">
        {toasts.map((t) => (
          <div key={t.id} className={`toast toast-${t.tone}`} role={t.tone === "error" ? "alert" : "status"}>
            {t.tone === "error" ? <AlertTriangle size={15} aria-hidden="true" /> : t.tone === "success" ? <CheckCircle2 size={15} aria-hidden="true" /> : <Info size={15} aria-hidden="true" />}
            <span>{t.message}</span>
            <button type="button" className="toast-close" aria-label="关闭提示" onClick={() => dismissToast(t.id)}>
              <X size={13} />
            </button>
          </div>
        ))}
      </div>
      <Modal
        open={Boolean(confirmState)}
        onClose={() => closeConfirm(false)}
        labelledBy="confirm-title"
        className="confirm-modal"
        initialFocusSelector={confirmState?.options.tone === "danger" ? "[data-confirm-cancel]" : "[data-confirm-ok]"}
      >
        {confirmState ? (
          <>
            <div className={`confirm-icon${confirmState.options.tone === "danger" ? " is-danger" : ""}`} aria-hidden="true">
              <AlertTriangle size={20} />
            </div>
            <h2 id="confirm-title">{confirmState.options.title}</h2>
            <p>{confirmState.options.message}</p>
            <div className="confirm-actions">
              <button type="button" className="btn btn-secondary" data-confirm-cancel onClick={() => closeConfirm(false)}>
                {confirmState.options.cancelLabel ?? "取消"}
              </button>
              <button
                type="button"
                className={`btn ${confirmState.options.tone === "danger" ? "btn-danger" : "btn-primary"}`}
                data-confirm-ok
                onClick={() => closeConfirm(true)}
              >
                {confirmState.options.confirmLabel ?? "确定"}
              </button>
            </div>
          </>
        ) : null}
      </Modal>
    </AppContext.Provider>
  );
}
