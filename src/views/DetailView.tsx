import {
  AlertTriangle,
  ArrowUpRight,
  ChevronDown,
  ChevronLeft,
  Copy,
  FileDown,
  FileText,
  FolderOpen,
  Info,
  MoreHorizontal,
  Pencil,
  RefreshCw,
  Sparkles,
  Trash2,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useApp } from "../app-context";
import { api, errorMessage, isTauri } from "../lib/bridge";
import { dateTimeLabel, formatDuration, formatDurationLong } from "../lib/format";
import type { ExportFormat, JobProgress, RecordingDetail, TranscriptSegment } from "../lib/types";
import { useAudioPlayer } from "../hooks/useAudioPlayer";
import { Menu, Modal, SegmentedControl, SourceBadge, Spinner, StatusBadge } from "../components/ui";
import DetailPlayer from "./detail/DetailPlayer";
import MinutesArticle from "./detail/MinutesArticle";
import MinutesReport from "./detail/MinutesReport";
import TranscriptPanel from "./detail/TranscriptPanel";

function isBusyStatus(status: string | undefined, job?: JobProgress): boolean {
  return status === "transcribing" || status === "generating" || Boolean(job?.active);
}

function stageLabel(job?: JobProgress, status?: string): { title: string; message: string; step: 0 | 1 } {
  const stage = job?.stage ?? "";
  if (status === "transcribing" || stage === "preparing" || stage === "transcribing" || stage === "queued") {
    let title = "正在转写录音";
    if (stage === "preparing") title = "正在准备音频";
    else if (stage === "queued") title = "排队等待处理";
    let message = job?.message ?? "本地模型正在把声音转成带时间戳的文字。";
    if (!job) message = "正在准备本地转写…";
    return { title, message, step: 0 };
  }
  const title = stage === "queued" ? "排队等待整理" : "Agent 正在整理纪要";
  return {
    title,
    message: job?.message ?? "正在梳理要点、决定与下一步。",
    step: 1,
  };
}

function PipelineBanner({ job, status, hasTranscript, hasMinutes }: { job?: JobProgress; status?: string; hasTranscript: boolean; hasMinutes: boolean }) {
  const { title, message, step } = stageLabel(job, status);
  const progress = Math.max(0, Math.min(1, job?.progress ?? 0));
  const indeterminate = progress <= 0.01;
  const workingOnMinutes = step === 1 || hasTranscript;
  return (
    <section className="pipeline-card" aria-live="polite" aria-label={title}>
      <div className="pipeline-head">
        <Spinner size={18} />
        <div className="pipeline-copy">
          <strong>{hasMinutes && step === 1 ? "正在重新生成纪要" : title}</strong>
          <span>{message}</span>
        </div>
        <span className="pipeline-percent">{indeterminate ? "准备中" : `${Math.round(progress * 100)}%`}</span>
      </div>
      <div className="progress-track is-large">
        <span style={{ width: `${Math.max(4, progress * 100)}%` }} className={indeterminate ? "is-indeterminate" : ""} />
      </div>
      <div className="pipeline-steps">
        <span className={`pipeline-step${hasTranscript || step > 0 ? " is-done" : " is-active"}`}>
          <i aria-hidden="true">{hasTranscript ? "✓" : "1"}</i>本地转写
        </span>
        <span className="pipeline-arrow" aria-hidden="true">→</span>
        <span className={`pipeline-step${step === 1 ? " is-active" : ""}`}>
          <i aria-hidden="true">2</i>{workingOnMinutes ? "Agent 整理纪要" : "Agent 整理纪要"}
        </span>
      </div>
    </section>
  );
}

function ReportSkeleton() {
  return (
    <div className="report-skeleton" aria-hidden="true">
      <div className="skeleton-card">
        <span className="sk sk-eyebrow" />
        <span className="sk sk-title" />
        <span className="sk sk-line" style={{ width: "94%" }} />
        <span className="sk sk-line" style={{ width: "86%" }} />
        <span className="sk sk-line" style={{ width: "62%" }} />
        <div className="sk-stats"><span /><span /><span /></div>
      </div>
      <div className="skeleton-card">
        <span className="sk sk-section" />
        {[0, 1, 2].map((i) => (
          <div key={i} className="sk-row"><span className="sk sk-dot" /><span className="sk sk-line" style={{ width: `${78 - i * 9}%` }} /></div>
        ))}
      </div>
    </div>
  );
}

export default function DetailView({ id }: { id: string }) {
  const {
    bootstrap,
    recordings,
    progress,
    detailTab,
    setDetailTab,
    navigateHome,
    openSettings,
    toast,
    confirm,
  } = useApp();
  const summaryFromList = recordings.find((r) => r.id === id);
  const job = progress[id];
  const [detail, setDetail] = useState<RecordingDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [togglingIds, setTogglingIds] = useState<Set<string>>(new Set());
  const [renameOpen, setRenameOpen] = useState(false);
  const [renameValue, setRenameValue] = useState("");
  const [renameError, setRenameError] = useState<string | null>(null);
  const [renaming, setRenaming] = useState(false);
  const [audioChanging, setAudioChanging] = useState(false);
  const requestSeq = useRef(0);

  const loadDetail = useCallback(async (showSpinner: boolean) => {
    const seq = ++requestSeq.current;
    if (showSpinner) setLoading(true);
    try {
      const next = await api.getRecording(id);
      if (seq !== requestSeq.current) return;
      setDetail(next);
      setLoadError(null);
    } catch (err) {
      if (seq !== requestSeq.current) return;
      if (showSpinner) setLoadError(errorMessage(err));
    } finally {
      if (seq === requestSeq.current) setLoading(false);
    }
  }, [id]);

  useEffect(() => {
    setDetail(null);
    setLoadError(null);
    setTogglingIds(new Set());
    void loadDetail(true);
  }, [id, loadDetail]);

  // Refresh silently whenever the record transitions or finishes processing.
  const detailLoaded = detail !== null;
  useEffect(() => {
    if (!detailLoaded) return;
    void loadDetail(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [summaryFromList?.status, summaryFromList?.updatedAt, job?.stage, job?.active]);

  const currentSummary = detail?.summary ?? summaryFromList;
  const durationMs = currentSummary?.durationMs ?? 0;
  const audioSrc = detail?.summary.hasAudio ? api.audioSrc(detail.audioPath) : "";
  const player = useAudioPlayer(audioSrc, durationMs, (message) => toast(message, "error"));

  const busy = isBusyStatus(currentSummary?.status, job);
  const templates = bootstrap?.templates ?? [];
  const settings = bootstrap?.settings;
  const agentConfigured = Boolean(bootstrap?.agentConfigured);

  const jumpTo = useCallback((ms: number) => {
    player.seek(ms);
    if (!player.playing) player.toggle();
  }, [player]);

  if (!currentSummary && !detail) {
    if (loading) {
      return (
        <div className="view detail-view">
          <div className="detail-loading"><Spinner size={20} label="正在载入纪要" /><span>正在载入…</span></div>
        </div>
      );
    }
    return (
      <div className="view detail-view">
        <div className="detail-missing panel-card">
          <h2>找不到这段录音</h2>
          <p>{loadError ?? "它可能已经被删除，或者链接已经失效。"}</p>
          <button type="button" className="btn btn-primary" onClick={navigateHome}>返回全部纪要</button>
        </div>
      </div>
    );
  }
  if (!currentSummary) return null;

  const minutes = detail?.minutes ?? null;
  const transcript = detail?.transcript ?? null;
  const templateName = templates.find((t) => t.id === (minutes?.templateId ?? detail?.recommendedTemplate ?? "meeting"))?.name ?? "会议纪要";
  const displayTitle = currentSummary.title;
  const status = currentSummary.status;

  const copyMarkdown = async () => {
    try {
      const md = await api.renderMinutes(id, "markdown");
      await api.copyText(md);
      toast("已复制纪要 Markdown", "success");
    } catch (err) {
      toast(errorMessage(err), "error");
    }
  };

  const exportFile = async (format: ExportFormat) => {
    const safeName = (displayTitle || "声笺纪要").replace(/[\\/:*?"<>|]/g, " ").trim().slice(0, 60) || "声笺纪要";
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
      toast({ html: "已导出网页", markdown: "已导出 Markdown", docx: "已导出Word" }[format], "success");
    } catch (err) {
      toast(errorMessage(err), "error");
    }
  };

  const regenerate = async (templateId?: string | null) => {
    if (busy) return;
    if (!agentConfigured) {
      toast("尚未连接 Agent。请先在「设置 → Agent 与纪要」中配置。", "error");
      openSettings("agent");
      return;
    }
    try {
      await api.regenerateMinutes(id, templateId ?? null);
      if (!minutes) setDetailTab("minutes");
      toast(templateId ? "正在按新风格重新生成…" : "正在重新生成纪要…", "info");
    } catch (err) {
      toast(errorMessage(err), "error");
    }
  };

  const retry = async () => {
    try {
      await api.retryRecording(id);
      toast(status === "failed" ? "正在重试处理…" : "正在继续…", "info");
    } catch (err) {
      toast(errorMessage(err), "error");
    }
  };

  const startTranscribe = async () => {
    try {
      await api.transcribeRecording(id);
      toast("正在重新转写…", "info");
    } catch (err) {
      toast(errorMessage(err), "error");
    }
  };

  const toggleAction = async (actionId: string, done: boolean) => {
    setTogglingIds((prev) => new Set(prev).add(actionId));
    try {
      const nextMinutes = await api.setActionDone(id, actionId, done);
      setDetail((prev) => (prev ? { ...prev, minutes: nextMinutes } : prev));
    } catch (err) {
      toast(errorMessage(err), "error");
    } finally {
      setTogglingIds((prev) => {
        const next = new Set(prev);
        next.delete(actionId);
        return next;
      });
    }
  };

  const saveTranscript = async (segments: TranscriptSegment[]): Promise<boolean> => {
    try {
      const next = await api.saveTranscript(id, segments);
      setDetail(next);
      toast("转写已保存", "success");
      return true;
    } catch (err) {
      toast(errorMessage(err), "error");
      return false;
    }
  };

  const deleteAudio = async () => {
    if (busy || audioChanging) return;
    const ok = await confirm({
      title: "删除语音文件？",
      message: "删除后无法播放或重新转写这段录音。已有转写和纪要仍可查看、编辑与导出。",
      confirmLabel: "删除语音文件",
      tone: "danger",
    });
    if (!ok) return;
    setAudioChanging(true);
    try {
      setDetail(await api.deleteRecordingAudio(id));
      toast("已删除语音文件", "success");
    } catch (err) {
      toast(errorMessage(err), "error");
    } finally {
      setAudioChanging(false);
    }
  };

  const openRename = () => {
    setRenameValue(displayTitle);
    setRenameError(null);
    setRenaming(false);
    setRenameOpen(true);
  };

  const submitRename = async () => {
    const next = renameValue.trim();
    if (!next) {
      setRenameError("标题不能为空。");
      return;
    }
    if (next.length > 80) {
      setRenameError("标题不能超过 80 个字符。");
      return;
    }
    setRenaming(true);
    try {
      const updated = await api.renameRecording(id, next);
      setDetail((prev) => (prev ? { ...prev, summary: updated } : prev));
      setRenameOpen(false);
      toast("标题已更新", "success");
    } catch (err) {
      setRenameError(errorMessage(err));
    } finally {
      setRenaming(false);
    }
  };

  const errorText = currentSummary.error ?? "";
  const settingsTabForError = /Agent|API|密钥|模型名称|模型列表|接口|平台/i.test(errorText)
    ? "agent"
    : /转写|Whisper|模型|音频|云端/i.test(errorText)
      ? "transcription"
      : "general";
  const showPlayer = Boolean(detail && detail.summary.hasAudio && (detail.transcript || detail.minutes || busy || status === "transcribed" || status === "failed"));
  const steps = stageLabel(job, status);

  const templateMenuItems = templates.map((t) => ({
    id: t.id,
    label: t.name,
    checked: t.id === (minutes?.templateId ?? detail?.recommendedTemplate ?? "meeting"),
    onSelect: () => void regenerate(t.id),
  }));

  const exportMenuItems = [
    { id: "docx", label: "导出Word", icon: FileText, disabled: !minutes, onSelect: () => void exportFile("docx") },
    { id: "html", label: "导出网页 HTML…", icon: FileDown, disabled: !minutes, onSelect: () => void exportFile("html") },
    { id: "md", label: "导出 Markdown…", icon: FileText, disabled: !minutes, onSelect: () => void exportFile("markdown") },
  ];

  const moreMenuItems = [
    { id: "rename", label: "重命名", icon: Pencil, onSelect: openRename },
    { id: "retranscribe", label: "重新转写", icon: RefreshCw, disabled: busy || audioChanging || !currentSummary.hasAudio, separatorBefore: true, onSelect: () => void startTranscribe() },
    { id: "regenerate", label: "重新生成纪要", icon: Sparkles, disabled: busy || !transcript, onSelect: () => void regenerate(null) },
    ...(isTauri && detail?.audioPath
      ? [{ id: "reveal", label: "在访达中显示音频", icon: FolderOpen, separatorBefore: true, onSelect: () => void api.revealPath(detail.audioPath).catch((err) => toast(errorMessage(err), "error")) }]
      : []),
    { id: "delete-audio", label: "删除语音文件", icon: Trash2, danger: true, separatorBefore: true, disabled: busy || audioChanging || !currentSummary.hasAudio, onSelect: () => void deleteAudio() },
  ];

  return (
    <div className="view detail-view">
      <header className="detail-header" data-tauri-drag-region>
        <div className="detail-nav" data-tauri-drag-region>
          <button type="button" className="back-btn" onClick={navigateHome}>
            <ChevronLeft size={16} aria-hidden="true" />
            全部纪要
          </button>
          <div className="detail-actions">
            <Menu
              label="选择纪要风格"
              align="right"
              items={templateMenuItems}
              trigger={(props) => (
                <button {...props} type="button" className="btn btn-secondary btn-sm detail-template-btn" disabled={busy} title="切换纪要风格并重新生成">
                  <Sparkles size={13} aria-hidden="true" />
                  <span>{templateName}</span>
                  <ChevronDown size={13} aria-hidden="true" />
                </button>
              )}
            />
            {detailTab !== "minutes-detail" ? (
              <button type="button" className="btn btn-secondary btn-sm" onClick={() => void copyMarkdown()} disabled={!minutes} title="复制纪要 Markdown">
                <Copy size={13} aria-hidden="true" />
                <span>复制</span>
              </button>
            ) : null}
            <Menu
              label="导出纪要"
              align="right"
              items={exportMenuItems}
              trigger={(props) => (
                <button {...props} type="button" className="btn btn-secondary btn-sm" disabled={!minutes} title="导出纪要">
                  <FileDown size={13} aria-hidden="true" />
                  <span>导出</span>
                  <ChevronDown size={13} aria-hidden="true" />
                </button>
              )}
            />
            <Menu
              label="更多操作"
              align="right"
              items={moreMenuItems}
              trigger={(props) => (
                <button {...props} type="button" className="icon-btn detail-more" aria-label="更多操作" title="更多操作">
                  <MoreHorizontal size={17} />
                </button>
              )}
            />
          </div>
        </div>

        <div className="detail-heading" data-tauri-drag-region>
          <h1 data-tauri-drag-region>{displayTitle}</h1>
          <div className="detail-meta">
            <SourceBadge source={currentSummary.source} />
            <span>{dateTimeLabel(currentSummary.createdAt)}</span>
            {currentSummary.durationMs > 0 ? <><span className="meta-dot" aria-hidden="true" /><span>{formatDurationLong(currentSummary.durationMs)}</span></> : null}
            {currentSummary.agentLabel ? <><span className="meta-dot" aria-hidden="true" /><span className="detail-agent"><Sparkles size={11} aria-hidden="true" />{currentSummary.agentLabel}</span></> : null}
            <StatusBadge status={currentSummary.status} label={busy ? (status === "generating" ? "整理中" : "转写中") : undefined} busy={busy} />
          </div>
        </div>
      </header>

      <div className="detail-body">
        {showPlayer && detail ? (
          <DetailPlayer
            peaks={detail.waveform}
            seed={detail.summary.id}
            currentMs={Math.min(player.currentMs, Math.max(1, durationMs))}
            durationMs={durationMs}
            playing={player.playing}
            rate={player.rate}
            onToggle={player.toggle}
            onSeek={player.seek}
            onSkip={player.skip}
            onCycleRate={player.cycleRate}
          />
        ) : null}

        <div className="detail-tabs-row">
          <SegmentedControl
            ariaLabel="纪要内容视图"
            value={detailTab}
            onChange={(tab) => setDetailTab(tab)}
            options={[
              { value: "minutes", label: "纪要预览", icon: Sparkles },
              { value: "minutes-detail", label: "纪要详细", icon: FileText },
              { value: "transcript", label: "转写", icon: FileText, count: transcript?.segments.length },
            ]}
          />
          <span className="detail-tabs-meta">
            {busy ? `${steps.title}…` : minutes ? `${minutes.generatedBy} 整理` : transcript ? "转写已完成" : "等待处理"}
          </span>
        </div>

        {busy ? (
          <PipelineBanner job={job} status={status} hasTranscript={Boolean(transcript)} hasMinutes={Boolean(minutes)} />
        ) : null}

        {!busy && currentSummary.error ? (
          <section className="state-card is-error" role="alert">
            <span className="state-icon" aria-hidden="true"><AlertTriangle size={22} /></span>
            <h2>这次处理没有完成</h2>
            <p>{currentSummary.error}</p>
            <div className="state-actions">
              <button type="button" className="btn btn-primary btn-sm" onClick={() => void retry()}>
                <RefreshCw size={13} aria-hidden="true" />重试
              </button>
              <button type="button" className="btn btn-secondary btn-sm" onClick={() => openSettings(settingsTabForError)}>
                去检查设置
              </button>
            </div>
          </section>
        ) : null}

        {!busy && currentSummary.notice && !currentSummary.error ? (
          <div className="inline-callout is-info detail-notice" role="status">
            <Info size={15} aria-hidden="true" />
            <p>{currentSummary.notice}</p>
            {status === "transcribed" && !minutes ? (
              agentConfigured ? (
                <button type="button" className="btn btn-secondary btn-sm" onClick={() => void regenerate(null)} disabled={!transcript}>生成纪要</button>
              ) : (
                <button type="button" className="btn btn-secondary btn-sm" onClick={() => openSettings("agent")}>连接 Agent</button>
              )
            ) : minutes && agentConfigured ? (
              <button type="button" className="btn btn-secondary btn-sm" onClick={() => void regenerate(null)}>重新生成</button>
            ) : null}
          </div>
        ) : null}

        {detailTab !== "transcript" ? (
          minutes && detailTab === "minutes-detail" ? (
            <MinutesArticle doc={minutes} title={displayTitle} />
          ) : minutes ? (
            <MinutesReport
              doc={minutes}
              summary={currentSummary}
              templates={templates}
              togglingIds={togglingIds}
              onToggleAction={(actionId, done) => void toggleAction(actionId, done)}
              onSeek={currentSummary.hasAudio ? jumpTo : undefined}
              onRegenerate={() => void regenerate(null)}
              onExportHtml={() => void exportFile("html")}
              regenerating={busy}
              agentConfigured={agentConfigured}
              onOpenAgentSettings={() => openSettings("agent")}
            />
          ) : busy ? (
            <ReportSkeleton />
          ) : status === "failed" ? (
            <section className="panel-card transcript-missing">
              <span className="panel-icon" aria-hidden="true"><AlertTriangle size={20} /></span>
              <h3>还没有可显示的纪要</h3>
              <p>修好上面的问题后点击「重试」，声笺会从已有的音频继续，不需要重新录制。</p>
            </section>
          ) : status === "transcribed" ? (
            <section className="state-card">
              <span className="state-icon" aria-hidden="true"><Sparkles size={22} /></span>
              <h2>转写已经完成，还差一份纪要</h2>
              <p>
                {!agentConfigured
                  ? "连接你的 Agent 后，声笺会把转写整理成摘要、要点、决定和行动项。"
                  : settings && !settings.autoSummarize
                    ? "「自动生成纪要」当前是关闭的。你可以现在手动生成，或在设置中重新开启。"
                    : "让 Agent 把转写整理成摘要、要点、决定和行动项。"}
              </p>
              <div className="state-actions">
                {agentConfigured ? (
                  <button type="button" className="btn btn-primary btn-sm" onClick={() => void regenerate(null)}>
                    <Sparkles size={13} aria-hidden="true" />生成纪要
                  </button>
                ) : (
                  <button type="button" className="btn btn-primary btn-sm" onClick={() => openSettings("agent")}>连接 Agent</button>
                )}
                <button type="button" className="btn btn-secondary btn-sm" onClick={() => setDetailTab("transcript")}>查看转写</button>
              </div>
            </section>
          ) : (
            <section className="panel-card transcript-missing">
              <span className="panel-icon" aria-hidden="true"><FileText size={20} /></span>
              <h3>暂无内容</h3>
              <p>这段录音还没有可显示的纪要或转写。</p>
            </section>
          )
        ) : (
          <TranscriptPanel
            transcript={transcript}
            summary={currentSummary}
            job={job}
            busy={busy}
            currentMs={player.currentMs}
            playing={player.playing}
            onSeek={currentSummary.hasAudio ? jumpTo : undefined}
            onSave={saveTranscript}
            onStartTranscribe={() => void startTranscribe()}
          />
        )}
      </div>

      <Modal
        open={renameOpen}
        onClose={() => { if (!renaming) setRenameOpen(false); }}
        labelledBy="detail-rename-title"
        className="form-modal"
      >
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void submitRename();
          }}
        >
          <h2 id="detail-rename-title">重命名录音</h2>
          <p className="modal-subtitle">标题会显示在纪要列表、详情与导出文件中。</p>
          <label className="field-label" htmlFor="detail-rename-input">标题</label>
          <input
            id="detail-rename-input"
            className="text-input"
            data-autofocus
            value={renameValue}
            maxLength={80}
            onChange={(e) => { setRenameValue(e.target.value); setRenameError(null); }}
            aria-invalid={Boolean(renameError)}
            aria-describedby={renameError ? "detail-rename-error" : undefined}
          />
          {renameError ? <p className="field-error" id="detail-rename-error" role="alert">{renameError}</p> : null}
          <div className="modal-actions">
            <button type="button" className="btn btn-secondary" disabled={renaming} onClick={() => setRenameOpen(false)}>取消</button>
            <button type="submit" className="btn btn-primary" disabled={renaming}>{renaming ? "保存中…" : "保存"}</button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
