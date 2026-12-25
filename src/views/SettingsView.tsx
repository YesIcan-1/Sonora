import {
  AlertTriangle,
  CheckCircle2,
  Cloud,
  Cpu,
  Download,
  FolderOpen,
  Info,
  KeyRound,
  Keyboard,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  Terminal,
  Trash2,
  X,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useApp, type SettingsTab } from "../app-context";
import { ShortcutRecorder } from "../components/ShortcutRecorder";
import { BrandMark, Field, Kbd, SegmentedControl, Spinner, Switch } from "../components/ui";
import { api, errorMessage, isTauri } from "../lib/bridge";
import { formatByteSize, SOURCE_LABEL } from "../lib/format";
import {
  getShortcut,
  normalizeShortcuts,
  setShortcut,
  SHORTCUT_ACTIONS,
  shortcutMeta,
  type ShortcutId,
} from "../lib/shortcuts";
import type {
  AgentConfig,
  AgentPreset,
  AppSettings,
  Bootstrap,
  ModelInfo,
  ModelProgress,
  SavePreferencesPayload,
  StorageUsage,
  TranscriptionConfig,
  TranscriptionEngineKind,
} from "../lib/types";

const TABS = [
  { value: "agent" as const, label: "Agent 与纪要", icon: Sparkles },
  { value: "transcription" as const, label: "本地转写", icon: Cpu },
  { value: "shortcuts" as const, label: "快捷键", icon: Keyboard },
  { value: "general" as const, label: "通用", icon: SlidersHorizontal },
];

const STT_PRESET_DEFAULT_KEY = "openai_whisper";
const KEY_MASK = "********";

function useSavedKey(providerId: string, savedProviderId: string, saved: boolean, cloud: boolean) {
  const [checked, setChecked] = useState<{ providerId: string; saved: boolean } | null>(null);
  useEffect(() => {
    if (providerId === savedProviderId) return;
    let cancelled = false;
    setChecked(null);
    void api.hasSavedKey(providerId, cloud).then((hasKey) => {
      if (!cancelled) setChecked({ providerId, saved: hasKey });
    }).catch(() => {});
    return () => { cancelled = true; };
  }, [providerId, savedProviderId, cloud]);
  return providerId === savedProviderId ? saved : checked?.providerId === providerId && checked.saved;
}

export default function SettingsView({ initialTab }: { initialTab: SettingsTab }) {
  const { bootstrap } = useApp();
  const [tab, setTab] = useState<SettingsTab>(initialTab);
  useEffect(() => {
    setTab(initialTab);
  }, [initialTab]);
  if (!bootstrap) return null;

  return (
    <div className="view settings-view">
      <header className="settings-header" data-tauri-drag-region>
        <div data-tauri-drag-region>
          <h1 data-tauri-drag-region>设置</h1>
        </div>
      </header>
      <div className="settings-tabs-row">
        <SegmentedControl
          ariaLabel="设置分区"
          value={tab}
          onChange={(next) => setTab(next as SettingsTab)}
          options={TABS}
        />
      </div>
      <div className="settings-body">
        {tab === "agent" ? <AgentPanel bootstrap={bootstrap} /> : null}
        {tab === "transcription" ? <TranscriptionPanel bootstrap={bootstrap} /> : null}
        {tab === "shortcuts" ? <ShortcutsPanel bootstrap={bootstrap} /> : null}
        {tab === "general" ? <GeneralPanel bootstrap={bootstrap} /> : null}
      </div>
    </div>
  );
}

function agentConfigFromPreset(preset: AgentPreset): AgentConfig {
  return {
    providerId: preset.id,
    kind: preset.kind,
    displayName: preset.name,
    baseUrl: preset.baseUrl,
    model: preset.model,
    cliCommand: preset.cliCommand,
    requiresKey: preset.requiresKey,
  };
}

function AgentPanel({ bootstrap }: { bootstrap: Bootstrap }) {
  const { applyBootstrap, toast } = useApp();
  const presets = bootstrap.agentPresets;
  const groups = useMemo(() => {
    const map = new Map<string, AgentPreset[]>();
    presets.forEach((preset) => {
      if (!map.has(preset.group)) map.set(preset.group, []);
      map.get(preset.group)!.push(preset);
    });
    return Array.from(map.entries());
  }, [presets]);

  const [agent, setAgent] = useState<AgentConfig>({ ...bootstrap.settings.agent });
  const [autoSummarize, setAutoSummarize] = useState(bootstrap.settings.autoSummarize);
  const [defaultTemplate, setDefaultTemplate] = useState(bootstrap.settings.defaultTemplate);
  const [apiKey, setApiKey] = useState("");
  const [clearKey, setClearKey] = useState(false);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<{ ok: boolean; message: string } | null>(null);
  const [fetchingModels, setFetchingModels] = useState(false);
  const [models, setModels] = useState<string[]>([]);
  const [modelError, setModelError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const preset = presets.find((p) => p.id === agent.providerId);
  const savedProviderId = bootstrap.settings.agent.providerId;
  const hasStoredKey = useSavedKey(agent.providerId, savedProviderId, bootstrap.secrets.agent, false);
  const isCli = agent.kind === "cli";

  const selectPreset = (next: AgentPreset) => {
    if (next.id === agent.providerId) return;
    setAgent(agentConfigFromPreset(next));
    setApiKey("");
    setClearKey(false);
    setTestResult(null);
    setModels([]);
    setModelError(null);
    setError(null);
  };

  const updateAgent = (patch: Partial<AgentConfig>) => {
    setAgent((prev) => ({ ...prev, ...patch }));
    setTestResult(null);
    setError(null);
  };

  const handleTest = async () => {
    if (testing) return;
    setTesting(true);
    setTestResult(null);
    setError(null);
    try {
      const result = await api.testAgent(agent, apiKey.trim() || null);
      setTestResult({ ok: result.ok, message: result.ok ? `${result.message}（${result.latencyMs} ms）` : result.message });
    } catch (err) {
      setTestResult({ ok: false, message: errorMessage(err) });
    } finally {
      setTesting(false);
    }
  };

  const handleFetchModels = async () => {
    if (fetchingModels) return;
    setFetchingModels(true);
    setModelError(null);
    try {
      const list = await api.listAgentModels(agent, apiKey.trim() || null);
      setModels(list);
      if (list.length && !list.includes(agent.model)) {
        // Keep a user-typed model, but surface fetched options prominently.
      }
    } catch (err) {
      setModelError(errorMessage(err));
      setModels([]);
    } finally {
      setFetchingModels(false);
    }
  };

  const handleSave = async () => {
    if (saving) return;
    setError(null);
    if (isCli && !agent.cliCommand.trim()) {
      setError("请填写命令行 Agent 命令，例如：claude -p --output-format text");
      return;
    }
    if (!isCli) {
      if (!agent.baseUrl.trim()) {
        setError("请填写接口地址（Base URL）。");
        return;
      }
      if (!agent.model.trim()) {
        setError(preset?.id === "doubao" ? "请填写火山方舟推理接入点 ID（ep-…）。" : "请填写模型名称。");
        return;
      }
    }
    setSaving(true);
    try {
      const next = await api.saveAgentSettings({
        agent: { ...agent, baseUrl: agent.baseUrl.trim(), model: agent.model.trim(), cliCommand: agent.cliCommand.trim() },
        autoSummarize,
        defaultTemplate,
        apiKey: apiKey.trim() || null,
        clearApiKey: clearKey,
      });
      applyBootstrap(next);
      setApiKey("");
      setClearKey(false);
      setTestResult(null);
      toast("Agent 设置已保存", "success");
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="settings-panel">
      <section className="settings-card">
        <div className="settings-card-head">
          <div>
            <h2>纪要 Agent</h2>
            <p>转写完成后，文本会发送给这里选择的平台整理成纪要。音频默认只在本机处理。</p>
          </div>
          <span className={`status-badge tone-${bootstrap.agentConfigured ? "accent" : "neutral"}`}>
            {bootstrap.agentConfigured ? <CheckCircle2 size={11} aria-hidden="true" /> : <Info size={11} aria-hidden="true" />}
            {bootstrap.agentConfigured ? bootstrap.agentSummary : "尚未连接"}
          </span>
        </div>

        <div className="preset-groups" role="group" aria-label="选择 Agent 平台">
          {groups.map(([groupName, items]) => (
            <div key={groupName} className="preset-group">
              <span className="preset-group-label">{groupName}</span>
              <div className="preset-pills">
                {items.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    className={`preset-pill${agent.providerId === item.id ? " is-selected" : ""}`}
                    aria-pressed={agent.providerId === item.id}
                    onClick={() => selectPreset(item)}
                  >
                    {item.kind === "cli" ? <Terminal size={13} aria-hidden="true" /> : item.kind === "anthropic" || item.kind === "gemini" ? <Sparkles size={13} aria-hidden="true" /> : <Cloud size={13} aria-hidden="true" />}
                    {item.name}
                  </button>
                ))}
              </div>
            </div>
          ))}
        </div>
        {preset ? <p className="preset-description">{preset.description}</p> : null}

        <div className="settings-form-grid">
          {!isCli ? (
            <>
              <Field
                label="接口地址（Base URL）"
                htmlFor="agent-base-url"
                hint={
                  agent.kind === "anthropic"
                    ? "默认 https://api.anthropic.com，会自动拼接 /v1/messages。"
                    : agent.kind === "gemini"
                      ? "默认以 /v1beta 结尾，会自动拼接 /models/{model}:generateContent。"
                      : "兼容 Chat Completions 的接口地址，一般以 /v1 结尾。"
                }
              >
                <input
                  id="agent-base-url"
                  className="text-input is-mono"
                  value={agent.baseUrl}
                  onChange={(e) => updateAgent({ baseUrl: e.target.value })}
                  placeholder={preset?.baseUrl || "https://…"}
                  spellCheck={false}
                  autoCapitalize="off"
                  autoCorrect="off"
                />
              </Field>

              <Field
                label="模型"
                htmlFor="agent-model"
                hint={
                  models.length > 0
                    ? `已获取 ${models.length} 个模型，可从输入框的候选列表中选择，也可以直接填写。`
                    : preset?.id === "doubao"
                      ? "火山方舟使用推理接入点 ID 作为模型名。"
                      : "填写平台文档中的模型 ID；不同平台的计费与能力不同。"
                }
              >
                <div className="input-with-action">
                  <input
                    id="agent-model"
                    className="text-input is-mono"
                    list="sonora-agent-models"
                    value={agent.model}
                    onChange={(e) => updateAgent({ model: e.target.value })}
                    placeholder={preset?.modelPlaceholder || "填写模型名称"}
                    spellCheck={false}
                    autoCapitalize="off"
                    autoCorrect="off"
                  />
                  <datalist id="sonora-agent-models">
                    {models.map((m) => <option key={m} value={m} />)}
                  </datalist>
                  <button type="button" className="btn btn-secondary btn-sm" onClick={() => void handleFetchModels()} disabled={fetchingModels}>
                    {fetchingModels ? <Spinner size={13} /> : <RefreshCw size={13} aria-hidden="true" />}
                    {fetchingModels ? "获取中…" : "获取模型"}
                  </button>
                </div>
                {modelError ? <p className="field-error" role="alert">{modelError}</p> : null}
              </Field>
            </>
          ) : (
            <Field
              label="命令"
              htmlFor="agent-cli-command"
              hint={
                <>
                  未包含 <code>{"{prompt}"}</code> 时，完整提示词通过标准输入传入；包含时会替换为参数。命令在本机运行，转写文本不会发给第三方平台。
                </>
              }
            >
              <div className="input-with-action">
                <input
                  id="agent-cli-command"
                  className="text-input is-mono"
                  value={agent.cliCommand}
                  onChange={(e) => updateAgent({ cliCommand: e.target.value })}
                  placeholder="claude -p --output-format text"
                  spellCheck={false}
                  autoCapitalize="off"
                  autoCorrect="off"
                />
              </div>
              <div className="example-chips" aria-label="命令示例">
                <button type="button" className="example-chip" onClick={() => updateAgent({ cliCommand: "claude -p --output-format text" })}>Claude Code</button>
                <button type="button" className="example-chip" onClick={() => updateAgent({ cliCommand: "opencode run {prompt}" })}>OpenCode</button>
              </div>
            </Field>
          )}

          {!isCli ? (
            <Field
              label="API Key"
              htmlFor="agent-api-key"
              optional={!agent.requiresKey}
              hint={
                <>
                  优先保存在系统钥匙串。星号表示已配置，输入新值可替换
                  {preset?.envVar ? <>；也可以设置环境变量 <code>{preset.envVar}</code></> : null}。
                  {!agent.requiresKey ? " 本地或自建服务可留空。" : ""}
                </>
              }
            >
              <div className="input-with-action">
                <div className="input-icon-wrap">
                  <KeyRound size={14} aria-hidden="true" />
                  <input
                    id="agent-api-key"
                    className="text-input has-icon"
                    type="password"
                    value={apiKey}
                    onChange={(e) => { setApiKey(e.target.value); setClearKey(false); setTestResult(null); setError(null); }}
                    placeholder={hasStoredKey && !clearKey ? KEY_MASK : ""}
                    autoComplete="new-password"
                    spellCheck={false}
                  />
                </div>
                {hasStoredKey && !clearKey ? (
                  <button type="button" className="text-btn is-danger" onClick={() => { setClearKey(true); setApiKey(""); }}>
                    清除已保存的 Key
                  </button>
                ) : null}
                {clearKey ? (
                  <button type="button" className="text-btn" onClick={() => setClearKey(false)}>撤销清除</button>
                ) : null}
              </div>
              {clearKey ? <p className="field-hint is-warning">保存后会删除钥匙串中已保存的 Key。</p> : null}
            </Field>
          ) : null}
        </div>

        <div className="test-row">
          <button type="button" className="btn btn-secondary" onClick={() => void handleTest()} disabled={testing}>
            {testing ? <Spinner size={14} /> : <Sparkles size={14} aria-hidden="true" />}
            {testing ? "正在测试…" : "测试连接"}
          </button>
          <span className="test-row-hint">使用当前填写的地址、模型与 Key 发送一条很小的测试请求，不会保存设置。</span>
        </div>
        {testResult ? (
          <div className={`test-result ${testResult.ok ? "is-ok" : "is-error"}`} role={testResult.ok ? "status" : "alert"}>
            {testResult.ok ? <CheckCircle2 size={15} aria-hidden="true" /> : <AlertTriangle size={15} aria-hidden="true" />}
            <span>{testResult.message}</span>
          </div>
        ) : null}

        <div className="settings-subsection">
          <h3>生成方式</h3>
          <Switch
            checked={autoSummarize}
            onChange={setAutoSummarize}
            label="转写完成后自动生成纪要"
            description="关闭后，录音只生成本地转写稿，需要在详情页手动点击「生成纪要」。"
          />
          <Field label="默认纪要风格" htmlFor="agent-default-template" hint="开始生成前可以在详情页切换风格；切换后会重新整理。">
            <select
              id="agent-default-template"
              className="select-input"
              value={defaultTemplate}
              onChange={(e) => setDefaultTemplate(e.target.value)}
            >
              {bootstrap.templates.map((t) => <option key={t.id} value={t.id}>{t.name} — {t.description}</option>)}
            </select>
          </Field>
        </div>

        {error ? <div className="inline-callout is-error" role="alert"><AlertTriangle size={15} aria-hidden="true" /><p>{error}</p></div> : null}

        <div className="settings-actions">
          <button type="button" className="btn btn-primary" onClick={() => void handleSave()} disabled={saving}>
            {saving ? <Spinner size={14} /> : null}
            {saving ? "保存中…" : "保存 Agent 设置"}
          </button>
          <span className="settings-actions-note">
            {bootstrap.agentConfigured
              ? `当前使用：${bootstrap.agentSummary}`
              : "保存并填写 Key 后即可自动生成纪要。"}
          </span>
        </div>
      </section>
    </div>
  );
}

function mergeModelProgress(prev: Record<string, ModelProgress>, next: ModelProgress): Record<string, ModelProgress> {
  return { ...prev, [next.modelId]: next };
}

function TranscriptionPanel({ bootstrap }: { bootstrap: Bootstrap }) {
  const { applyBootstrap, refreshBootstrap, toast, confirm } = useApp();
  const [draft, setDraft] = useState<TranscriptionConfig>({ ...bootstrap.settings.transcription });
  const [cloudKey, setCloudKey] = useState("");
  const [clearCloudKey, setClearCloudKey] = useState(false);
  const [progress, setProgress] = useState<Record<string, ModelProgress>>({});
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const browsingRef = useRef(false);

  const engine = draft.engine;
  const customActive = draft.customModelPath.trim().length > 0;

  useEffect(() => {
    let cancelled = false;
    let unlisten: (() => void) | null = null;
    void api
      .subscribe("model:progress", (p) => {
        if (cancelled) return;
        setProgress((prev) => mergeModelProgress(prev, p));
        if (p.status === "done") {
          toast(`${p.message ?? "模型下载完成"}`, "success");
          void refreshBootstrap();
        } else if (p.status === "error") {
          toast(p.message ?? "模型下载失败", "error");
          void refreshBootstrap();
        } else if (p.status === "cancelled") {
          void refreshBootstrap();
        }
      })
      .then((fn) => {
        if (cancelled) fn();
        else unlisten = fn;
      });
    return () => {
      cancelled = true;
      unlisten?.();
    };
  }, [refreshBootstrap, toast]);

  // Keep the draft in sync with engine changes saved elsewhere (e.g. after delete_model refresh).
  useEffect(() => {
    setDraft((prev) => ({ ...prev, engine: bootstrap.settings.transcription.engine }));
  }, [bootstrap.settings.transcription.engine]);

  const sttPreset = bootstrap.sttPresets.find((p) => p.id === draft.cloudProviderId) ?? bootstrap.sttPresets[0];
  const savedSttProvider = bootstrap.settings.transcription.cloudProviderId;
  const hasStoredCloudKey = useSavedKey(draft.cloudProviderId, savedSttProvider, bootstrap.secrets.cloudStt, true);

  const update = (patch: Partial<TranscriptionConfig>) => {
    setDraft((prev) => ({ ...prev, ...patch }));
    setError(null);
  };

  const selectEngine = (next: TranscriptionEngineKind) => {
    update({ engine: next });
  };

  const selectCloudPreset = (id: string) => {
    const preset = bootstrap.sttPresets.find((p) => p.id === id);
    if (!preset) return;
    setDraft((prev) => ({
      ...prev,
      cloudProviderId: preset.id,
      cloudBaseUrl: preset.baseUrl || prev.cloudBaseUrl,
      cloudModel: preset.model || prev.cloudModel,
    }));
    setCloudKey("");
    setClearCloudKey(false);
    setError(null);
  };

  const startDownload = async (model: ModelInfo) => {
    setError(null);
    setProgress((prev) => ({
      ...prev,
      [model.id]: {
        modelId: model.id,
        status: "downloading",
        downloaded: 0,
        total: model.sizeMb * 1024 * 1024,
        percent: 0,
        message: "正在连接模型仓库…",
      },
    }));
    try {
      await api.downloadModel(model.id);
    } catch (err) {
      setProgress((prev) => {
        const next = { ...prev };
        delete next[model.id];
        return next;
      });
      toast(errorMessage(err), "error");
    }
  };

  const cancelDownload = async (modelId: string) => {
    try {
      await api.cancelModelDownload(modelId);
    } catch (err) {
      toast(errorMessage(err), "error");
    }
  };

  const deleteModel = async (model: ModelInfo) => {
    const ok = await confirm({
      title: `删除 ${model.name} 模型？`,
      message: `将从本机删除约 ${model.sizeMb} MB 的模型文件；下次使用需要重新下载。`,
      confirmLabel: "删除模型",
      tone: "danger",
    });
    if (!ok) return;
    try {
      const next = await api.deleteModel(model.id);
      applyBootstrap(next);
      toast(`${model.name} 模型已删除`, "success");
    } catch (err) {
      toast(errorMessage(err), "error");
    }
  };

  const browseCustomModel = async () => {
    if (browsingRef.current) return;
    browsingRef.current = true;
    try {
      const picked = await api.pickModelFile();
      if (picked) update({ customModelPath: picked });
    } catch (err) {
      toast(errorMessage(err), "error");
    } finally {
      browsingRef.current = false;
    }
  };

  const handleSave = async () => {
    if (saving) return;
    setError(null);
    if (engine === "cloud") {
      if (!draft.cloudBaseUrl.trim() || !draft.cloudModel.trim()) {
        setError("云端转写需要填写接口地址与模型名称。");
        return;
      }
    }
    if (draft.customModelPath.trim() && !/\.(bin|gguf)$/i.test(draft.customModelPath.trim())) {
      setError("自定义模型文件需要是 .bin 或 .gguf 文件。");
      return;
    }
    setSaving(true);
    try {
      const next = await api.saveTranscriptionSettings({
        transcription: {
          ...draft,
          customModelPath: draft.customModelPath.trim(),
          cloudBaseUrl: draft.cloudBaseUrl.trim(),
          cloudModel: draft.cloudModel.trim(),
        },
        cloudApiKey: cloudKey.trim() || null,
        clearCloudApiKey: clearCloudKey,
      });
      applyBootstrap(next);
      setCloudKey("");
      setClearCloudKey(false);
      toast("转写设置已保存", "success");
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setSaving(false);
    }
  };

  const savedModelId = bootstrap.settings.transcription.localModelId;
  const savedCustomPath = bootstrap.settings.transcription.customModelPath.trim();
  const savedLocalActive = bootstrap.settings.transcription.engine === "local";

  return (
    <div className="settings-panel">
      <section className="settings-card">
        <div className="settings-card-head">
          <div>
            <h2>转写引擎</h2>
            <p>把音频变成带时间戳的文字。本地模型下载后可离线运行。云端转写会上传音频。</p>
          </div>
          <span className={`status-badge tone-${bootstrap.transcriptionReady ? "accent" : "neutral"}`}>
            {bootstrap.transcriptionReady ? <CheckCircle2 size={11} aria-hidden="true" /> : <Info size={11} aria-hidden="true" />}
            {bootstrap.transcriptionSummary}
          </span>
        </div>

        <SegmentedControl
          ariaLabel="转写引擎"
          value={engine}
          onChange={(value) => selectEngine(value as TranscriptionEngineKind)}
          options={[
            { value: "local", label: "本地转写（推荐）", icon: Cpu },
            { value: "cloud", label: "云端 Whisper API", icon: Cloud },
          ]}
        />

        {engine === "local" ? (
          <>
            <div className="settings-subsection">
              <div className="subsection-head">
                <h3>本地模型</h3>
                <span className="subsection-note">SenseVoice 适合中文录音和实时预览，Whisper 可用于多语言录音。</span>
              </div>
              {customActive ? (
                <div className="inline-callout is-info">
                  <Info size={15} aria-hidden="true" />
                  <p>已设置自定义模型路径，下面目录中的模型不会被使用。保存后会改为加载 {draft.customModelPath.trim().split("/").pop() || "自定义模型"}。</p>
                  <button type="button" className="btn btn-secondary btn-sm" onClick={() => update({ customModelPath: "" })}>改用目录模型</button>
                </div>
              ) : null}
              <div className="model-grid" role="radiogroup" aria-label="本地转写模型">
                {bootstrap.models.map((model) => {
                  const mp = progress[model.id];
                  const downloading = mp?.status === "downloading";
                  const selected = draft.localModelId === model.id;
                  const canDelete = model.installed && !downloading && !(savedLocalActive && savedModelId === model.id && !savedCustomPath);
                  return (
                    <div key={model.id} className={`model-card${selected ? " is-selected" : ""}`}>
                      <button
                        type="button"
                        role="radio"
                        aria-checked={selected}
                        className="model-main"
                        onClick={() => update({ localModelId: model.id })}
                      >
                        <span className={`radio-dot${selected ? " is-selected" : ""}`} aria-hidden="true" />
                        <span className="model-title-row">
                          <strong>{model.name}</strong>
                          <span className="model-badge">{model.badge}</span>
                          {model.installed ? <span className="model-installed"><CheckCircle2 size={11} aria-hidden="true" />已下载</span> : null}
                        </span>
                        <span className="model-desc">{model.description}</span>
                        <span className="model-size">{model.sizeMb} MB · {model.fileName}</span>
                      </button>
                      <div className="model-footer">
                        {downloading ? (
                          <>
                            <div className="model-progress-wrap">
                              <div className="progress-track">
                                <span style={{ width: `${Math.max(4, Math.min(100, Math.round(mp.percent)))}%` }} />
                              </div>
                              <span className="progress-label">
                                {Math.round(mp.percent)}% · {formatByteSize(mp.downloaded)} / {formatByteSize(mp.total)}
                              </span>
                              {mp.message ? <span className="model-progress-msg">{mp.message}</span> : null}
                            </div>
                            <button type="button" className="text-btn is-danger" onClick={() => void cancelDownload(model.id)}>取消下载</button>
                          </>
                        ) : model.installed ? (
                          <>
                            <span className="model-status-ok">{selected && !customActive ? "当前选择" : "可离线使用"}</span>
                            <button
                              type="button"
                              className="icon-btn subtle"
                              aria-label={`删除 ${model.name} 模型`}
                              title={canDelete ? "删除本机模型文件" : "当前使用中的模型不能删除，请先切换并保存"}
                              disabled={!canDelete}
                              onClick={() => void deleteModel(model)}
                            >
                              <Trash2 size={14} />
                            </button>
                          </>
                        ) : (
                          <>
                            <span className="model-status-missing">未下载 · {model.sizeMb} MB</span>
                            <button type="button" className="btn btn-secondary btn-sm" onClick={() => void startDownload(model)} disabled={mp?.status === "downloading"}>
                              <Download size={13} aria-hidden="true" />下载
                            </button>
                          </>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>

            <div className="settings-form-grid">
              <Field
                label="自定义模型文件"
                htmlFor="custom-model-path"
                optional
                hint="选择或填写 whisper.cpp 的 ggml 模型（.bin / .gguf）。留空则使用上面选中的目录模型；填写后优先使用该文件。"
              >
                <div className="input-with-action">
                  <input
                    id="custom-model-path"
                    className="text-input is-mono"
                    value={draft.customModelPath}
                    onChange={(e) => update({ customModelPath: e.target.value })}
                    placeholder="/path/to/ggml-model.bin"
                    spellCheck={false}
                    autoCapitalize="off"
                    autoCorrect="off"
                  />
                  <button type="button" className="btn btn-secondary btn-sm" onClick={() => void browseCustomModel()}>
                    <FolderOpen size={13} aria-hidden="true" />选择文件…
                  </button>
                  {draft.customModelPath ? (
                    <button type="button" className="icon-btn subtle" aria-label="清除自定义模型路径" title="清除" onClick={() => update({ customModelPath: "" })}>
                      <X size={14} />
                    </button>
                  ) : null}
                </div>
              </Field>
              <Field
                label="转写语言"
                htmlFor="transcription-language"
                hint={draft.language === "auto" ? "自动判断录音语言。主要说普通话时可直接选择中文。" : "本地模型会按所选语言识别，避免短录音被误判。"}
              >
                <select
                  id="transcription-language"
                  className="select-input"
                  value={draft.language}
                  onChange={(e) => update({ language: e.target.value })}
                >
                  <option value="auto">自动检测</option>
                  <option value="zh">中文（普通话，简体）</option>
                  <option value="en">English</option>
                  <option value="ja">日本語</option>
                  <option value="ko">한국어</option>
                </select>
              </Field>
            </div>
            <p className="settings-inline-note">
              <ShieldCheck size={14} aria-hidden="true" />
              音频与转写留在本机。首次使用某个模型需要下载；实时预览可以在「通用」中开关。
            </p>
          </>
        ) : (
          <>
            <div className="inline-callout is-warning">
              <AlertTriangle size={15} aria-hidden="true" />
              <p>云端转写会把音频上传到你选择的服务。对隐私敏感的内容可使用本地转写。</p>
            </div>
            <div className="preset-pills cloud-presets" role="group" aria-label="云端转写平台">
              {bootstrap.sttPresets.map((preset) => (
                <button
                  key={preset.id}
                  type="button"
                  className={`preset-pill${draft.cloudProviderId === preset.id ? " is-selected" : ""}`}
                  aria-pressed={draft.cloudProviderId === preset.id}
                  onClick={() => selectCloudPreset(preset.id)}
                >
                  <Cloud size={13} aria-hidden="true" />
                  {preset.name}
                </button>
              ))}
            </div>
            {sttPreset ? <p className="preset-description">{sttPreset.description}</p> : null}
            <div className="settings-form-grid">
              <Field label="接口地址（Base URL）" htmlFor="stt-base-url" hint="兼容 OpenAI /audio/transcriptions 的接口地址。">
                <input
                  id="stt-base-url"
                  className="text-input is-mono"
                  value={draft.cloudBaseUrl}
                  onChange={(e) => update({ cloudBaseUrl: e.target.value })}
                  placeholder={sttPreset?.baseUrl || "https://…/v1"}
                  spellCheck={false}
                />
              </Field>
              <Field label="转写模型" htmlFor="stt-model" hint="由云端平台提供的转写模型 ID。">
                <input
                  id="stt-model"
                  className="text-input is-mono"
                  value={draft.cloudModel}
                  onChange={(e) => update({ cloudModel: e.target.value })}
                  placeholder={sttPreset?.model || "whisper-1"}
                  spellCheck={false}
                />
              </Field>
              <Field
                label="API Key"
                htmlFor="stt-api-key"
                optional={!sttPreset?.requiresKey}
                hint={
                  <>
                    优先保存在系统钥匙串。星号表示已配置，输入新值可替换
                    {sttPreset?.envVar ? <>；也可以设置环境变量 <code>{sttPreset.envVar}</code></> : null}。
                  </>
                }
              >
                <div className="input-with-action">
                  <div className="input-icon-wrap">
                    <KeyRound size={14} aria-hidden="true" />
                    <input
                      id="stt-api-key"
                      className="text-input has-icon"
                      type="password"
                      value={cloudKey}
                      onChange={(e) => { setCloudKey(e.target.value); setClearCloudKey(false); setError(null); }}
                      placeholder={hasStoredCloudKey && !clearCloudKey ? KEY_MASK : ""}
                      autoComplete="new-password"
                      spellCheck={false}
                    />
                  </div>
                  {hasStoredCloudKey && !clearCloudKey ? (
                    <button type="button" className="text-btn is-danger" onClick={() => { setClearCloudKey(true); setCloudKey(""); }}>清除已保存的 Key</button>
                  ) : null}
                  {clearCloudKey ? <button type="button" className="text-btn" onClick={() => setClearCloudKey(false)}>撤销清除</button> : null}
                </div>
              </Field>
              <Field label="转写语言" htmlFor="cloud-language" hint="与本地转写使用同一个语言设置。">
                <select
                  id="cloud-language"
                  className="select-input"
                  value={draft.language}
                  onChange={(e) => update({ language: e.target.value })}
                >
                  <option value="auto">自动检测</option>
                  <option value="zh">中文（普通话）</option>
                  <option value="en">English</option>
                  <option value="ja">日本語</option>
                  <option value="ko">한국어</option>
                </select>
              </Field>
            </div>
            {sttPreset && sttPreset.requiresKey && !hasStoredCloudKey && !cloudKey.trim() ? (
              <p className="settings-inline-note"><Info size={14} aria-hidden="true" />保存前请填写这个平台的 API Key，否则转写不会就绪。</p>
            ) : null}
          </>
        )}

        {error ? <div className="inline-callout is-error" role="alert"><AlertTriangle size={15} aria-hidden="true" /><p>{error}</p></div> : null}

        <div className="settings-actions">
          <button type="button" className="btn btn-primary" onClick={() => void handleSave()} disabled={saving}>
            {saving ? <Spinner size={14} /> : null}
            {saving ? "保存中…" : "保存转写设置"}
          </button>
          <span className="settings-actions-note">
            {bootstrap.transcriptionReady ? `已就绪：${bootstrap.transcriptionSummary}` : "保存后按提示补全模型或云端配置。"}
          </span>
        </div>
      </section>
    </div>
  );
}

function ShortcutsPanel({ bootstrap }: { bootstrap: Bootstrap }) {
  const { applyBootstrap, toast } = useApp();
  const [savingId, setSavingId] = useState<ShortcutId | null>(null);
  const shortcuts = bootstrap.settings.shortcuts;
  const defaults = bootstrap.defaultShortcuts;

  const persist = async (candidate: AppSettings["shortcuts"], recordId: ShortcutId | "all"): Promise<boolean> => {
    let normalized;
    try {
      normalized = normalizeShortcuts(candidate);
    } catch (err) {
      toast(errorMessage(err), "error");
      return false;
    }
    setSavingId(recordId === "all" ? null : recordId);
    try {
      const next = await api.saveShortcuts({ shortcuts: normalized });
      applyBootstrap(next);
      toast(recordId === "all" ? "已恢复默认快捷键" : "快捷键已更新", "success");
      return true;
    } catch (err) {
      toast(errorMessage(err), "error");
      return false;
    }
  };

  const changeShortcut = async (id: ShortcutId, next: string) => {
    if (getShortcut(shortcuts, id) === next) return;
    await persist(setShortcut(shortcuts, id, next), id);
  };

  const resetOne = async (id: ShortcutId) => {
    const def = getShortcut(defaults, id);
    if (getShortcut(shortcuts, id) === def) return;
    await persist(setShortcut(shortcuts, id, def), id);
  };

  const resetAll = async () => {
    await persist(defaults, "all");
  };

  const isDefault = SHORTCUT_ACTIONS.every((meta) => getShortcut(shortcuts, meta.id) === getShortcut(defaults, meta.id));
  const globalActions = SHORTCUT_ACTIONS.filter((m) => m.scope === "global");
  const appActions = SHORTCUT_ACTIONS.filter((m) => m.scope === "app");

  const renderGroup = (title: string, description: string, actions: typeof SHORTCUT_ACTIONS) => (
    <div className="shortcut-group">
      <div className="shortcut-group-head">
        <h3>{title}</h3>
        <p>{description}</p>
      </div>
      <div className="shortcut-list">
        {actions.map((meta) => {
          const value = getShortcut(shortcuts, meta.id);
          const def = getShortcut(defaults, meta.id);
          const customized = value !== def;
          return (
            <div key={meta.id} className="shortcut-row">
              <div className="shortcut-row-copy">
                <span className="shortcut-row-label">
                  {meta.label}
                  {customized ? <span className="customized-dot" title="已自定义">已自定义</span> : null}
                </span>
                <span className="shortcut-row-desc">{meta.description}</span>
              </div>
              <div className="shortcut-row-controls">
                <ShortcutRecorder
                  value={value}
                  label={meta.label}
                  disabled={savingId === meta.id}
                  onChange={(next) => changeShortcut(meta.id, next)}
                  onError={(message) => toast(message, "error")}
                />
                <button
                  type="button"
                  className="icon-btn subtle"
                  aria-label={`将「${meta.label}」恢复默认快捷键 ${def}`}
                  title={`恢复默认（${def}）`}
                  disabled={!customized || savingId === meta.id}
                  onClick={() => void resetOne(meta.id)}
                >
                  <RotateCcw size={14} />
                </button>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );

  return (
    <div className="settings-panel">
      <section className="settings-card">
        <div className="settings-card-head">
          <div>
            <h2>快捷键</h2>
            <p>点击右侧键帽，然后按下新的组合键。Esc 取消；系统保留的组合（如 ⌘Q、⌘W、⌘Space）不能绑定。</p>
          </div>
          <button type="button" className="btn btn-secondary btn-sm" onClick={() => void resetAll()} disabled={isDefault}>
            <RotateCcw size={13} aria-hidden="true" />恢复全部默认
          </button>
        </div>

        {renderGroup("全局快捷键", "声笺在后台或窗口隐藏时也生效；如果组合已被其他应用占用，会提示冲突并保留旧值。", globalActions)}
        {renderGroup("应用内快捷键", "通过原生菜单生效，详情页的生成、复制、导出与切换视图都包含在内。", appActions)}

        <p className="settings-inline-note">
          <Keyboard size={14} aria-hidden="true" />
          录制新快捷键时，声笺会临时暂停全局快捷键，避免按下旧组合时触发其他动作；完成后自动恢复。
        </p>
      </section>
    </div>
  );
}

function GeneralPanel({ bootstrap }: { bootstrap: Bootstrap }) {
  const { applyBootstrap, toast, recordings: liveRecordings } = useApp();
  const [saving, setSaving] = useState(false);
  const settings = bootstrap.settings;

  const savePreference = async (
    changes: Partial<SavePreferencesPayload>,
    successMessage?: string,
  ) => {
    if (saving) return;
    setSaving(true);
    try {
      const next = await api.savePreferences({
        livePreview: settings.livePreview,
        showMenuBarIcon: settings.showMenuBarIcon,
        showDockIcon: settings.showDockIcon,
        ...changes,
      });
      applyBootstrap(next);
      if (successMessage) toast(successMessage, "success");
    } catch (err) {
      toast(errorMessage(err), "error");
    } finally {
      setSaving(false);
    }
  };

  const reveal = async () => {
    try {
      await api.revealPath(bootstrap.dataDir);
    } catch (err) {
      toast(errorMessage(err), "error");
    }
  };

  const [usage, setUsage] = useState<StorageUsage | null>(null);
  const [usageError, setUsageError] = useState(false);
  useEffect(() => {
    let cancelled = false;
    void api.storageUsage().then((next) => {
      if (!cancelled) {
        setUsage(next);
        setUsageError(false);
      }
    }).catch(() => { if (!cancelled) setUsageError(true); });
    return () => { cancelled = true; };
  }, [bootstrap.models, liveRecordings]);

  const recordingsCount = liveRecordings.length;
  const sources = Array.from(new Set(liveRecordings.map((r) => r.source)));

  return (
    <div className="settings-panel">
      <section className="settings-card">
        <div className="settings-card-head">
          <div>
            <h2>录音与预览</h2>
            <p>控制录音时的实时转写预览。声笺使用系统选定的输入设备并自动增益，录音处理后以约 32 kbps 的单声道 M4A 保存。</p>
          </div>
        </div>
        <Switch
          checked={settings.livePreview}
          onChange={(checked) =>
            void savePreference(
              { livePreview: checked },
              checked ? "已开启录音实时预览" : "已关闭录音实时预览",
            )
          }
          label="录音时显示实时转写预览"
          description="SenseVoice 在说话时更新预览，并在语音停顿后确认文字。关闭预览可降低录音时的 CPU 占用。"
        />
        <p className="settings-inline-note">
          <Info size={14} aria-hidden="true" />
          外观跟随 macOS 的浅色 / 深色模式与「减弱动态效果」「降低透明度」设置，不单独提供外观开关。
        </p>
      </section>

      <section className="settings-card">
        <div className="settings-card-head">
          <div>
            <h2>菜单栏与 Dock</h2>
            <p>选择声笺是否显示在屏幕顶部的状态栏和底部 Dock 中；切换后立即生效并自动保存。</p>
          </div>
        </div>
        <Switch
          checked={settings.showMenuBarIcon}
          onChange={(checked) =>
            void savePreference(
              { showMenuBarIcon: checked },
              checked ? "已显示顶部状态栏图标" : "已隐藏顶部状态栏图标",
            )
          }
          label="在顶部状态栏显示声笺"
          description="在屏幕顶部菜单栏右侧显示声笺图标，点击可随时显示窗口与开始录音。"
        />
        <Switch
          checked={settings.showDockIcon}
          onChange={(checked) =>
            void savePreference(
              { showDockIcon: checked },
              checked ? "已在 Dock 中显示声笺" : "已从 Dock 中隐藏声笺",
            )
          }
          label="在 Dock 中显示声笺"
          description="关闭后声笺不在 Dock 和 ⌘Tab 切换列表中显示，但仍可通过顶部状态栏或快捷键使用。"
        />
        <p className="settings-inline-note">
          <Info size={14} aria-hidden="true" />
          如果同时隐藏顶部状态栏与 Dock 图标，可按
          <Kbd accelerator={getShortcut(settings.shortcuts, "global.toggleWindow")} /> 或
          <Kbd accelerator={getShortcut(settings.shortcuts, "global.toggleRecording")} /> 随时唤出声笺。
        </p>
      </section>

      <section className="settings-card">
        <div className="settings-card-head">
          <div>
            <h2>本机数据</h2>
            <p>语音首次转写成功后自动压缩为 M4A。可在纪要详情的「更多操作」中删除语音文件。</p>
          </div>
        </div>
        <div className="data-path-card">
          <div className="data-path-copy">
            <span className="data-path-label">数据目录</span>
            <code>{bootstrap.dataDir}</code>
            <span className="data-path-meta" aria-live="polite">
              {usageError ? "暂时无法读取存储占用" : usage
                ? `存储占用 ${formatByteSize(usage.totalBytes)} · 音频 ${formatByteSize(usage.audioBytes)} · 模型 ${formatByteSize(usage.modelBytes)}`
                : "正在统计存储占用…"}
            </span>
            <span className="data-path-meta">
              已保存 {recordingsCount} 条录音{sources.length ? ` · 来源：${sources.map((s) => SOURCE_LABEL[s]).join("、")}` : ""}
            </span>
          </div>
          <button type="button" className="btn btn-secondary btn-sm" onClick={() => void reveal()}>
            <FolderOpen size={13} aria-hidden="true" />
            {isTauri ? "在访达中显示" : "在访达中显示（演示）"}
          </button>
        </div>
        <ul className="privacy-list">
          <li><ShieldCheck size={15} aria-hidden="true" /><span><strong>本地转写：</strong>音频只在本机处理，模型下载完成后可离线使用。</span></li>
          <li><Sparkles size={15} aria-hidden="true" /><span><strong>Agent 纪要：</strong>只有转写文本会发送给你在设置中选择的平台；是否用于训练取决于该平台的政策。</span></li>
          <li><KeyRound size={15} aria-hidden="true" /><span><strong>API Key：</strong>优先保存在系统钥匙串，不可用时回退到权限为 0600 的本机文件；界面与导出文件永远不会包含 Key。</span></li>
        </ul>
      </section>

      <section className="settings-card about-card">
        <div className="about-brand">
          <BrandMark size={44} />
          <div>
            <h2>声笺 Sonora <span className="about-version">v{bootstrap.appVersion}</span></h2>
            <p>把声音写成纸面。录下来，剩下的交给本地转写模型和你的 Agent。</p>
          </div>
        </div>
        <div className="about-tags">
          <span>Rust · Tauri 2</span>
          <span>SenseVoice · Whisper</span>
          <span>外部音频 / 内部音频 / 导入</span>
          <span>14 个 Agent 预设 + 命令行 Agent</span>
          <span>本地优先</span>
        </div>
        <p className="about-footnote">
          只保留「录下来」与「得到可以直接用的纪要」两件事。
          快捷键 <Kbd accelerator={getShortcut(settings.shortcuts, "global.toggleRecording")} /> 可随时开始或结束录音。
        </p>
      </section>
    </div>
  );
}
