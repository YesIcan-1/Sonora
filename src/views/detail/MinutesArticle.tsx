import { Copy } from "lucide-react";
import { useRef } from "react";
import { useApp } from "../../app-context";
import { api, errorMessage } from "../../lib/bridge";
import type { MinutesDocument } from "../../lib/types";

function sentences(items: string[]): string {
  return items
    .map((item) => item.trim())
    .filter(Boolean)
    .map((item) => /[。！？!?；;.]$/u.test(item) ? item : `${item}。`)
    .join("");
}

function Paragraphs({ text }: { text?: string | null }) {
  return text?.split(/\n+/).map((line) => line.trim()).filter(Boolean)
    .map((line, index) => <p key={index}>{line}</p>);
}

export default function MinutesArticle({ doc, title }: { doc: MinutesDocument; title: string }) {
  const article = useRef<HTMLElement>(null);
  const { toast } = useApp();
  const topics = doc.topics.filter((topic) => topic.discussion?.trim() || topic.points.some((point) => point.trim()));
  const sections: { title: string; content: React.ReactNode }[] = [];
  if (topics.length) {
    sections.push({
      title: doc.templateId === "meeting" ? "讨论情况" : "主要内容",
      content: topics.map((topic, index) => (
        <div key={index}>
          <h4 style={{ fontSize: "12pt", margin: "0 0 6pt" }}>{index + 1}. {topic.title}</h4>
          <Paragraphs text={topic.discussion?.trim() || sentences(topic.points)} />
        </div>
      )),
    });
  } else if (doc.highlights.length) {
    sections.push({ title: "主要内容", content: <Paragraphs text={sentences(doc.highlights)} /> });
  }
  if (doc.decisions.length) {
    sections.push({ title: "会议结论", content: <Paragraphs text={sentences(doc.decisions)} /> });
  }
  if (doc.actionItems.length) {
    sections.push({
      title: "后续安排",
      content: doc.actionItems.map((item, index) => {
        const details = [item.owner && `负责人为${item.owner}`, item.due && `完成时限为${item.due}`].filter(Boolean).join("，");
        return <p key={item.id || index}>{sentences([item.task, details])}</p>;
      }),
    });
  }
  if (doc.quotes.length) {
    sections.push({
      title: "重要发言",
      content: doc.quotes.map((quote, index) => <p key={index}>“{quote.text}”</p>),
    });
  }
  if (!doc.rawFallback && doc.closingNote?.trim()) {
    sections.push({ title: "待确认事项", content: <Paragraphs text={doc.closingNote} /> });
  }

  const copyArticle = async () => {
    if (!article.current) return;
    const text = [...article.current.querySelectorAll("h2, h3, h4, p")]
      .map((block) => block.textContent?.trim())
      .filter(Boolean)
      .join("\n\n");
    try {
      await api.copyRichText(article.current.outerHTML, text);
      toast("已复制纪要正文，可粘贴到 Word", "success");
    } catch (err) {
      toast(errorMessage(err), "error");
    }
  };

  return (
    <section className="minutes-detail">
      <div className="minutes-detail-toolbar">
        <button type="button" className="btn btn-secondary btn-sm" onClick={() => void copyArticle()}>
          <Copy size={14} aria-hidden="true" />复制到 Word
        </button>
      </div>
      <article className="minutes-article" ref={article} style={{ color: "#000", backgroundColor: "#fff", fontSize: "12pt", lineHeight: 1.7 }}>
        <h2 style={{ fontSize: "18pt", fontWeight: 700, textAlign: "center", margin: "0 0 18pt" }}>{title}</h2>
        <Paragraphs text={doc.summary} />
        {sections.map(({ title: heading, content }, index) => (
          <section key={heading}>
            <h3 style={{ fontSize: "14pt", fontWeight: 700, margin: "14pt 0 6pt" }}>
              {"一二三四五"[index]}、{heading}
            </h3>
            {content}
          </section>
        ))}
      </article>
    </section>
  );
}
