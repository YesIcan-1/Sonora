import {
  ArrowUpRight,
  Download,
  FileDown,
  FileText,
  MoreHorizontal,
  Pencil,
  Search,
  Sparkles,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { useApp } from "../app-context";
import { api, errorMessage, isTauri } from "../lib/bridge";
import {
  formatDuration,
  greetingFor,
  groupRecordings,
  SOURCE_LABEL,
  timeLabel,
  todayHeadline,
} from "../lib/format";
import { getShortcut } from "../lib/shortcuts";
import type { ExportFormat, RecordingSummary, SourceKind } from "../lib/types";
import {
  EmptyWaveArt,
  Kbd,
  Menu,
  Modal,
  SegmentedControl,
  SourceIcon,
  StatusBadge,
  WaveMark,
} from "../components/ui";

type FilterValue = "all" | "microphone" | "system" | "import";

const FILTERS: { value: FilterValue; label: string }[] = [
  { value: "all", label: "全部" },
  { value: "microphone", label: "外部音频" },
  { value: "system", label: "内部音频" },
  { value: "import", label: "导入文件" },
];

function matchesFilter(record: RecordingSummary, filter: FilterValue): boolean {
  if (filter === "all") return true;
  if (filter === "system") return record.source === "system" || record.source === "tencent_meeting";
  return record.source === filter;
}

function busyLabel(record: RecordingSummary, stage?: string): string {
  if (record.status === "transcribing") return stage === "queued" ? "排队中" : stage === "preparing" ? "准备音频" : "转写中";
  if (record.status === "generating") return "整理中";
  return "";
}

function previewText(record: RecordingSummary): string {
  if (record.status === "ready" && record.summary) return record.summary;
  if (record.status === "failed") return record.error ?? "处理没有完成，打开查看详情并重试。";
  if (record.status === "transcribed") return "转写已完成，生成 Agent 纪会后会显示在这里。";
  if (record.status === "transcribing") return "正在把声音转成文字，稍后交给 Agent 整理成纪要。";
  if (record.status === "generating") return "正在梳理要点、决定与下一步…";
  return "等待处理…";
}

export default function HomeView() {
  const { bootstrap, recordings, progress, searchSignal, openDetail, openRecorder, openSettings, toast, confirm } = useApp();
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<FilterValue>("all");
  const [bannerDismissed, setBannerDismissed] = useState(() => {
    try {
      return sessionStorage.getItem("sonora-connect-dismissed") === "1";
    } catch {
      return false;
    }
  });
  const [renameTarget, setRenameTarget] = useState<RecordingSummary | null>(null);
  const [renameValue, setRenameValue] = useState("");
  const [renameError, setRenameError] = useState<string | null>(null);
  const [renaming, setRenaming] = useState(false);
  const searchRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (searchSignal > 0) {
      searchRef.current?.focus();
      searchRef.current?.select();
    }
  }, [searchSignal]);

  if (!bootstrap) return null;
  const shortcuts = bootstrap.settings.shortcuts;
  const searchShortcut = getShortcut(shortcuts, "app.search");
  const importShortcut = getShortcut(shortcuts, "app.importAudio");

  const counts = useMemo(() => {
    const base: Record<FilterValue, number> = { all: recordings.length, microphone: 0, system: 0, import: 0 };
    recordings.forEach((r) => {
      if (r.source === "microphone") base.microphone += 1;
      else if (r.source === "system" || r.source === "tencent_meeting") base.system += 1;
      else if (r.source === "import") base.import += 1;
    });
    return base;
  }, [recordings]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return recordings.filter((r) => {
      if (!matchesFilter(r, filter)) return false;
      if (!q) return true;
      const haystack = `${r.title} ${r.summary} ${SOURCE_LABEL[r.source]} ${r.agentLabel ?? ""}`.toLowerCase();
      return haystack.includes(q);
    });
  }, [recordings, filter, query]);

  const groups = useMemo(() => groupRecordings(filtered), [filtered]);
  const showBanner = !bootstrap.agentConfigured && !bannerDismissed;

  const dismissBanner = () => {
    setBannerDismissed(true);
    try {
      sessionStorage.setItem("sonora-connect-dismissed", "1");
    } catch {
      // ignore storage errors
    }
  };

  const handleImport = async () => {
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
  };

  const exportFromCard = async (record: RecordingSummary, format: ExportFormat) => {
    const safeName = (record.title || "声笺纪要").replace(/[\\/:*?"<>|]/g, " ").trim().slice(0, 60) || "声笺纪要";
    try {
      const result = await api.exportMinutesFile(record.id, format, safeName);
      if (!result) return;
      if (isTauri && format === "html") {
        try {
          await api.openPath(result.path);
        } catch {
          // export already succeeded
        }
      }
      toast({ html: "已导出网页", markdown: "已导出 Markdown", docx: "已导出Word" }[format], "success");
    } catch (err) {
      toast(errorMessage(err), "error");
    }
  };

  const askDelete = async (record: RecordingSummary) => {
    const ok = await confirm({
      title: "删除这段录音？",
      message: `「${record.title}」的本地音频、转写与纪要都会被删除，无法恢复。`,
      confirmLabel: "删除",
      tone: "danger",
    });
    if (!ok) return;
    try {
      await api.deleteRecording(record.id);
      toast("录音已删除", "success");
    } catch (err) {
      toast(errorMessage(err), "error");
    }
  };

  const openRename = (record: RecordingSummary) => {
    setRenameTarget(record);
    setRenameValue(record.title);
    setRenameError(null);
    setRenaming(false);
  };

  const submitRename = async () => {
    if (!renameTarget) return;
    const next = renameValue.trim();
    if (!next) {
      setRenameError("标题不能为空。");
      return;
    }
    if (next.length > 80) {
      setRenameError("标题不能超过 80 个字。");
      return;
    }
    setRenaming(true);
    try {
      await api.renameRecording(renameTarget.id, next);
      setRenameTarget(null);
      toast("标题已更新", "success");
    } catch (err) {
      setRenameError(errorMessage(err));
    } finally {
      setRenaming(false);
    }
  };

  const greeting = greetingFor();
  const busyCount = recordings.filter((r) => r.status === "transcribing" || r.status === "generating").length;

  return (
    <div className="view home-view">
      <header className="home-header" data-tauri-drag-region>
        <div className="home-heading" data-tauri-drag-region>
          <p className="eyebrow-date" data-tauri-drag-region>{todayHeadline()}</p>
          <h1 data-tauri-drag-region>{greeting}，想记下什么？</h1>
        </div>
        <div className="home-tools">
          <div className={`search-field${query ? " has-value" : ""}`}>
            <Search size={15} aria-hidden="true" />
            <input
              ref={searchRef}
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="搜索标题、摘要或来源"
              aria-label="搜索纪要"
              onKeyDown={(e) => {
                if (e.key === "Escape" && query) {
                  e.preventDefault();
                  setQuery("");
                }
              }}
            />
            {query ? (
              <button type="button" className="search-clear" aria-label="清除搜索" onClick={() => { setQuery(""); searchRef.current?.focus(); }}>
                <X size={13} />
              </button>
            ) : (
              <Kbd accelerator={searchShortcut} className="search-kbd" />
            )}
          </div>
          <button type="button" className="btn btn-secondary home-import-btn" onClick={handleImport} title={`导入音频（${importShortcut}）`}>
            <Upload size={15} aria-hidden="true" />
            <span>导入</span>
          </button>
        </div>
      </header>

      {showBanner ? (
        <section className="connect-banner" aria-label="连接 Agent 引导">
          <span className="connect-banner-icon" aria-hidden="true"><Sparkles size={18} /></span>
          <div className="connect-banner-copy">
            <strong>连接你的 Agent，录完自动生成纪要</strong>
            <span>本地转写始终可用；纪要交给你选择的平台，也可以接入本地模型或命令行 Agent。</span>
          </div>
          <button type="button" className="btn btn-primary btn-sm" onClick={() => openSettings("agent")}>去连接</button>
          <button type="button" className="icon-btn subtle" aria-label="关闭引导" onClick={dismissBanner}>
            <X size={15} />
          </button>
        </section>
      ) : null}

      <div className="home-filter-row">
        <SegmentedControl
          ariaLabel="按来源筛选"
          value={filter}
          onChange={setFilter}
          options={FILTERS.map((f) => ({ value: f.value, label: f.label, count: counts[f.value] }))}
        />
        <div className="home-filter-meta">
          {busyCount > 0 ? (
            <span className="processing-note"><span className="status-dot is-ok is-pulsing" aria-hidden="true" />正在处理 {busyCount} 条</span>
          ) : null}
          {query ? <span>找到 {filtered.length} 条</span> : <span>共 {filtered.length} 条纪要</span>}
        </div>
      </div>

      <div className="home-content">
        {recordings.length === 0 ? (
          <section className="empty-state">
            <EmptyWaveArt />
            <h2>还没有纪要</h2>
            <p>录一段外部谈话或电脑内部声音（腾讯会议、网课等），或者导入已有录音。<br />声笺会在本机转写，再交给你的 Agent 整理成可直接阅读的纪要。</p>
            <div className="empty-actions">
              <button type="button" className="btn btn-primary" onClick={() => openRecorder()}>开始录音</button>
              <button type="button" className="btn btn-secondary" onClick={handleImport}><Upload size={15} aria-hidden="true" />导入音频</button>
            </div>
            <p className="empty-footnote">音频与转写保存在这台 Mac 上，只有转写文本会发送给你配置的 Agent。</p>
          </section>
        ) : filtered.length === 0 ? (
          <section className="empty-state is-compact">
            <h2>{query ? "没有找到匹配的纪要" : "这个来源下还没有录音"}</h2>
            <p>{query ? `没有标题、摘要或来源包含「${query}」的纪要。` : "试试其他来源，或现在录一段新的内容。"}</p>
            <div className="empty-actions">
              {query ? <button type="button" className="btn btn-secondary" onClick={() => setQuery("")}>清除搜索</button> : null}
              {filter !== "all" ? <button type="button" className="btn btn-secondary" onClick={() => setFilter("all")}>查看全部</button> : null}
              <button type="button" className="btn btn-primary" onClick={() => openRecorder()}>开始录音</button>
            </div>
          </section>
        ) : (
          groups.map((group) => (
            <section key={group.label} className="timeline-group" aria-label={group.label}>
              <div className="timeline-heading">
                <h2>{group.label}</h2>
                <span>{group.items.length} 条</span>
              </div>
              <div className="recording-list">
                {group.items.map((record) => {
                  const job = progress[record.id];
                  const busy = record.status === "transcribing" || record.status === "generating" || Boolean(job?.active);
                  const hasMinutes = record.status === "ready";
                  const label = busy ? busyLabel(record, job?.stage) : undefined;
                  const pct = Math.max(0, Math.min(1, job?.progress ?? 0));
                  const progressMessage = job?.message ?? (record.status === "transcribing" ? "正在本地转写…" : "正在整理纪要…");
                  const open = () => openDetail(record.id, "minutes");
                  return (
                    <article key={record.id} className={`recording-card${busy ? " is-busy" : ""}`}>
                      <div
                        className="card-open"
                        role="link"
                        tabIndex={0}
                        aria-label={`打开纪要：${record.title}`}
                        onClick={open}
                        onKeyDown={(e) => {
                          if (e.key === "Enter" || e.key === " ") {
                            e.preventDefault();
                            open();
                          }
                        }}
                      >
                        <div className={`card-wave${busy ? " is-busy" : ""}`}>
                          <WaveMark seed={record.id} count={17} peaks={undefined} />
                        </div>
                        <div className="card-body">
                          <div className="card-title-row">
                            <h3>{record.title}</h3>
                            <StatusBadge status={record.status} label={label} busy={busy} />
                          </div>
                          <p className={`card-summary${record.status === "failed" ? " is-error" : ""}`}>{previewText(record)}</p>
                          {busy ? (
                            <div className="card-progress" aria-label={`处理进度 ${Math.round(pct * 100)}%`}>
                              <div className="progress-track">
                                <span style={{ width: `${Math.max(6, pct * 100)}%` }} className={pct <= 0 ? "is-indeterminate" : ""} />
                              </div>
                              <span className="card-progress-text">{progressMessage}</span>
                            </div>
                          ) : null}
                          <div className="card-meta">
                            <span className="meta-item"><SourceIcon source={record.source} size={12} />{SOURCE_LABEL[record.source]}</span>
                            <span className="meta-dot" aria-hidden="true" />
                            <span>{timeLabel(record.createdAt)}</span>
                            {record.durationMs > 0 ? <><span className="meta-dot" aria-hidden="true" /><span>{formatDuration(record.durationMs)}</span></> : null}
                            {record.wordCount > 0 ? <><span className="meta-dot" aria-hidden="true" /><span>{record.wordCount} 字</span></> : null}
                            {record.topicCount > 0 ? <><span className="meta-dot" aria-hidden="true" /><span>{record.topicCount} 个议题</span></> : null}
                            {record.actionCount > 0 ? (
                              <><span className="meta-dot" aria-hidden="true" /><span className={record.actionDoneCount === record.actionCount ? "is-complete" : ""}>待办 {record.actionDoneCount}/{record.actionCount}</span></>
                            ) : null}
                            {hasMinutes && record.agentLabel ? (
                              <span className="meta-agent" title={`由 ${record.agentLabel} 整理`}><Sparkles size={11} aria-hidden="true" />{record.agentLabel}</span>
                            ) : null}
                          </div>
                        </div>
                      </div>
                      <div className="card-trailing">
                        <Menu
                          label={`${record.title} 的更多操作`}
                          items={[
                            { id: "open", label: "打开纪要", icon: ArrowUpRight, onSelect: open },
                            { id: "rename", label: "重命名", icon: Pencil, onSelect: () => openRename(record) },
                            { id: "export-word", label: "导出Word", icon: FileText, disabled: !hasMinutes, separatorBefore: true, onSelect: () => void exportFromCard(record, "docx") },
                            { id: "export-html", label: "导出网页 HTML", icon: FileDown, disabled: !hasMinutes, separatorBefore: true, onSelect: () => void exportFromCard(record, "html") },
                            { id: "export-md", label: "导出 Markdown", icon: FileText, disabled: !hasMinutes, onSelect: () => void exportFromCard(record, "markdown") },
                            { id: "delete", label: "删除录音", icon: Trash2, danger: true, separatorBefore: true, onSelect: () => void askDelete(record) },
                          ]}
                          trigger={(props) => (
                            <button {...props} type="button" className="icon-btn card-more" aria-label={`${record.title} 的更多操作`} title="更多操作">
                              <MoreHorizontal size={17} />
                            </button>
                          )}
                        />
                      </div>
                    </article>
                  );
                })}
              </div>
            </section>
          ))
        )}
      </div>

      <Modal
        open={Boolean(renameTarget)}
        onClose={() => { if (!renaming) setRenameTarget(null); }}
        labelledBy="rename-title"
        className="form-modal"
      >
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void submitRename();
          }}
        >
          <h2 id="rename-title">重命名录音</h2>
          <p className="modal-subtitle">标题会显示在纪要列表、详情与导出文件中。</p>
          <label className="field-label" htmlFor="rename-input">标题</label>
          <input
            id="rename-input"
            className="text-input"
            data-autofocus
            value={renameValue}
            maxLength={80}
            onChange={(e) => { setRenameValue(e.target.value); setRenameError(null); }}
            aria-invalid={Boolean(renameError)}
            aria-describedby={renameError ? "rename-error" : undefined}
          />
          {renameError ? <p className="field-error" id="rename-error" role="alert">{renameError}</p> : null}
          <div className="modal-actions">
            <button type="button" className="btn btn-secondary" disabled={renaming} onClick={() => setRenameTarget(null)}>取消</button>
            <button type="submit" className="btn btn-primary" disabled={renaming}>{renaming ? "保存中…" : "保存"}</button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
