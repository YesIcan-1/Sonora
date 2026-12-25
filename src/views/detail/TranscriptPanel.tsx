import { Check, Copy, FileText, Pencil, RefreshCw, Search, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { useApp } from "../../app-context";
import { api, errorMessage } from "../../lib/bridge";
import { formatClock, languageLabel } from "../../lib/format";
import type { JobProgress, RecordingSummary, Transcript, TranscriptSegment } from "../../lib/types";
import { Spinner } from "../../components/ui";

function escapeRegExp(input: string): string {
  return input.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function Highlighted({ text, query }: { text: string; query: string }) {
  if (!query.trim()) return <>{text}</>;
  const parts = text.split(new RegExp(`(${escapeRegExp(query.trim())})`, "gi"));
  return (
    <>
      {parts.map((part, i) =>
        part.toLowerCase() === query.trim().toLowerCase() ? <mark key={i}>{part}</mark> : <span key={i}>{part}</span>,
      )}
    </>
  );
}

export default function TranscriptPanel({
  transcript,
  summary,
  job,
  busy,
  currentMs,
  playing,
  onSeek,
  onSave,
  onStartTranscribe,
}: {
  transcript: Transcript | null;
  summary: RecordingSummary;
  job?: JobProgress;
  busy: boolean;
  currentMs: number;
  playing: boolean;
  onSeek?: (ms: number) => void;
  onSave: (segments: TranscriptSegment[]) => Promise<boolean>;
  onStartTranscribe: () => void;
}) {
  const { toast, confirm } = useApp();
  const [query, setQuery] = useState("");
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState<TranscriptSegment[]>([]);
  const [saving, setSaving] = useState(false);
  const searchRef = useRef<HTMLInputElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);
  const activeRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!editing) {
      setDraft(transcript ? transcript.segments.map((s) => ({ ...s })) : []);
    }
  }, [transcript, editing]);

  // When transcript is replaced (e.g. re-transcribed), leave edit mode.
  useEffect(() => {
    setEditing(false);
    setQuery("");
  }, [transcript?.createdAt]);

  const dirty = useMemo(() => {
    if (!transcript) return false;
    if (draft.length !== transcript.segments.length) return true;
    return draft.some((seg, i) => seg.text !== transcript.segments[i].text);
  }, [draft, transcript]);

  const matches = useMemo(() => {
    if (!transcript) return [];
    const q = query.trim().toLowerCase();
    return transcript.segments
      .map((seg, index) => ({ seg, index }))
      .filter(({ seg }) => !q || seg.text.toLowerCase().includes(q));
  }, [transcript, query]);

  if (!transcript) {
    if (busy || summary.status === "transcribing") {
      return (
        <section className="panel-card transcript-empty" aria-live="polite">
          <div className="transcript-loading-head">
            <Spinner size={17} />
            <div>
              <h3>正在转写这段录音</h3>
              <p>{job?.message ?? "本地 Whisper 正在工作，完成后会自动出现在这里。"}</p>
            </div>
          </div>
          <div className="progress-track is-large">
            <span style={{ width: `${Math.max(5, Math.round((job?.progress ?? 0.05) * 100))}%` }} className={(job?.progress ?? 0) <= 0.01 ? "is-indeterminate" : ""} />
          </div>
          <div className="skeleton-lines" aria-hidden="true">
            <span style={{ width: "92%" }} /><span style={{ width: "78%" }} /><span style={{ width: "85%" }} /><span style={{ width: "64%" }} />
          </div>
        </section>
      );
    }
    return (
      <section className="panel-card transcript-missing">
        <span className="panel-icon" aria-hidden="true"><FileText size={20} /></span>
        <h3>还没有转写内容</h3>
        <p>
          {summary.hasAudio
            ? "这段录音已经保存在本机，但还没有完成转写。确认本地模型或云端转写可用后即可开始。"
            : "这段录音没有可用的音频文件，无法转写。"}
        </p>
        {summary.hasAudio ? (
          <button type="button" className="btn btn-primary btn-sm" onClick={onStartTranscribe}>
            <RefreshCw size={13} aria-hidden="true" />
            开始转写
          </button>
        ) : null}
      </section>
    );
  }

  const copyAll = async () => {
    try {
      await api.copyText(transcript.text);
      toast("已复制全文转写", "success");
    } catch (err) {
      toast(errorMessage(err), "error");
    }
  };

  const beginEdit = () => {
    setDraft(transcript.segments.map((s) => ({ ...s })));
    setEditing(true);
    setQuery("");
  };

  const cancelEdit = async () => {
    if (dirty) {
      const ok = await confirm({
        title: "放弃未保存的修改？",
        message: "刚才对转写做的修改还没有保存，放弃后无法恢复。",
        confirmLabel: "放弃修改",
        tone: "danger",
      });
      if (!ok) return;
    }
    setDraft(transcript.segments.map((s) => ({ ...s })));
    setEditing(false);
  };

  const saveEdit = async () => {
    if (saving) return;
    setSaving(true);
    try {
      const ok = await onSave(draft);
      if (ok) setEditing(false);
    } finally {
      setSaving(false);
    }
  };

  // Keep the active segment visible while playing (only when not editing and not searching).
  useEffect(() => {
    if (editing || query.trim()) return;
    const activeEl = activeRef.current;
    const list = listRef.current;
    if (!activeEl || !list) return;
    const rect = activeEl.getBoundingClientRect();
    const listRect = list.getBoundingClientRect();
    if (rect.top < listRect.top + 16 || rect.bottom > listRect.bottom - 16) {
      activeEl.scrollIntoView({ block: "center", behavior: "smooth" });
    }
  }, [currentMs, playing, editing, query]);

  const queryEmpty = Boolean(query.trim()) && matches.length === 0;

  return (
    <section className="panel-card transcript-panel" aria-label="全文转写">
      <div className="transcript-toolbar">
        <div className="transcript-summary">
          <h3>全文转写</h3>
          <p>
            {transcript.segments.length} 段 · {summary.wordCount || transcript.text.length} 字 · {languageLabel(transcript.language)} · {transcript.engine}
            {transcript.edited ? <span className="edited-badge"><Check size={11} aria-hidden="true" />已人工校对</span> : null}
          </p>
        </div>
        <div className="transcript-actions">
          {editing ? (
            <>
              <button type="button" className="btn btn-secondary btn-sm" onClick={() => void cancelEdit()} disabled={saving}>取消</button>
              <button type="button" className="btn btn-primary btn-sm" onClick={() => void saveEdit()} disabled={saving || !dirty}>
                {saving ? <Spinner size={13} /> : <Check size={13} aria-hidden="true" />}
                {saving ? "保存中…" : "保存修改"}
              </button>
            </>
          ) : (
            <>
              <div className="transcript-search">
                <Search size={14} aria-hidden="true" />
                <input
                  ref={searchRef}
                  type="search"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="在转写中查找"
                  aria-label="在转写中查找"
                  onKeyDown={(e) => {
                    if (e.key === "Escape" && query) {
                      e.preventDefault();
                      setQuery("");
                    }
                  }}
                />
                {query ? (
                  <button type="button" className="search-clear" aria-label="清除查找" onClick={() => { setQuery(""); searchRef.current?.focus(); }}>
                    <X size={12} />
                  </button>
                ) : null}
              </div>
              <button type="button" className="btn btn-secondary btn-sm" onClick={() => void copyAll()}>
                <Copy size={13} aria-hidden="true" />复制
              </button>
              <button type="button" className="btn btn-secondary btn-sm" onClick={beginEdit}>
                <Pencil size={13} aria-hidden="true" />编辑
              </button>
            </>
          )}
        </div>
      </div>

      {editing ? (
        <div className="inline-callout is-info transcript-edit-hint">
          <Pencil size={14} aria-hidden="true" />
          <p>可以直接修改每段文字；时间戳保留不变。保存后不会自动覆盖已有纪要，如需更新请重新生成。</p>
        </div>
      ) : null}

      {query.trim() && !editing ? (
        <div className="transcript-match-count" role="status">
          {queryEmpty ? `没有段落包含「${query.trim()}」` : `找到 ${matches.length} 段包含「${query.trim()}」的内容`}
          {queryEmpty ? (
            <button type="button" className="text-btn" onClick={() => setQuery("")}>清除查找</button>
          ) : null}
        </div>
      ) : null}

      <div className="transcript-list" ref={listRef}>
        {editing ? (
          draft.map((seg, index) => (
            <div key={index} className="segment-row is-editing">
              <button type="button" className="segment-time" onClick={() => onSeek?.(seg.startMs)} disabled={!onSeek} title={onSeek ? "跳转到这段录音" : undefined}>
                {formatClock(seg.startMs)}
              </button>
              <textarea
                className="segment-editor"
                aria-label={`第 ${index + 1} 段转写`}
                value={seg.text}
                rows={Math.max(2, Math.ceil(seg.text.length / 38))}
                onChange={(e) => {
                  const text = e.target.value;
                  setDraft((prev) => prev.map((item, i) => (i === index ? { ...item, text } : item)));
                }}
              />
            </div>
          ))
        ) : matches.length === 0 ? (
          <div className="transcript-no-match">
            <p>没有找到包含「{query.trim()}」的段落。</p>
            <button type="button" className="btn btn-secondary btn-sm" onClick={() => setQuery("")}>清除查找</button>
          </div>
        ) : (
          matches.map(({ seg, index }) => {
            const active = (playing || currentMs > 0) && currentMs >= seg.startMs && currentMs < Math.max(seg.endMs, seg.startMs + 600);
            return (
              <div
                key={index}
                ref={active ? activeRef : undefined}
                className={`segment-row${active ? " is-active" : ""}`}
                onClick={() => {
                  if (editing) return;
                  if (window.getSelection()?.toString()) return;
                  onSeek?.(seg.startMs);
                }}
              >
                <button
                  type="button"
                  className="segment-time"
                  onClick={(e) => {
                    e.stopPropagation();
                    onSeek?.(seg.startMs);
                  }}
                  disabled={!onSeek}
                  aria-label={onSeek ? `跳转到 ${formatClock(seg.startMs)}` : undefined}
                  title={onSeek ? "点击跳转到这段录音" : undefined}
                >
                  {formatClock(seg.startMs)}
                </button>
                <p className="segment-text"><Highlighted text={seg.text} query={query} /></p>
              </div>
            );
          })
        )}
      </div>
    </section>
  );
}
