import { ChevronRight, FileText, Mic, Settings, ShieldCheck } from "lucide-react";
import { useApp } from "../app-context";
import { getShortcut } from "../lib/shortcuts";
import { isTauri } from "../lib/bridge";
import { BrandMark, Kbd } from "./ui";

export default function Sidebar() {
  const { bootstrap, recordings, view, openRecorder, openSettings, navigateHome } = useApp();
  if (!bootstrap) return null;
  const settings = bootstrap.settings;
  const newShortcut = getShortcut(settings.shortcuts, "app.newRecording");
  const onHome = view.name === "home" || view.name === "detail";
  const onSettings = view.name === "settings";

  return (
    <aside className="sidebar" aria-label="主导航">
      <div className="sidebar-drag" data-tauri-drag-region />
      <div className="sidebar-brand" data-tauri-drag-region>
        <BrandMark size={30} />
        <span className="brand-text" data-tauri-drag-region>
          <span className="brand-name">声笺</span>
          <span className="brand-latin">SONORA</span>
        </span>
      </div>

      <div className="sidebar-cta-wrap">
        <button type="button" className="new-recording-btn" onClick={() => openRecorder()} aria-label={`新录音${newShortcut ? `，快捷键 ${newShortcut}` : ""}`}>
          <span className="new-recording-icon" aria-hidden="true"><Mic size={16} strokeWidth={2.1} /></span>
          <span className="new-recording-label">新录音</span>
          <Kbd accelerator={newShortcut} className="new-recording-kbd" />
        </button>
      </div>

      <nav className="sidebar-nav" aria-label="视图">
        <p className="sidebar-section-label">工作台</p>
        <button
          type="button"
          className={`sidebar-item${onHome ? " is-active" : ""}`}
          aria-current={onHome ? "page" : undefined}
          onClick={navigateHome}
        >
          <FileText size={16} strokeWidth={1.9} aria-hidden="true" />
          <span>纪要</span>
          {recordings.length > 0 ? <span className="sidebar-count">{recordings.length}</span> : null}
        </button>
        <button
          type="button"
          className={`sidebar-item${onSettings ? " is-active" : ""}`}
          aria-current={onSettings ? "page" : undefined}
          onClick={() => openSettings()}
        >
          <Settings size={16} strokeWidth={1.9} aria-hidden="true" />
          <span>设置</span>
        </button>
      </nav>

      <div className="sidebar-spacer" />

      <div className="sidebar-footer">
        <div className="sidebar-privacy">
          <span className="privacy-icon" aria-hidden="true"><ShieldCheck size={15} strokeWidth={2} /></span>
          <div>
            <strong>本机优先</strong>
            <span>音频与转写保存在这台 Mac</span>
          </div>
        </div>
        <button type="button" className="sidebar-agent" onClick={() => openSettings("agent")} aria-label={`Agent 状态：${bootstrap.agentSummary}。打开 Agent 设置`}>
          <span className={`status-dot${bootstrap.agentConfigured ? " is-ok" : " is-warn"}`} aria-hidden="true" />
          <span className="sidebar-agent-text">
            <strong>{bootstrap.agentConfigured ? bootstrap.agentSummary : "尚未连接 Agent"}</strong>
            <span>{bootstrap.agentConfigured ? "转写后自动生成纪要" : "点击连接平台或本地模型"}</span>
          </span>
          <ChevronRight size={14} className="sidebar-agent-chevron" aria-hidden="true" />
        </button>
        {!isTauri ? <p className="demo-note">浏览器演示 · 数据仅保存在本次会话</p> : null}
      </div>
    </aside>
  );
}
