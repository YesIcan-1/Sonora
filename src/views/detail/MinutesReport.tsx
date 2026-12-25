import {
  AlertTriangle,
  CalendarDays,
  Check,
  CheckCircle2,
  FileDown,
  Quote as QuoteIcon,
  RefreshCw,
  Sparkles,
  User,
} from "lucide-react";
import type { MinutesDocument, MinutesTemplateInfo, RecordingSummary } from "../../lib/types";
import { formatDurationLong, fullDateLabel } from "../../lib/format";

export function parseTimestampMs(text?: string | null): number | null {
  if (!text) return null;
  const parts = text.trim().split(":").map((p) => p.trim());
  if (parts.length !== 2 && parts.length !== 3) return null;
  const nums = parts.map((p) => (/^\d+$/.test(p) ? Number(p) : NaN));
  if (nums.some((n) => Number.isNaN(n))) return null;
  if (nums.length === 2) return (nums[0] * 60 + nums[1]) * 1000;
  return (nums[0] * 3600 + nums[1] * 60 + nums[2]) * 1000;
}

function ReportWave() {
  const heights = [10, 18, 30, 16, 42, 26, 14, 36, 52, 24, 16, 38, 28, 12, 22, 44, 32, 18, 48, 26, 14, 34, 20, 10];
  return (
    <svg className="report-wave" viewBox="0 0 224 64" width="196" height="56" aria-hidden="true">
      {heights.map((h, i) => (
        <rect key={i} x={2 + i * 9} y={(64 - h) / 2} width="4.5" height={h} rx="2.25" />
      ))}
    </svg>
  );
}

function TimestampButton({ value, onSeek }: { value?: string | null; onSeek?: (ms: number) => void }) {
  if (!value || !value.trim()) return null;
  const ms = parseTimestampMs(value);
  if (ms === null || !onSeek) return <span className="ts-chip is-static">{value}</span>;
  return (
    <button
      type="button"
      className="ts-chip is-button"
      onClick={() => onSeek(ms)}
      title={`跳转到 ${value}`}
      aria-label={`跳转到音频 ${value}`}
    >
      {value}
    </button>
  );
}

export default function MinutesReport({
  doc,
  summary,
  templates,
  togglingIds,
  onToggleAction,
  onSeek,
  onRegenerate,
  onExportHtml,
  regenerating,
  agentConfigured,
  onOpenAgentSettings,
}: {
  doc: MinutesDocument;
  summary: RecordingSummary;
  templates: MinutesTemplateInfo[];
  togglingIds: Set<string>;
  onToggleAction: (id: string, done: boolean) => void;
  onSeek?: (ms: number) => void;
  onRegenerate: () => void;
  onExportHtml: () => void;
  regenerating: boolean;
  agentConfigured: boolean;
  onOpenAgentSettings: () => void;
}) {
  const templateName = templates.find((t) => t.id === doc.templateId)?.name ?? "会议纪要";
  const totalActions = doc.actionItems.length;
  const doneActions = doc.actionItems.filter((a) => a.done).length;
  const actionPercent = totalActions > 0 ? Math.round((doneActions / totalActions) * 100) : 0;
  const hasAside = doc.decisions.length > 0 || Boolean(doc.closingNote?.trim());
  const hasMain = doc.highlights.length > 0 || doc.topics.length > 0 || doc.quotes.length > 0;

  return (
    <article className="report" aria-label="AI 纪要报告">
      <header className="report-cover">
        <div className="report-cover-top">
          <div>
            <p className="report-eyebrow"><Sparkles size={12} aria-hidden="true" />AI 纪要 · {templateName}</p>
            <h2 className="report-title">{doc.title}</h2>
          </div>
          <ReportWave />
        </div>
        {doc.summary ? <p className="report-lede">{doc.summary}</p> : null}
        <div className="report-stats" role="list" aria-label="纪要概览">
          <div className="report-stat" role="listitem">
            <span>录音时长</span>
            <strong>{formatDurationLong(summary.durationMs)}</strong>
          </div>
          {doc.topics.length > 0 ? (
            <div className="report-stat" role="listitem">
              <span>议题</span>
              <strong>{doc.topics.length} 个</strong>
            </div>
          ) : null}
          {doc.highlights.length > 0 ? (
            <div className="report-stat" role="listitem">
              <span>要点</span>
              <strong>{doc.highlights.length} 条</strong>
            </div>
          ) : null}
          {totalActions > 0 ? (
            <div className="report-stat" role="listitem">
              <span>下一步</span>
              <strong>{doneActions} / {totalActions} 已完成</strong>
            </div>
          ) : null}
        </div>
      </header>

      {doc.rawFallback ? (
        <div className="inline-callout is-warning report-fallback" role="note">
          <AlertTriangle size={15} aria-hidden="true" />
          <p>模型这次没有按结构化格式返回，下面保留了原始整理内容。可以重新生成获取完整的纪要结构。</p>
          <button type="button" className="btn btn-secondary btn-sm" onClick={onRegenerate} disabled={regenerating}>
            重新生成
          </button>
        </div>
      ) : null}

      {totalActions > 0 ? (
        <section className="report-card report-actions" aria-labelledby="report-actions-title">
          <div className="report-card-head">
            <div>
              <p className="report-section-eyebrow">下一步</p>
              <h3 id="report-actions-title">行动项</h3>
            </div>
            <div className="report-action-progress">
              <span className="report-action-count">{doneActions} / {totalActions} 已完成</span>
              <div className="progress-track" role="progressbar" aria-valuemin={0} aria-valuemax={totalActions} aria-valuenow={doneActions} aria-label="行动项完成进度">
                <span style={{ width: `${actionPercent}%` }} />
              </div>
            </div>
          </div>
          <ul className="action-list">
            {doc.actionItems.map((item) => {
              const busy = togglingIds.has(item.id);
              return (
                <li key={item.id} className={`action-row${item.done ? " is-done" : ""}`}>
                  <button
                    type="button"
                    role="checkbox"
                    aria-checked={item.done}
                    aria-label={`${item.done ? "标记为未完成" : "标记为已完成"}：${item.task}`}
                    className="action-check"
                    disabled={busy}
                    onClick={() => onToggleAction(item.id, !item.done)}
                  >
                    {item.done ? <Check size={13} strokeWidth={3} aria-hidden="true" /> : null}
                  </button>
                  <div className="action-content">
                    <span className="action-text">{item.task}</span>
                    {item.owner || item.due ? (
                      <span className="action-chips">
                        {item.owner ? <span className="meta-chip"><User size={11} aria-hidden="true" />{item.owner}</span> : null}
                        {item.due ? <span className="meta-chip"><CalendarDays size={11} aria-hidden="true" />{item.due}</span> : null}
                      </span>
                    ) : null}
                  </div>
                </li>
              );
            })}
          </ul>
        </section>
      ) : null}

      {hasMain || hasAside ? (
        <div className={`report-columns${!hasAside ? " is-single" : ""}`}>
          {hasMain ? (
            <div className="report-main">
              {doc.highlights.length > 0 ? (
                <section className="report-card" aria-labelledby="report-highlights-title">
                  <p className="report-section-eyebrow">要点</p>
                  <h3 id="report-highlights-title">值得记住的事</h3>
                  <ul className="highlight-list">
                    {doc.highlights.map((item, i) => (
                      <li key={i}>
                        <span className="highlight-dot" aria-hidden="true" />
                        <span>{item}</span>
                      </li>
                    ))}
                  </ul>
                </section>
              ) : null}

              {doc.topics.length > 0 ? (
                <section className="report-card" aria-labelledby="report-topics-title">
                  <p className="report-section-eyebrow">脉络</p>
                  <h3 id="report-topics-title">议题与展开</h3>
                  <ol className="topic-timeline">
                    {doc.topics.map((topic, i) => (
                      <li key={i} className="topic-item">
                        <div className="topic-head">
                          <h4>{topic.title}</h4>
                          <TimestampButton value={topic.timestamp} onSeek={onSeek} />
                        </div>
                        {topic.points.length > 0 ? (
                          <ul className="topic-points">
                            {topic.points.map((p, j) => <li key={j}>{p}</li>)}
                          </ul>
                        ) : null}
                      </li>
                    ))}
                  </ol>
                </section>
              ) : null}

              {doc.quotes.length > 0 ? (
                <section className="report-card" aria-labelledby="report-quotes-title">
                  <p className="report-section-eyebrow">原声</p>
                  <h3 id="report-quotes-title">值得保留的话</h3>
                  <div className="quote-list">
                    {doc.quotes.map((quote, i) => (
                      <figure key={i} className="quote-item">
                        <QuoteIcon size={15} className="quote-icon" aria-hidden="true" />
                        <blockquote>“{quote.text}”</blockquote>
                        {quote.timestamp ? (
                          <figcaption><TimestampButton value={quote.timestamp} onSeek={onSeek} /></figcaption>
                        ) : null}
                      </figure>
                    ))}
                  </div>
                </section>
              ) : null}
            </div>
          ) : null}

          {hasAside ? (
            <div className="report-aside">
              {doc.decisions.length > 0 ? (
                <section className="report-card" aria-labelledby="report-decisions-title">
                  <p className="report-section-eyebrow">结论</p>
                  <h3 id="report-decisions-title">已定事项</h3>
                  <ul className="decision-list">
                    {doc.decisions.map((item, i) => (
                      <li key={i}>
                        <span className="decision-check" aria-hidden="true"><CheckCircle2 size={15} /></span>
                        <span>{item}</span>
                      </li>
                    ))}
                  </ul>
                </section>
              ) : null}
              {doc.closingNote?.trim() ? (
                <section className="report-card report-note" aria-labelledby="report-note-title">
                  <p className="report-section-eyebrow">留意</p>
                  <h3 id="report-note-title">备注与待确认</h3>
                  <p>{doc.closingNote}</p>
                </section>
              ) : null}
            </div>
          ) : null}
        </div>
      ) : null}

      <footer className="report-footer">
        <div className="report-footer-meta">
          <span><Sparkles size={12} aria-hidden="true" />由 {doc.generatedBy} 生成 · {fullDateLabel(doc.generatedAt)}</span>
          <span>AI 整理可能有误，请核对关键数字、姓名与承诺。原始音频与完整转写保存在本机。</span>
        </div>
        <div className="report-footer-actions">
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            onClick={agentConfigured ? onRegenerate : onOpenAgentSettings}
            disabled={regenerating}
          >
            {regenerating ? <RefreshCw size={13} className="spin" aria-hidden="true" /> : <RefreshCw size={13} aria-hidden="true" />}
            {agentConfigured ? (regenerating ? "正在生成…" : "重新生成") : "连接 Agent"}
          </button>
          <button type="button" className="btn btn-secondary btn-sm" onClick={onExportHtml}>
            <FileDown size={13} aria-hidden="true" />
            导出网页
          </button>
        </div>
      </footer>
    </article>
  );
}
