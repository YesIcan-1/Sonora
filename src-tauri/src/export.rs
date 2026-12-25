use crate::minutes::template_name;
use crate::models::{AppResult, MinutesDocument, RecordingSummary};
use chrono::{DateTime, Datelike, Local, Timelike};
use std::fs;
use std::path::Path;

pub struct ExportMeta<'a> {
    pub source_label: &'a str,
    pub duration_ms: u64,
    pub created_at: &'a str,
}

impl<'a> ExportMeta<'a> {
    pub fn from_summary(summary: &'a RecordingSummary) -> Self {
        Self {
            source_label: summary.source.label(),
            duration_ms: summary.duration_ms,
            created_at: &summary.created_at,
        }
    }
}

pub fn escape_html(input: &str) -> String {
    let mut out = String::with_capacity(input.len() + 16);
    for ch in input.chars() {
        match ch {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&#39;"),
            _ => out.push(ch),
        }
    }
    out
}

fn escape_multiline(input: &str) -> String {
    escape_html(input)
        .replace("\r\n", "\n")
        .replace('\n', "<br>")
}

pub fn format_duration(ms: u64) -> String {
    let total_secs = ms / 1000;
    let h = total_secs / 3600;
    let m = (total_secs % 3600) / 60;
    let s = total_secs % 60;
    if h > 0 {
        format!("{h} 小时 {m} 分钟")
    } else if m > 0 {
        format!("{m} 分 {s:02} 秒")
    } else {
        format!("{s} 秒")
    }
}

pub fn format_local_datetime(iso: &str) -> String {
    let dt = DateTime::parse_from_rfc3339(iso)
        .map(|d| d.with_timezone(&Local))
        .or_else(|_| {
            DateTime::parse_from_rfc3339(&format!("{iso}Z")).map(|d| d.with_timezone(&Local))
        });
    match dt {
        Ok(dt) => format!(
            "{}年{}月{}日 {:02}:{:02}",
            dt.year(),
            dt.month(),
            dt.day(),
            dt.hour(),
            dt.minute()
        ),
        Err(_) => iso.to_string(),
    }
}

fn now_local() -> String {
    let now = Local::now();
    format!(
        "{}年{}月{}日 {:02}:{:02}",
        now.year(),
        now.month(),
        now.day(),
        now.hour(),
        now.minute()
    )
}

fn wave_ribbon_svg() -> String {
    // Deterministic, decorative sound ribbon used in the report cover.
    let heights = [
        14, 24, 38, 22, 52, 34, 18, 44, 64, 30, 20, 48, 36, 16, 28, 56, 40, 24, 60, 32, 18, 42, 26,
        12,
    ];
    let mut rects = String::new();
    for (i, h) in heights.iter().enumerate() {
        let x = 2 + i * 9;
        let y = (72 - h) / 2;
        rects.push_str(&format!(
            r#"<rect x="{x}" y="{y}" width="4.5" height="{h}" rx="2.25"/>"#
        ));
    }
    format!(
        r#"<svg class="wave" viewBox="0 0 224 72" width="224" height="72" aria-hidden="true" focusable="false">{rects}</svg>"#
    )
}

fn render_actions(doc: &MinutesDocument) -> String {
    if doc.action_items.is_empty() {
        return String::new();
    }
    let total = doc.action_items.len();
    let done = doc.action_items.iter().filter(|a| a.done).count();
    let percent = if total > 0 {
        (done as f64 / total as f64 * 100.0).round() as u32
    } else {
        0
    };
    let mut rows = String::new();
    for item in &doc.action_items {
        let checked = if item.done { " checked" } else { "" };
        let done_class = if item.done { " done" } else { "" };
        let mut meta = String::new();
        if let Some(owner) = item.owner.as_deref().filter(|s| !s.trim().is_empty()) {
            meta.push_str(&format!(
                r#"<span class="chip">负责人 · {}</span>"#,
                escape_html(owner.trim())
            ));
        }
        if let Some(due) = item.due.as_deref().filter(|s| !s.trim().is_empty()) {
            meta.push_str(&format!(
                r#"<span class="chip">期限 · {}</span>"#,
                escape_html(due.trim())
            ));
        }
        rows.push_str(&format!(
            r#"<li class="task{done_class}"><label><input type="checkbox" class="task-check"{checked}><span class="box" aria-hidden="true"></span><span class="task-body"><span class="task-text">{}</span>{}</span></label></li>"#,
            escape_html(item.task.trim()),
            if meta.is_empty() { String::new() } else { format!(r#"<span class="chips">{meta}</span>"#) }
        ));
    }
    format!(
        r#"<section class="card actions" aria-labelledby="actions-title">
  <div class="section-head">
    <div><p class="eyebrow">下一步</p><h2 id="actions-title">行动项</h2></div>
    <div class="progress-wrap"><span id="action-count">{done} / {total} 已完成</span><div class="progress"><span id="action-bar" style="width:{percent}%"></span></div></div>
  </div>
  <ul class="task-list">{rows}</ul>
</section>"#
    )
}

fn render_highlights(doc: &MinutesDocument) -> String {
    if doc.highlights.is_empty() {
        return String::new();
    }
    let rows: String = doc
        .highlights
        .iter()
        .map(|h| {
            format!(
                r#"<li><span class="dot" aria-hidden="true"></span><span>{}</span></li>"#,
                escape_html(h.trim())
            )
        })
        .collect();
    format!(
        r#"<section class="card" aria-labelledby="highlights-title">
  <p class="eyebrow">要点</p><h2 id="highlights-title">值得记住的事</h2>
  <ul class="highlights">{rows}</ul>
</section>"#
    )
}

fn render_topics(doc: &MinutesDocument) -> String {
    if doc.topics.is_empty() {
        return String::new();
    }
    let mut rows = String::new();
    for topic in &doc.topics {
        let ts = topic
            .timestamp
            .as_deref()
            .filter(|s| !s.trim().is_empty())
            .map(|s| format!(r#"<span class="ts">{}</span>"#, escape_html(s.trim())))
            .unwrap_or_default();
        let points = if topic.points.is_empty() {
            String::new()
        } else {
            let lis: String = topic
                .points
                .iter()
                .map(|p| format!("<li>{}</li>", escape_html(p.trim())))
                .collect();
            format!(r#"<ul class="points">{lis}</ul>"#)
        };
        rows.push_str(&format!(
            r#"<li class="topic"><div class="topic-head"><h3>{}</h3>{ts}</div>{points}</li>"#,
            escape_html(topic.title.trim())
        ));
    }
    format!(
        r#"<section class="card" aria-labelledby="topics-title">
  <p class="eyebrow">脉络</p><h2 id="topics-title">议题与展开</h2>
  <ol class="timeline">{rows}</ol>
</section>"#
    )
}

fn render_decisions(doc: &MinutesDocument) -> String {
    if doc.decisions.is_empty() {
        return String::new();
    }
    let rows: String = doc
        .decisions
        .iter()
        .map(|d| {
            format!(
                r#"<li><span class="check" aria-hidden="true">✓</span><span>{}</span></li>"#,
                escape_html(d.trim())
            )
        })
        .collect();
    format!(
        r#"<section class="card" aria-labelledby="decisions-title">
  <p class="eyebrow">结论</p><h2 id="decisions-title">已定事项</h2>
  <ul class="decisions">{rows}</ul>
</section>"#
    )
}

fn render_chart(doc: &MinutesDocument) -> String {
    if doc.topics.len() < 2 {
        return String::new();
    }
    let counts: Vec<usize> = doc.topics.iter().map(|t| t.points.len().max(1)).collect();
    let max = counts.iter().cloned().max().unwrap_or(1).max(1);
    let rows: String = doc
        .topics
        .iter()
        .zip(counts.iter())
        .map(|(topic, count)| {
            let width = ((*count as f64 / max as f64) * 100.0).clamp(10.0, 100.0);
            format!(
                r#"<div class="bar-row"><span class="bar-label">{}</span><div class="bar-track"><span class="bar-fill" style="width:{width:.0}%"></span></div><span class="bar-value">{count}</span></div>"#,
                escape_html(topic.title.trim())
            )
        })
        .collect();
    format!(
        r#"<section class="card" aria-labelledby="chart-title">
  <p class="eyebrow">分布</p><h2 id="chart-title">各议题要点数量</h2>
  <div class="bars" role="img" aria-label="各议题要点数量条形图">{rows}</div>
</section>"#
    )
}

fn render_quotes(doc: &MinutesDocument) -> String {
    if doc.quotes.is_empty() {
        return String::new();
    }
    let mut rows = String::new();
    for quote in &doc.quotes {
        let ts = quote
            .timestamp
            .as_deref()
            .filter(|s| !s.trim().is_empty())
            .map(|s| format!(r#"<cite>{}</cite>"#, escape_html(s.trim())))
            .unwrap_or_default();
        rows.push_str(&format!(
            r#"<figure><blockquote>“{}”</blockquote>{ts}</figure>"#,
            escape_html(quote.text.trim())
        ));
    }
    format!(
        r#"<section class="card" aria-labelledby="quotes-title">
  <p class="eyebrow">原声</p><h2 id="quotes-title">值得保留的话</h2>
  {rows}
</section>"#
    )
}

fn render_note(doc: &MinutesDocument) -> String {
    let Some(note) = doc.closing_note.as_deref().filter(|s| !s.trim().is_empty()) else {
        return String::new();
    };
    format!(
        r#"<section class="card note" aria-labelledby="note-title">
  <p class="eyebrow">留意</p><h2 id="note-title">备注与待确认</h2>
  <p>{}</p>
</section>"#,
        escape_multiline(note.trim())
    )
}

const HTML_TEMPLATE: &str = r#"<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<title>{{TITLE}} · 声笺纪要</title>
<style>
:root{--bg:#F3F4F6;--surface:#FFFFFF;--surface-2:#F6F7F9;--ink:#1D1D1F;--ink-2:#555A63;--ink-3:#686E78;--line:rgba(29,29,31,.09);--accent:#2848D8;--accent-soft:#EBEEFF;--on-accent:#FFFFFF;--shadow:0 1px 2px rgba(16,24,40,.04),0 8px 24px rgba(16,24,40,.05);--radius:20px}
@media (prefers-color-scheme:dark){:root{--bg:#111214;--surface:#1B1D21;--surface-2:#23262B;--ink:#F5F5F7;--ink-2:#B9BDC6;--ink-3:#9EA3AD;--line:rgba(255,255,255,.09);--accent:#98A9FF;--accent-soft:#252C55;--on-accent:#0E1433;--shadow:0 1px 2px rgba(0,0,0,.3),0 12px 32px rgba(0,0,0,.28)}}
@media (prefers-contrast:more){:root{--line:rgba(29,29,31,.28);--ink-2:#3F444C;--ink-3:#4C525B}}
*{box-sizing:border-box}
html{scroll-behavior:smooth}
body{margin:0;background:var(--bg);color:var(--ink);font-family:-apple-system,BlinkMacSystemFont,"SF Pro Text","PingFang SC","Hiragino Sans GB","Microsoft YaHei",sans-serif;font-size:15px;line-height:1.7;-webkit-font-smoothing:antialiased}
a{color:var(--accent)}
.wrap{max-width:980px;margin:0 auto;padding:40px 24px 64px}
.topbar{display:flex;align-items:center;justify-content:space-between;margin-bottom:26px}
.brand{display:inline-flex;align-items:center;gap:10px;font-size:13px;font-weight:700;letter-spacing:.08em;color:var(--ink-2)}
.brand-mark{width:28px;height:28px;border-radius:9px;background:var(--ink);display:inline-grid;place-items:center;color:var(--bg)}
.brand-mark svg{display:block}
.print-btn{border:1px solid var(--line);background:var(--surface);color:var(--ink-2);border-radius:999px;padding:7px 14px;font:inherit;font-size:13px;font-weight:600;cursor:pointer}
.print-btn:hover{color:var(--ink);border-color:var(--ink-3)}
.print-btn:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
.hero{background:var(--surface);border:1px solid var(--line);border-radius:28px;padding:36px 38px 32px;box-shadow:var(--shadow);position:relative;overflow:hidden}
.hero-top{display:flex;justify-content:space-between;gap:24px;align-items:flex-start}
.eyebrow{margin:0 0 8px;font-size:11.5px;font-weight:700;letter-spacing:.1em;color:var(--accent);text-transform:uppercase}
h1{margin:0;font-family:ui-rounded,"SF Pro Rounded",-apple-system,"PingFang SC",sans-serif;font-size:36px;line-height:1.22;letter-spacing:-.01em;font-weight:700}
.lede{margin:18px 0 0;font-size:16.5px;line-height:1.78;color:var(--ink-2);max-width:64ch}
.wave{color:var(--accent);fill:var(--accent);flex:none;opacity:.9}
.meta{display:flex;flex-wrap:wrap;gap:8px;margin-top:24px}
.chip{display:inline-flex;align-items:center;gap:5px;border-radius:999px;background:var(--surface-2);border:1px solid var(--line);padding:4px 11px;font-size:12px;font-weight:600;color:var(--ink-2);line-height:1.5}
.chip.accent{background:var(--accent-soft);border-color:transparent;color:var(--accent)}
.grid{display:grid;grid-template-columns:minmax(0,1.55fr) minmax(0,1fr);gap:18px;margin-top:18px;align-items:start}
.col{display:flex;flex-direction:column;gap:18px;min-width:0}
.card{background:var(--surface);border:1px solid var(--line);border-radius:var(--radius);padding:24px 26px;box-shadow:var(--shadow);min-width:0}
.card h2{margin:0 0 14px;font-size:18px;font-weight:700;letter-spacing:-.01em}
.actions{margin-top:18px}
.section-head{display:flex;justify-content:space-between;align-items:flex-end;gap:18px;flex-wrap:wrap;margin-bottom:8px}
.section-head h2{margin:0}
.progress-wrap{display:flex;align-items:center;gap:10px;font-size:12px;font-weight:600;color:var(--ink-3)}
.progress{width:104px;height:6px;border-radius:99px;background:var(--surface-2);border:1px solid var(--line);overflow:hidden}
.progress span{display:block;height:100%;background:var(--accent);border-radius:99px;transition:width .2s ease}
.task-list{list-style:none;margin:8px 0 0;padding:0;display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:4px 24px}
.task label{display:flex;gap:11px;align-items:flex-start;padding:10px 0;cursor:pointer;min-height:40px}
.task input{position:absolute;opacity:0;width:1px;height:1px}
.task .box{flex:none;width:19px;height:19px;margin-top:2px;border-radius:50%;border:1.7px solid var(--ink-3);display:inline-grid;place-items:center;transition:all .15s ease;background:var(--surface)}
.task input:focus-visible + .box{outline:2px solid var(--accent);outline-offset:3px}
.task input:checked + .box{background:var(--accent);border-color:var(--accent)}
.task input:checked + .box::after{content:"";width:9px;height:5px;border-left:2px solid var(--on-accent);border-bottom:2px solid var(--on-accent);transform:rotate(-45deg) translate(1px,-1px)}
.task-body{display:flex;flex-direction:column;gap:5px;min-width:0}
.task-text{font-size:14.5px;font-weight:500;line-height:1.55;overflow-wrap:anywhere}
.task.done .task-text{color:var(--ink-3);text-decoration:line-through;text-decoration-thickness:1px}
.chips{display:flex;flex-wrap:wrap;gap:6px}
.chips .chip{font-size:11.5px;padding:2px 9px}
.highlights{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:12px}
.highlights li{display:flex;gap:11px;align-items:flex-start;line-height:1.65}
.dot{flex:none;width:7px;height:7px;border-radius:50%;background:var(--accent);margin-top:8px}
.timeline{list-style:none;margin:0;padding:0;position:relative}
.timeline::before{content:"";position:absolute;left:5px;top:9px;bottom:12px;width:1.5px;background:var(--line)}
.topic{position:relative;padding:0 0 20px 26px}
.topic:last-child{padding-bottom:0}
.topic::before{content:"";position:absolute;left:0;top:7px;width:11px;height:11px;border-radius:50%;background:var(--surface);border:2px solid var(--accent)}
.topic-head{display:flex;align-items:baseline;gap:8px;flex-wrap:wrap}
.topic h3{margin:0;font-size:15px;font-weight:650;line-height:1.5}
.ts{font-family:ui-monospace,"SF Mono",Menlo,monospace;font-size:11.5px;font-weight:600;color:var(--accent);background:var(--accent-soft);border-radius:6px;padding:1px 6px;white-space:nowrap}
.points{margin:6px 0 0;padding-left:18px;color:var(--ink-2);font-size:14px;line-height:1.7}
.points li+li{margin-top:4px}
.decisions{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:10px}
.decisions li{display:flex;gap:10px;align-items:flex-start;line-height:1.65}
.check{flex:none;width:19px;height:19px;border-radius:50%;background:var(--accent-soft);color:var(--accent);display:inline-grid;place-items:center;font-size:11px;font-weight:800;margin-top:3px}
.bars{display:flex;flex-direction:column;gap:11px}
.bar-row{display:grid;grid-template-columns:minmax(56px,96px) 1fr 22px;gap:10px;align-items:center;font-size:12.5px}
.bar-label{color:var(--ink-2);font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.bar-track{height:8px;background:var(--surface-2);border-radius:99px;overflow:hidden}
.bar-fill{display:block;height:100%;background:var(--accent);border-radius:99px;opacity:.88}
.bar-value{text-align:right;font-family:ui-monospace,"SF Mono",Menlo,monospace;font-weight:600;color:var(--ink-3)}
figure{margin:0 0 14px;padding-left:16px;border-left:3px solid var(--accent)}
figure:last-child{margin-bottom:0}
blockquote{margin:0;font-size:14.5px;line-height:1.7;color:var(--ink)}
figcaption,cite{display:block;margin-top:4px;font-style:normal;font-family:ui-monospace,"SF Mono",Menlo,monospace;font-size:11.5px;color:var(--ink-3)}
.note{background:var(--surface-2);box-shadow:none}
.note p{margin:0;color:var(--ink-2);font-size:14px;line-height:1.7}
.foot{margin-top:28px;color:var(--ink-3);font-size:12px;line-height:1.7;display:flex;flex-direction:column;gap:4px}
.foot strong{color:var(--ink-2);font-weight:600}
@media (max-width:820px){.grid{grid-template-columns:1fr}.task-list{grid-template-columns:1fr}.hero{padding:28px 24px}.hero-top{flex-direction:column}.wave{order:-1}.wrap{padding:24px 16px 48px}h1{font-size:29px}}
@media (prefers-reduced-motion:reduce){*{transition:none!important;scroll-behavior:auto!important}}
@media print{body{background:#fff}.print-btn{display:none}.hero,.card{box-shadow:none;break-inside:avoid}.grid{display:block}.col+.col{margin-top:16px}.wrap{max-width:none;padding:0}}
</style>
</head>
<body>
<div class="wrap">
  <div class="topbar">
    <span class="brand"><span class="brand-mark" aria-hidden="true"><svg width="16" height="16" viewBox="0 0 16 16" fill="none"><path d="M2.5 8.5c1.3 0 1.3-3 2.6-3s1.3 5 2.6 5 1.3-6 2.6-6 1.3 7 2.6 7 1.3-3 2.1-3" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg></span>声笺 SONORA</span>
    <button class="print-btn" type="button" onclick="window.print()">打印 / 存为 PDF</button>
  </div>
  <header class="hero">
    <div class="hero-top">
      <div>
        <p class="eyebrow">AI 纪要 · {{TEMPLATE}}</p>
        <h1>{{TITLE}}</h1>
      </div>
      {{WAVE}}
    </div>
    {{SUMMARY}}
    <div class="meta">{{META}}</div>
  </header>
  {{ACTIONS}}
  <div class="grid">
    <div class="col">{{HIGHLIGHTS}}{{TOPICS}}{{QUOTES}}</div>
    <div class="col">{{DECISIONS}}{{CHART}}{{NOTE}}</div>
  </div>
  <footer class="foot">
    <span><strong>由 {{AGENT}} 整理</strong> · {{GENERATED_AT}} · {{TEMPLATE}}</span>
    <span>AI 整理可能有误，请核对关键数字、姓名与承诺。原始音频与完整转写保留在声笺 Sonora 中。</span>
  </footer>
</div>
<script>
(function(){
  var checks = Array.prototype.slice.call(document.querySelectorAll('.task-check'));
  if (!checks.length) return;
  function update(){
    var done = checks.filter(function(c){ return c.checked; }).length;
    var total = checks.length;
    checks.forEach(function(c){ c.closest('.task').classList.toggle('done', c.checked); });
    var count = document.getElementById('action-count');
    var bar = document.getElementById('action-bar');
    if (count) count.textContent = done + ' / ' + total + ' 已完成';
    if (bar) bar.style.width = (total ? Math.round(done / total * 100) : 0) + '%';
  }
  checks.forEach(function(c){ c.addEventListener('change', update); });
  update();
})();
</script>
</body>
</html>
"#;

pub fn render_html(doc: &MinutesDocument, meta: &ExportMeta<'_>) -> String {
    let title = if doc.title.trim().is_empty() {
        "未命名纪要"
    } else {
        doc.title.trim()
    };
    let template = template_name(&doc.template_id);
    let mut meta_chips = String::new();
    meta_chips.push_str(&format!(
        r#"<span class="chip">{}</span>"#,
        escape_html(meta.source_label)
    ));
    meta_chips.push_str(&format!(
        r#"<span class="chip">{}</span>"#,
        escape_html(&format_duration(meta.duration_ms))
    ));
    meta_chips.push_str(&format!(
        r#"<span class="chip">{}</span>"#,
        escape_html(&format_local_datetime(meta.created_at))
    ));
    if !doc.action_items.is_empty() {
        meta_chips.push_str(&format!(
            r#"<span class="chip accent">{} 项行动</span>"#,
            doc.action_items.len()
        ));
    }
    if !doc.topics.is_empty() {
        meta_chips.push_str(&format!(
            r#"<span class="chip accent">{} 个议题</span>"#,
            doc.topics.len()
        ));
    }
    let summary_html = if doc.summary.trim().is_empty() {
        String::new()
    } else {
        format!(
            r#"<p class="lede">{}</p>"#,
            escape_multiline(doc.summary.trim())
        )
    };
    let generated_at = format_local_datetime(&doc.generated_at);
    let now = now_local();
    HTML_TEMPLATE
        .replace("{{TITLE}}", &escape_html(title))
        .replace("{{TEMPLATE}}", &escape_html(template))
        .replace("{{WAVE}}", &wave_ribbon_svg())
        .replace("{{SUMMARY}}", &summary_html)
        .replace("{{META}}", &meta_chips)
        .replace("{{ACTIONS}}", &render_actions(doc))
        .replace("{{HIGHLIGHTS}}", &render_highlights(doc))
        .replace("{{TOPICS}}", &render_topics(doc))
        .replace("{{QUOTES}}", &render_quotes(doc))
        .replace("{{DECISIONS}}", &render_decisions(doc))
        .replace("{{CHART}}", &render_chart(doc))
        .replace("{{NOTE}}", &render_note(doc))
        .replace("{{AGENT}}", &escape_html(&doc.generated_by))
        .replace(
            "{{GENERATED_AT}}",
            &escape_html(&if generated_at.is_empty() {
                now
            } else {
                generated_at
            }),
        )
}

pub fn write_export(path: &Path, content: &str) -> AppResult<()> {
    write_export_bytes(path, content.as_bytes())
}

pub fn write_export_bytes(path: &Path, content: &[u8]) -> AppResult<()> {
    use std::io::Write;
    let parent = path
        .parent()
        .filter(|parent| !parent.as_os_str().is_empty())
        .unwrap_or_else(|| Path::new("."));
    fs::create_dir_all(parent).map_err(|e| format!("无法创建导出目录：{e}"))?;
    let mut file =
        tempfile::NamedTempFile::new_in(parent).map_err(|e| format!("无法创建导出文件：{e}"))?;
    file.write_all(content)
        .map_err(|e| format!("写入导出文件失败：{e}"))?;
    file.persist(path)
        .map_err(|e| format!("保存导出文件失败：{e}"))?;
    Ok(())
}

pub fn sanitize_filename(title: &str) -> String {
    let cleaned: String = title
        .chars()
        .map(|c| match c {
            '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|' | '\n' | '\r' | '\t' => ' ',
            _ => c,
        })
        .collect();
    let collapsed = cleaned.split_whitespace().collect::<Vec<_>>().join(" ");
    let trimmed = collapsed.trim_matches(['.', ' ']);
    let text = if trimmed.is_empty() {
        "声笺纪要"
    } else {
        trimmed
    };
    text.chars().take(60).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn doc() -> MinutesDocument {
        crate::minutes::parse_minutes(
            r##"{
              "title": "Q3 <路线图> 评审 & 对齐",
              "summary": "团队对齐了范围。\n第二行需要保留换行。",
              "highlights": ["搜索改版九月上线", "<script>alert(1)</script>"],
              "decisions": ["先发布搜索改版"],
              "action_items": [
                {"task": "确认灰度名单", "owner": "小林", "due": "周五"},
                {"task": "补齐监控看板", "owner": "", "due": ""}
              ],
              "topics": [
                {"title": "搜索改版", "timestamp": "00:12", "points": ["九月发布", "先灰度 10%"]},
                {"title": "推荐系统", "timestamp": "08:30", "points": ["排期待确认"]}
              ],
              "quotes": [{"text": "先把搜索改版发出去。", "timestamp": "01:05"}],
              "closing_note": "推荐系统排期待确认"
            }"##,
            "meeting",
            "DeepSeek · deepseek-chat",
            "fallback",
        )
    }

    #[test]
    fn escapes_user_content_and_renders_all_sections() {
        let doc = doc();
        let meta = ExportMeta {
            source_label: "腾讯会议",
            duration_ms: 2_712_000,
            created_at: "2026-12-15T06:30:00.000Z",
        };
        let html = render_html(&doc, &meta);
        assert!(html.contains("Q3 &lt;路线图&gt; 评审 &amp; 对齐"));
        assert!(!html.contains("<script>alert(1)</script>"));
        assert!(html.contains("&lt;script&gt;alert(1)&lt;/script&gt;"));
        assert!(html.contains("45 分 12 秒"));
        assert!(html.contains("腾讯会议"));
        assert!(html.contains("id=\"actions-title\""));
        assert!(html.contains("确认灰度名单"));
        assert!(html.contains("负责人 · 小林"));
        assert!(html.contains("class=\"bars\""));
        assert!(html.contains("先把搜索改版发出去。"));
        assert!(!html.contains("<script>alert(1)</script>"));
        assert!(!html.contains("{{TITLE}}"));
        assert!(!html.contains("{{ACTIONS}}"));
    }

    #[test]
    fn omits_empty_sections() {
        let doc = crate::minutes::parse_minutes(
            r#"{"title":"简短记录","summary":"只有摘要。"}"#,
            "memo",
            "Agent",
            "fallback",
        );
        let meta = ExportMeta {
            source_label: "现场录音",
            duration_ms: 61_000,
            created_at: "2026-12-15T06:30:00.000Z",
        };
        let html = render_html(&doc, &meta);
        assert!(!html.contains("行动项"));
        assert!(!html.contains("议题与展开"));
        assert!(html.contains("只有摘要。"));
        assert!(html.contains("1 分 01 秒"));
    }

    #[test]
    #[ignore]
    fn write_sample_export() {
        let doc = doc();
        let meta = ExportMeta {
            source_label: "腾讯会议",
            duration_ms: 2_712_000,
            created_at: "2026-12-15T06:30:00.000Z",
        };
        let html = render_html(&doc, &meta);
        let path = std::env::var("SONORA_EXPORT_SAMPLE").expect("SONORA_EXPORT_SAMPLE not set");
        write_export(Path::new(&path), &html).expect("write sample export");
        println!("wrote {} bytes to {path}", html.len());
    }

    #[test]
    fn sanitizes_export_filenames() {
        assert_eq!(sanitize_filename("  Q3/路线图:评审?  "), "Q3 路线图 评审");
        assert_eq!(sanitize_filename("..."), "声笺纪要");
        assert!(sanitize_filename(&"长".repeat(100)).chars().count() <= 60);
    }
}
