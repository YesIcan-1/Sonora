import type {
  AgentConfig,
  AgentPreset,
  AppEvents,
  AppSettings,
  Bootstrap,
  ExportFormat,
  ExportResult,
  JobProgress,
  LiveTranscriptPreview,
  MeetingStatus,
  MinutesDocument,
  MinutesTemplateInfo,
  ModelInfo,
  ModelProgress,
  RecorderTick,
  RecordingDetail,
  RecordingStartInfo,
  RecordingStatus,
  RecordingSummary,
  SaveAgentPayload,
  SavePreferencesPayload,
  SaveShortcutsPayload,
  SaveTranscriptionPayload,
  Shortcuts,
  SourceKind,
  SttPreset,
  TestResult,
  Transcript,
  TranscriptSegment,
} from "./types";
import { dateTimeLabel, formatDuration, formatDurationLong, shortLocalNow, SOURCE_LABEL } from "./format";
import { normalizeShortcuts } from "./shortcuts";

export const DEFAULT_SHORTCUTS: Shortcuts = {
  global: { toggleWindow: "CmdOrCtrl+Shift+M", toggleRecording: "CmdOrCtrl+Shift+R" },
  app: {
    newRecording: "CmdOrCtrl+N",
    importAudio: "CmdOrCtrl+O",
    search: "CmdOrCtrl+F",
    generateMinutes: "CmdOrCtrl+G",
    copySummary: "CmdOrCtrl+Shift+C",
    exportHtml: "CmdOrCtrl+Shift+E",
    showSummary: "CmdOrCtrl+1",
    showTranscript: "CmdOrCtrl+2",
  },
};

const PRESETS: AgentPreset[] = [
  { id: "deepseek", name: "DeepSeek", group: "国内平台", kind: "openai_compatible", baseUrl: "https://api.deepseek.com/v1", model: "deepseek-chat", cliCommand: "", requiresKey: true, description: "中文会议纪要稳定、价格低，OpenAI 兼容接口。", modelPlaceholder: "deepseek-chat", envVar: "DEEPSEEK_API_KEY" },
  { id: "qwen", name: "通义千问", group: "国内平台", kind: "openai_compatible", baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1", model: "qwen-plus", cliCommand: "", requiresKey: true, description: "阿里云百炼兼容模式，长文理解与中文表达均衡。", modelPlaceholder: "qwen-plus", envVar: "DASHSCOPE_API_KEY" },
  { id: "kimi", name: "Kimi", group: "国内平台", kind: "openai_compatible", baseUrl: "https://api.moonshot.cn/v1", model: "kimi-latest", cliCommand: "", requiresKey: true, description: "Moonshot 开放平台，适合长会议与资料整理。", modelPlaceholder: "kimi-latest", envVar: "MOONSHOT_API_KEY" },
  { id: "zhipu", name: "智谱 GLM", group: "国内平台", kind: "openai_compatible", baseUrl: "https://open.bigmodel.cn/api/paas/v4", model: "glm-4-plus", cliCommand: "", requiresKey: true, description: "智谱开放平台，中文结构化输出稳定。", modelPlaceholder: "glm-4-plus", envVar: "ZHIPU_API_KEY" },
  { id: "doubao", name: "豆包 · 火山方舟", group: "国内平台", kind: "openai_compatible", baseUrl: "https://ark.cn-beijing.volces.com/api/v3", model: "", cliCommand: "", requiresKey: true, description: "使用火山方舟推理接入点 ID 作为模型名（如 ep-2026…）。", modelPlaceholder: "填写推理接入点 ID（ep-…）", envVar: "ARK_API_KEY" },
  { id: "siliconflow", name: "硅基流动", group: "国内平台", kind: "openai_compatible", baseUrl: "https://api.siliconflow.cn/v1", model: "deepseek-ai/DeepSeek-V3", cliCommand: "", requiresKey: true, description: "一个 Key 调用 DeepSeek、Qwen 等开源模型。", modelPlaceholder: "deepseek-ai/DeepSeek-V3", envVar: "SILICONFLOW_API_KEY" },
  { id: "openai", name: "OpenAI", group: "国际平台", kind: "openai_compatible", baseUrl: "https://api.openai.com/v1", model: "gpt-4o-mini", cliCommand: "", requiresKey: true, description: "OpenAI Chat Completions 接口。", modelPlaceholder: "gpt-4o-mini", envVar: "OPENAI_API_KEY" },
  { id: "openrouter", name: "OpenRouter", group: "国际平台", kind: "openai_compatible", baseUrl: "https://openrouter.ai/api/v1", model: "openai/gpt-4o-mini", cliCommand: "", requiresKey: true, description: "一个密钥访问多家模型；可先获取模型列表再选择。", modelPlaceholder: "openai/gpt-4o-mini", envVar: "OPENROUTER_API_KEY" },
  { id: "anthropic", name: "Anthropic Claude", group: "国际平台", kind: "anthropic", baseUrl: "https://api.anthropic.com", model: "claude-sonnet-4-5", cliCommand: "", requiresKey: true, description: "直接调用 Anthropic Messages API。", modelPlaceholder: "claude-sonnet-4-5", envVar: "ANTHROPIC_API_KEY" },
  { id: "gemini", name: "Google Gemini", group: "国际平台", kind: "gemini", baseUrl: "https://generativelanguage.googleapis.com/v1beta", model: "gemini-2.5-flash", cliCommand: "", requiresKey: true, description: "Google Gemini generateContent 接口。", modelPlaceholder: "gemini-2.5-flash", envVar: "GEMINI_API_KEY" },
  { id: "ollama", name: "Ollama（本地）", group: "本地与自定义", kind: "openai_compatible", baseUrl: "http://localhost:11434/v1", model: "qwen2.5:7b", cliCommand: "", requiresKey: false, description: "在本机运行 Ollama，转写文本不离开这台 Mac。需先拉取对应模型。", modelPlaceholder: "qwen2.5:7b", envVar: "" },
  { id: "lmstudio", name: "LM Studio（本地）", group: "本地与自定义", kind: "openai_compatible", baseUrl: "http://localhost:1234/v1", model: "local-model", cliCommand: "", requiresKey: false, description: "连接 LM Studio 本地服务器的 OpenAI 兼容接口。", modelPlaceholder: "local-model", envVar: "" },
  { id: "cli", name: "命令行 Agent", group: "本地与自定义", kind: "cli", baseUrl: "", model: "", cliCommand: "claude -p --output-format text", requiresKey: false, description: "把完整提示词交给本机命令行 Agent（Claude Code、Codex、OpenCode 等）。命令未包含 {prompt} 时通过标准输入传入。", modelPlaceholder: "填写模型名称", envVar: "" },
  { id: "custom", name: "自定义 OpenAI 兼容", group: "本地与自定义", kind: "openai_compatible", baseUrl: "http://localhost:8000/v1", model: "", cliCommand: "", requiresKey: false, description: "任意 OpenAI 兼容的 Chat Completions 服务；本地服务可留空 API Key。", modelPlaceholder: "填写模型名称", envVar: "" },
];

const STT_PRESETS: SttPreset[] = [
  { id: "openai_whisper", name: "OpenAI Whisper", baseUrl: "https://api.openai.com/v1", model: "whisper-1", requiresKey: true, description: "OpenAI 官方音频转写接口，单文件上限 25 MB。", envVar: "OPENAI_API_KEY" },
  { id: "groq_whisper", name: "Groq Whisper", baseUrl: "https://api.groq.com/openai/v1", model: "whisper-large-v3-turbo", requiresKey: true, description: "速度很快的 Whisper 云端推理，适合较短的音频。", envVar: "GROQ_API_KEY" },
  { id: "siliconflow_stt", name: "硅基流动 SenseVoice", baseUrl: "https://api.siliconflow.cn/v1", model: "FunAudioLLM/SenseVoiceSmall", requiresKey: true, description: "中文识别效果好的云端转写接口。", envVar: "SILICONFLOW_API_KEY" },
  { id: "custom_whisper", name: "自定义 Whisper 兼容", baseUrl: "", model: "whisper-1", requiresKey: false, description: "任意兼容 /audio/transcriptions 的服务地址与模型。", envVar: "" },
];

const TEMPLATES: MinutesTemplateInfo[] = [
  { id: "meeting", name: "会议纪要", description: "围绕议题、结论与待办整理会议，适合周会、评审与客户沟通。" },
  { id: "lecture", name: "课堂笔记", description: "提炼知识点、重点难点与复习任务，适合课程、讲座与培训。" },
  { id: "interview", name: "访谈整理", description: "保留受访者观点、原话与上下文，适合用户访谈、调研与播客。" },
  { id: "memo", name: "灵感速记", description: "把口述灵感、语音备忘整理成清晰要点与下一步，适合独处思考。" },
];

const MODEL_CATALOG = [
  { id: "sensevoice-small", name: "SenseVoice Small", fileName: "sensevoice-small-int8", sizeMb: 156, description: "中文优先。按语音停顿分段，录音时更新预览，支持简体中文与标点。", badge: "中文推荐" },
  { id: "tiny", name: "Whisper Tiny", fileName: "ggml-tiny.bin", sizeMb: 75, description: "最快，适合短语音、口述备忘与低配设备。", badge: "轻量" },
  { id: "base", name: "Whisper Base", fileName: "ggml-base.bin", sizeMb: 142, description: "推荐，中文识别与速度的平衡，适合日常会议。", badge: "推荐" },
  { id: "small", name: "Whisper Small", fileName: "ggml-small.bin", sizeMb: 466, description: "更准确，适合访谈、课程与较长的录音。", badge: "进阶" },
  { id: "large-v3-turbo-q5", name: "Whisper Large v3 Turbo", fileName: "ggml-large-v3-turbo-q5_0.bin", sizeMb: 574, description: "最佳效果，多语言与长会议的首选。", badge: "最佳" },
];

interface DemoState {
  settings: AppSettings;
  recordings: Record<string, RecordingSummary>;
  details: Record<string, RecordingDetail>;
  agentKeys: Record<string, boolean>;
  cloudKeys: Record<string, boolean>;
  modelsInstalled: Record<string, boolean>;
  meeting: MeetingStatus;
  progress: Record<string, JobProgress>;
  dataDir: string;
  appVersion: string;
}

const params = new URLSearchParams(typeof window !== "undefined" ? window.location.search : "");
const EMPTY_MODE = params.get("state") === "empty";
const ONBOARDING_MODE = params.get("state") === "onboarding";

const listeners = new Map<keyof AppEvents, Set<(payload: unknown) => void>>();
function on<K extends keyof AppEvents>(event: K, handler: (payload: AppEvents[K]) => void): () => void {
  const set = listeners.get(event) ?? new Set();
  const wrapped = handler as (payload: unknown) => void;
  set.add(wrapped);
  listeners.set(event, set);
  return () => set.delete(wrapped);
}
function emit<K extends keyof AppEvents>(event: K, payload: AppEvents[K]) {
  listeners.get(event)?.forEach((handler) => handler(payload));
}

function nowMinus(ms: number): string {
  return new Date(Date.now() - ms).toISOString();
}

function demoWave(seed: string, count = 96): number[] {
  let hash = 7;
  for (let i = 0; i < seed.length; i++) hash = (hash * 31 + seed.charCodeAt(i)) >>> 0;
  const peaks: number[] = [];
  for (let i = 0; i < count; i++) {
    const x = i / count;
    const env = 0.35 + 0.65 * Math.pow(Math.sin(Math.PI * ((x * 3.1 + 0.15) % 1)), 1.2);
    const n = Math.abs(Math.sin((i + (hash % 17)) * 1.73 + hash * 0.01));
    peaks.push(Math.max(0.08, Math.min(1, 0.18 + env * (0.35 + 0.55 * n))));
  }
  return peaks;
}

function makeTranscript(segments: [number, number, string][], engine = "本地 Whisper · Base", language = "zh"): Transcript {
  const segs: TranscriptSegment[] = segments.map(([startMs, endMs, text]) => ({ startMs, endMs, text }));
  return {
    text: segs.map((s) => s.text).join("\n"),
    language,
    engine,
    segments: segs,
    createdAt: nowMinus(5 * 60 * 1000),
    edited: false,
  };
}

function countWords(text: string): number {
  let count = 0;
  let inWord = false;
  for (const ch of text) {
    const code = ch.codePointAt(0) ?? 0;
    const cjk = (code >= 0x3400 && code <= 0x4dbf) || (code >= 0x4e00 && code <= 0x9fff) || (code >= 0x3040 && code <= 0x30ff) || (code >= 0xac00 && code <= 0xd7af);
    if (cjk) {
      count += 1;
      inWord = false;
    } else if (/[a-zA-Z0-9]/.test(ch)) {
      if (!inWord) count += 1;
      inWord = true;
    } else {
      inWord = false;
    }
  }
  return count;
}

const BASE_DOCS: { meeting?: MinutesDocument; interview?: MinutesDocument; memo?: MinutesDocument } = {};

function buildSeedState(): DemoState {
  const agent = PRESETS[0];
  const settings: AppSettings = {
    agent: {
      providerId: agent.id,
      kind: agent.kind,
      displayName: agent.name,
      baseUrl: agent.baseUrl,
      model: agent.model,
      cliCommand: agent.cliCommand,
      requiresKey: agent.requiresKey,
    },
    transcription: {
      engine: "local",
      language: "zh",
      localModelId: "sensevoice-small",
      customModelPath: "",
      cloudProviderId: "openai_whisper",
      cloudBaseUrl: "https://api.openai.com/v1",
      cloudModel: "whisper-1",
    },
    shortcuts: DEFAULT_SHORTCUTS,
    autoSummarize: true,
    defaultTemplate: "meeting",
    livePreview: true,
    lastSource: "microphone",
    showMenuBarIcon: true,
    showDockIcon: true,
  };
  const state: DemoState = {
    settings,
    recordings: {},
    details: {},
    agentKeys: { deepseek: true },
    cloudKeys: {},
    modelsInstalled: { "sensevoice-small": true, tiny: true, base: true, small: false, "large-v3-turbo-q5": false },
    meeting: { running: true, appName: "腾讯会议", bundleId: "com.tencent.meeting", message: null },
    progress: {},
    dataDir: "~/Library/Application Support/com.sonora.desktop",
    appVersion: "0.1.1",
  };

  if (ONBOARDING_MODE) {
    state.agentKeys = {};
    state.modelsInstalled = { tiny: false, base: false, small: false, "large-v3-turbo-q5": false };
  }
  if (EMPTY_MODE) {
    return state;
  }

  // 1) Tencent Meeting — product weekly review
  const q3Transcript = makeTranscript([
    [0, 8400, "好，我们开始今天的周会。今天主要过一下 Q3 路线图的三个候选方向，然后定一下九月的发布节奏。"],
    [9000, 26500, "先说上周数据。搜索改版实验组的次日留存提升了 2.1 个百分点，导出功能上线两周累计使用了 1840 次，客服那边和纪要相关的咨询占比降到了 6%。"],
    [28000, 52000, "搜索改版这块，设计还剩结果页的空状态和加载骨架没有定稿，研发评估如果九月二十二号发布，需要在本周内锁定范围。"],
    [55000, 79000, "我建议先灰度 10%，跑一周看留存和投诉率，没问题再全量。灰度名单由增长和客服一起确认，小林你来牵一下。"],
    [82000, 118000, "接下来是推荐系统。新的特征管道比预期多了大概两周工作量，研发这边建议从八月顺延到十月，九月只做设计评审。"],
    [121000, 150000, "运营有一点担心，十月会和双十一的资源冲突。这个我们下周再确认一次，但方向上先不把它塞进九月。"],
    [154000, 186000, "我同意。我们上季度的问题就是同时开了三条战线，结果每条都延期。Q3 只保留三个优先级：搜索改版、推荐系统、纪要导出与分享。"],
    [190000, 223000, "搜索改版作为九月唯一的 P0，其他需求不能占用它的研发资源。这个作为今天的决定记录下来。"],
    [226000, 262000, "关于导出，用户最需要的是两个东西：一个是独立 HTML，发给没装应用的人也能直接打开；另一个是 Markdown，方便贴到文档里。"],
    [266000, 302000, "HTML 不依赖外部资源，离线也能看，还要支持打印成 PDF。分享出去的页面默认保留来源、时长和生成模型，下面加一句 AI 整理请核对。"],
    [306000, 342000, "还有个小发现。客服团队说，用户看纪要时最常追问的是「谁在什么时候做什么」，所以行动项一定要把负责人和期限单独拎出来。"],
    [346000, 384000, "最后过一下行动项：小林周五前确认灰度名单；阿哲九月五号前输出推荐系统的特征管道设计稿；小周下周三补充 HTML 导出的验收清单；林然九月十二号前同步客服的反馈渠道。"],
    [388000, 421000, "我再补一句，纪要最重要的不是漂亮，是让人一眼看到谁在什么时候做什么。我们的导出页面也按这个原则来做。"],
    [424000, 452000, "好，今天就到这里。我把会议纪要整理完发到群里，大家有补充直接在文档里评论。"],
  ]);
  const q3Summary: RecordingSummary = {
    id: "demo-q3-review",
    title: "Q3 路线图评审：先发布搜索改版",
    source: "system",
    createdAt: nowMinus(58 * 60 * 1000),
    durationMs: 2712000,
    status: "ready",
    summary: "团队对齐了 Q3 的三个优先级，决定九月先发布搜索改版并灰度 10%，推荐系统顺延到十月。客服反馈提醒我们：行动项要写清谁在什么时候做什么。",
    wordCount: countWords(q3Transcript.text),
    topicCount: 4,
    actionCount: 4,
    actionDoneCount: 1,
    agentLabel: "DeepSeek · deepseek-chat",
    error: null,
    notice: null,
    titleLocked: false,
    hasAudio: true,
    updatedAt: nowMinus(52 * 60 * 1000),
  };
  const q3Minutes: MinutesDocument = {
    title: "Q3 路线图评审：先发布搜索改版",
    summary: "产品、设计与研发团队围绕 Q3 路线图进行了评审，确认三个优先级的先后顺序。会议决定九月先发布搜索改版并灰度 10%，推荐系统顺延至十月，同时补齐纪要的导出与分享能力。",
    highlights: [
      "Q3 只保留三个优先级：搜索改版、推荐系统、纪要导出与分享。",
      "搜索改版定在 9 月 22 日发布，先向 10% 用户灰度一周再全量。",
      "推荐系统依赖新的特征管道，排期从八月顺延到十月。",
      "导出功能同时提供独立 HTML 与 Markdown，HTML 可离线打开并支持打印。",
      "客服团队反馈：会议纪要里最常被追问的是「谁在什么时候做什么」。",
    ],
    decisions: [
      "搜索改版作为九月唯一的 P0，其他需求不得占用其研发资源。",
      "推荐系统延后到十月，九月完成特征管道设计评审。",
      "所有对外分享的纪要必须带有「AI 整理，请核对」提示。",
    ],
    actionItems: [
      { id: "q3-a1", task: "确认搜索改版 10% 灰度名单", owner: "小林", due: "周五", done: true },
      { id: "q3-a2", task: "输出推荐系统特征管道设计稿", owner: "阿哲", due: "9 月 5 日", done: false },
      { id: "q3-a3", task: "补充纪要 HTML 导出的验收清单", owner: "小周", due: "下周三", done: false },
      { id: "q3-a4", task: "同步客服团队灰度时间与反馈渠道", owner: "林然", due: "9 月 12 日", done: false },
    ],
    topics: [
      { title: "上周数据回顾", timestamp: "00:40", points: ["搜索改版实验组次日留存提升 2.1 个百分点。", "导出功能上线两周累计使用 1,840 次。", "客服工单中与纪要相关的咨询占比降到 6%。"] },
      { title: "搜索改版排期", timestamp: "05:10", points: ["发布时间定为 9 月 22 日，先灰度 10% 一周。", "设计侧还剩结果页空状态与加载骨架未定稿。", "灰度名单由增长与客服共同确认。"] },
      { title: "推荐系统是否顺延", timestamp: "19:35", points: ["新特征管道比预期多出约两周工作量。", "研发建议顺延到十月，九月只做设计评审。", "运营担心十月与双十一资源冲突，需下周确认。"] },
      { title: "导出与分享", timestamp: "31:20", points: ["确认同时提供独立 HTML 与 Markdown。", "HTML 不依赖外部资源，可离线打开并支持打印。", "分享时默认保留来源、时长与生成模型。"] },
    ],
    quotes: [
      { text: "先把搜索改版发出去，推荐系统晚一个月不会改变战局。", timestamp: "24:18" },
      { text: "纪要最重要的不是漂亮，是让人一眼看到谁在什么时候做什么。", timestamp: "34:02" },
      { text: "我们可以慢一点，但不要同时开三条战线。", timestamp: "41:37" },
    ],
    closingNote: "推荐系统十月排期与双十一资源是否冲突仍待确认；客服团队的灰度反馈渠道需要在发布前同步。",
    templateId: "meeting",
    generatedBy: "DeepSeek · deepseek-chat",
    generatedAt: nowMinus(52 * 60 * 1000),
    rawFallback: false,
  };
  state.recordings[q3Summary.id] = q3Summary;
  state.details[q3Summary.id] = { summary: q3Summary, transcript: q3Transcript, minutes: q3Minutes, audioPath: "", waveform: demoWave(q3Summary.id), recommendedTemplate: "meeting" };

  // 2) Imported interview
  const interviewTranscript = makeTranscript([
    [0, 12000, "今天想请你聊聊，作为一个独立开发者，你一天的时间通常是怎么安排的？"],
    [13000, 48000, "我一般会把上午九点到十一点半留给最难的事情，比如写核心逻辑或者做架构决策。这段时间不看消息，手机放在另一个房间。"],
    [50000, 88000, "下午会处理沟通、代码评审和杂事。我发现如果一早起来先回消息，整个上午的注意力就被切碎了。"],
    [90000, 131000, "关于会议，我以前几乎每天都有会。后来我给自己定了一个规则：除非我要做决定或者能提供关键信息，否则不参加，改成看纪要。"],
    [134000, 172000, "所以对我来说，一份好的纪要最重要的不是长，而是有决定、有负责人、有我不同意的点。没有这些，我宁可去听录音。"],
    [175000, 214000, "工具方面我尽量做减法。录音、转写、纪要最好在一个地方完成，音频留在本地，只有转写文本发给模型。"],
    [217000, 254000, "还有一点，我不希望录完还要手动点很多次。录完就直接出转写和纪要，中间不要再让我选模板、选语言，除非我要改。"],
    [257000, 290000, "如果给刚开始做独立开发的人一个建议，我会说：先找到你能连续做三个月还不厌烦的那件小事，然后把它做完整。"],
  ], "本地 Whisper · Base");
  const interviewSummary: RecordingSummary = {
    id: "demo-interview-day",
    title: "访谈记录：独立开发者如何安排一天",
    source: "import",
    createdAt: nowMinus(25 * 60 * 60 * 1000),
    durationMs: 1720000,
    status: "ready",
    summary: "受访者把上午最完整的时间留给最难的工作，下午处理沟通与评审；会议只参加需要做决定或提供关键信息的，其余靠纪要同步。",
    wordCount: countWords(interviewTranscript.text),
    topicCount: 3,
    actionCount: 2,
    actionDoneCount: 0,
    agentLabel: "通义千问 · qwen-plus",
    error: null,
    notice: null,
    titleLocked: false,
    hasAudio: true,
    updatedAt: nowMinus(24 * 60 * 60 * 1000),
  };
  const interviewMinutes: MinutesDocument = {
    title: "独立开发者如何安排一天",
    summary: "受访者用「上午深度工作、下午沟通评审」的节奏安排一天，并刻意减少会议：只在需要做决定或提供关键信息时参加，其余时间通过纪要同步。对工具的核心诉求是少步骤、本地保存音频、纪要突出决定与负责人。",
    highlights: [
      "上午 9:00–11:30 留给最难的工作，不看消息、手机放到另一个房间。",
      "只在需要做决定或提供关键信息时参会，其余会议改为看纪要。",
      "好纪要的三个要素：明确决定、负责人，以及被保留的不同意见。",
      "工具偏好：录音、转写、纪要在同一处完成；音频留在本地，仅发送转写文本。",
      "录完应立即得到转写与纪要，不要额外要求用户选择模板或语言。",
    ],
    decisions: [
      "受访者个人工作规则：不承担决策或关键输入的会议一律不参加。",
    ],
    actionItems: [
      { id: "iv-a1", task: "整理一份「只读纪要」的会议筛选清单", owner: "", due: "", done: false },
      { id: "iv-a2", task: "试用本地转写，对比中文专有名词准确率", owner: "访谈者", due: "本周", done: false },
    ],
    topics: [
      { title: "一天的节奏", timestamp: "00:13", points: ["上午深度工作，下午处理沟通、评审与杂事。", "早起先回消息会切碎整个上午的注意力。"] },
      { title: "如何对待会议", timestamp: "01:30", points: ["只为做决定或提供关键信息而参会。", "其余会议通过纪要同步，重点关注决定、负责人和反对意见。"] },
      { title: "工具选择原则", timestamp: "02:55", points: ["录音、转写、纪要尽量在一个地方完成。", "音频留在本地，只把转写文本发给模型。", "录完直接出结果，减少中间选择。"] },
    ],
    quotes: [
      { text: "一份好的纪要最重要的不是长，而是有决定、有负责人、有我不同意的点。", timestamp: "02:14" },
      { text: "先找到你能连续做三个月还不厌烦的那件小事，然后把它做完整。", timestamp: "04:17" },
    ],
    closingNote: "这是受访者的个人经验，不一定适合所有团队；其对「会议只用于决策」的做法在需要建立信任的新团队中可能需要调整。",
    templateId: "interview",
    generatedBy: "通义千问 · qwen-plus",
    generatedAt: nowMinus(24 * 60 * 60 * 1000),
    rawFallback: false,
  };
  state.recordings[interviewSummary.id] = interviewSummary;
  state.details[interviewSummary.id] = { summary: interviewSummary, transcript: interviewTranscript, minutes: interviewMinutes, audioPath: "", waveform: demoWave(interviewSummary.id), recommendedTemplate: "interview" };

  // 3) Microphone memo
  const memoTranscript = makeTranscript([
    [0, 11000, "晚上好，随便记一下。今天用了一圈新的会议工具，功能都很多，但真正用起来还是累。"],
    [12000, 38000, "我在想，声笺其实只应该做两件事：把声音录下来，然后给出可以直接读、可以直接勾的纪要。其他的都可以先不做。"],
    [40000, 65000, "第一，录完不要让我选东西。第二，纪要里必须有下一步，谁做什么，什么时候做。第三，导出的网页要能直接发给别人，不用登录。"],
    [68000, 88000, "还有，音频和转写一定要留在本地。模型可以换，平台可以换，但数据是我的。"],
    [90000, 106000, "好，先记到这里。明天把首页的卡片再简化一下，只保留标题、摘要和下一步。"],
  ], "本地 Whisper · Base");
  const memoSummary: RecordingSummary = {
    id: "demo-memo-focus",
    title: "给会议工具做减法",
    source: "microphone",
    createdAt: nowMinus(33 * 60 * 60 * 1000),
    durationMs: 108000,
    status: "ready",
    summary: "会议工具应该只做两件事：低打扰地录下来，给出可以直接读、直接勾的纪要。录完不选模板、行动项写清负责人和期限、导出网页免登录。",
    wordCount: countWords(memoTranscript.text),
    topicCount: 2,
    actionCount: 3,
    actionDoneCount: 0,
    agentLabel: "DeepSeek · deepseek-chat",
    error: null,
    notice: null,
    titleLocked: false,
    hasAudio: true,
    updatedAt: nowMinus(32 * 60 * 60 * 1000),
  };
  const memoMinutes: MinutesDocument = {
    title: "给会议工具做减法",
    summary: "一段睡前口述：会议工具的功能越多，使用负担越重。声笺只保留两件事——把声音录下来，以及给出可以直接读、直接勾的纪要；录完不增加选择步骤，行动项必须写清负责人和期限，导出网页免登录，音频与转写留在本地。",
    highlights: [
      "只做两件事：录下来，给出可以直接读、直接勾的纪要。",
      "录完不要增加模板、语言等额外选择；默认直接出结果。",
      "行动项必须回答「谁做什么、什么时候做」。",
      "导出的纪要网页要能直接分享，对方无需登录。",
      "音频与转写必须留在本地，模型和平台可以替换。",
    ],
    decisions: [
      "首页卡片只保留标题、摘要与下一步三个信息层级。",
    ],
    actionItems: [
      { id: "memo-a1", task: "把首页纪要卡片再简化，只保留标题、摘要和下一步", owner: "我", due: "明天", done: false },
      { id: "memo-a2", task: "检查录完到出纪要之间是否还有多余的选择步骤", owner: "我", due: "", done: false },
      { id: "memo-a3", task: "确认导出网页在不登录的情况下可以直接打开", owner: "我", due: "", done: false },
    ],
    topics: [
      { title: "为什么做减法", timestamp: "00:00", points: ["新会议工具功能很多，但真正用起来仍然累。", "功能越多，录完之后的选择和操作越多。"] },
      { title: "三条产品原则", timestamp: "00:38", points: ["录完不选东西，直接给出转写与纪要。", "纪要必须有下一步：谁做什么、什么时候做。", "导出网页免登录可分享，音频与转写留在本地。"] },
    ],
    quotes: [
      { text: "音频和转写一定要留在本地。模型可以换，平台可以换，但数据是我的。", timestamp: "01:10" },
    ],
    closingNote: "这条备忘是个人偏好，不代表所有用户；在团队协作场景下可能仍需支持共享与评论。",
    templateId: "memo",
    generatedBy: "DeepSeek · deepseek-chat",
    generatedAt: nowMinus(32 * 60 * 60 * 1000),
    rawFallback: false,
  };
  state.recordings[memoSummary.id] = memoSummary;
  state.details[memoSummary.id] = { summary: memoSummary, transcript: memoTranscript, minutes: memoMinutes, audioPath: "", waveform: demoWave(memoSummary.id), recommendedTemplate: "memo" };

  BASE_DOCS.meeting = structuredClone(q3Minutes);
  BASE_DOCS.interview = structuredClone(interviewMinutes);
  BASE_DOCS.memo = structuredClone(memoMinutes);
  return state;
}

const state: DemoState = buildSeedState();

// ---------- Derived helpers ----------
function models(): ModelInfo[] {
  const custom = state.settings.transcription.customModelPath.trim().length > 0;
  return MODEL_CATALOG.map((m) => ({
    ...m,
    installed: Boolean(state.modelsInstalled[m.id]),
    active: !custom && state.settings.transcription.engine === "local" && state.settings.transcription.localModelId === m.id,
  }));
}

function hasDemoAgentKey(providerId: string): boolean {
  return Boolean(state.agentKeys[providerId]);
}

function hasDemoCloudKey(providerId: string): boolean {
  return Boolean(state.cloudKeys[providerId]);
}

function agentConfigured(): boolean {
  const a = state.settings.agent;
  if (a.kind === "cli") return a.cliCommand.trim().length > 0;
  const modelOk = a.baseUrl.trim().length > 0 && a.model.trim().length > 0;
  const keyOk = !a.requiresKey || hasDemoAgentKey(a.providerId);
  return modelOk && keyOk;
}

function transcriptionReady(): boolean {
  const t = state.settings.transcription;
  if (t.engine === "cloud") {
    const preset = STT_PRESETS.find((p) => p.id === t.cloudProviderId);
    const keyOk = !preset?.requiresKey || hasDemoCloudKey(t.cloudProviderId);
    return t.cloudBaseUrl.trim().length > 0 && t.cloudModel.trim().length > 0 && keyOk;
  }
  if (t.customModelPath.trim().length > 0) return true;
  return Boolean(state.modelsInstalled[t.localModelId]);
}

function agentSummary(): string {
  if (!agentConfigured()) return "尚未连接 Agent";
  const a = state.settings.agent;
  if (a.kind === "cli") return `${a.cliCommand.trim().split(/\s+/)[0] ?? "cli"}（命令行）`;
  return `${a.displayName} · ${a.model}`;
}

function transcriptionSummary(): string {
  const t = state.settings.transcription;
  if (t.engine === "cloud") return `云端 · ${t.cloudModel || "未配置模型"}`;
  if (t.customModelPath.trim()) return "本地 Whisper · 自定义模型";
  const m = MODEL_CATALOG.find((x) => x.id === t.localModelId);
  return `本地 · ${m?.name ?? "SenseVoice Small"}`;
}

function sortedRecordings(): RecordingSummary[] {
  return Object.values(state.recordings).sort((a, b) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : 0));
}

function snapshot(): Bootstrap {
  return {
    appVersion: state.appVersion,
    dataDir: state.dataDir,
    recordings: sortedRecordings(),
    settings: structuredClone(state.settings),
    defaultShortcuts: structuredClone(DEFAULT_SHORTCUTS),
    secrets: {
      agent: hasDemoAgentKey(state.settings.agent.providerId),
      cloudStt: hasDemoCloudKey(state.settings.transcription.cloudProviderId),
    },
    agentPresets: PRESETS,
    sttPresets: STT_PRESETS,
    templates: TEMPLATES,
    models: models(),
    agentConfigured: agentConfigured(),
    agentSummary: agentSummary(),
    transcriptionReady: transcriptionReady(),
    transcriptionSummary: transcriptionSummary(),
    cloudSttConfigured: hasDemoCloudKey(state.settings.transcription.cloudProviderId),
    customModelActive: state.settings.transcription.customModelPath.trim().length > 0,
    meeting: state.meeting,
    platform: "macos",
    progress: structuredClone(state.progress),
  };
}

function emitSummary(summary: RecordingSummary) {
  emit("recording:updated", structuredClone(summary));
}

function setProgress(recordingId: string, stage: string, progress: number, message: string, active: boolean, error?: string | null) {
  const payload: JobProgress = { recordingId, stage, progress, message, active, error: error ?? null };
  state.progress[recordingId] = payload;
  emit("job:progress", structuredClone(payload));
}

function updateSummary(id: string, patch: Partial<RecordingSummary>) {
  const detail = state.details[id];
  if (!detail) return;
  Object.assign(detail.summary, patch, { updatedAt: new Date().toISOString() });
  state.recordings[id] = detail.summary;
  emitSummary(detail.summary);
}

function summarizeText(text: string, max = 120): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max)}…` : flat;
}

// ---------- Recording simulation ----------
interface DemoSession {
  info: RecordingStartInfo;
  elapsedMs: number;
  paused: boolean;
  level: number;
  timer: number;
  liveTimer: number;
  script: string[];
  liveIndex: number;
  includeMic: boolean;
}

let session: DemoSession | null = null;
let idCounter = 1;

const MEETING_SCRIPT = [
  "我们先同步一下这周的进展，然后确定下周的发布节奏。",
  "搜索改版目前完成了百分之八十，剩下的主要是空状态和埋点。",
  "我建议周三先灰度百分之十，观察两天的留存和投诉率。",
  "行动项这块，小林负责确认灰度名单，阿哲负责监控看板。",
  "好，如果没有其他问题，我们今天先到这里。",
];
const MEMO_SCRIPT = [
  "随便记一下，今天想到的几个点。",
  "第一，录完不要让我再选东西，直接出转写和纪要。",
  "第二，行动项一定要写清楚谁做什么、什么时候做。",
  "第三，导出网页要能直接发给别人，不用登录。",
  "好，先记到这里，明天再整理。",
];
const SYSTEM_SCRIPT = [
  "欢迎收听这一期节目，今天我们聊的是如何把会议变成行动。",
  "很多团队并不缺会议，缺的是会后每个人都清楚下一步做什么。",
  "一份好的纪要应该让没有参会的人也能快速看懂决定和分歧。",
  "最后，记住把重要的讨论留在本地，只把需要整理的文字发给模型。",
];

function sourceDisplay(source: SourceKind): string {
  if (source === "tencent_meeting") return "腾讯会议";
  if (source === "microphone") return "外部音频";
  if (source === "system") return "内部音频";
  return "导入文件";
}

function pipelineAfterTranscribe(id: string, templateId: string, options: { preserveTitle?: boolean; forceTemplateTitle?: boolean } = {}) {
  const detail = state.details[id];
  if (!detail) return;
  if (!agentConfigured() || (!state.settings.autoSummarize && !options.forceTemplateTitle && !options.preserveTitle)) {
    const notice = state.settings.autoSummarize && !agentConfigured() ? "转写已完成。连接 Agent 后即可生成纪要。" : null;
    updateSummary(id, { status: "transcribed", notice, error: null });
    setProgress(id, "done", 1, agentConfigured() ? "转写完成" : "转写完成，等待连接 Agent", false, null);
    return;
  }
  startSummarizeSimulation(id, templateId, options);
}

function startSummarizeSimulation(id: string, templateId: string, options: { preserveTitle?: boolean } = {}) {
  const detail = state.details[id];
  if (!detail) return;
  updateSummary(id, { status: "generating", error: null, notice: null });
  setProgress(id, "summarizing", 0.72, "Agent 正在整理纪要…", true, null);
  window.setTimeout(() => {
    const d = state.details[id];
    if (!d || !state.recordings[id]) return;
    const doc = buildGeneratedDoc(d.summary, templateId, d.minutes ?? null, Boolean(options.preserveTitle));
    d.minutes = doc;
    const s = d.summary;
    const patch: Partial<RecordingSummary> = {
      summary: summarizeText(doc.summary, 150),
      topicCount: doc.topics.length,
      actionCount: doc.actionItems.length,
      actionDoneCount: doc.actionItems.filter((a) => a.done).length,
      agentLabel: doc.generatedBy,
      status: "ready",
      error: null,
      notice: null,
    };
    if (!s.titleLocked && !options.preserveTitle) patch.title = doc.title;
    updateSummary(id, patch);
    setProgress(id, "done", 1, "纪要已生成", false, null);
  }, 1600);
}

function schedulePipeline(
  id: string,
  mode: "transcribe" | "summarize" | "retranscribe",
  options: { templateId?: string; preserveTitle?: boolean; forceSummarize?: boolean } = {},
) {
  const detail = state.details[id];
  if (!detail) return;
  const templateId = options.templateId ?? detail.minutes?.templateId ?? state.settings.defaultTemplate;
  setProgress(id, "queued", 0.01, "排队等待处理…", true, null);
  if (mode === "summarize") {
    window.setTimeout(() => startSummarizeSimulation(id, templateId, { preserveTitle: true }), 260);
    return;
  }
  updateSummary(id, { status: "transcribing", error: null, notice: null });
  window.setTimeout(() => {
    setProgress(id, "transcribing", 0.28, "本地转写中… 42%", true, null);
    window.setTimeout(() => setProgress(id, "transcribing", 0.63, "转写完成", true, null), 520);
    window.setTimeout(() => {
      const d = state.details[id];
      if (!d) return;
      if (!d.transcript) {
        d.transcript = makeGeneratedTranscript(d.summary, id);
      }
      updateSummary(id, { wordCount: countWords(d.transcript.text) });
      if (options.forceSummarize) {
        startSummarizeSimulation(id, templateId, { preserveTitle: options.preserveTitle ?? true });
      } else {
        pipelineAfterTranscribe(id, templateId, { preserveTitle: options.preserveTitle });
      }
    }, 1050);
  }, 280);
}

function makeGeneratedTranscript(summary: RecordingSummary, id: string): Transcript {
  const source = summary.source;
  const base = source === "import" ? state.details["demo-interview-day"]?.transcript : source === "microphone" ? state.details["demo-memo-focus"]?.transcript : state.details["demo-q3-review"]?.transcript;
  if (base) {
    return {
      ...structuredClone(base),
      createdAt: new Date().toISOString(),
      engine: "本地 Whisper · Base",
    };
  }
  const lines = source === "microphone" ? MEMO_SCRIPT : source === "system" ? SYSTEM_SCRIPT : MEETING_SCRIPT;
  return makeTranscript(lines.map((text, i) => [i * 12000, i * 12000 + 9000, text] as [number, number, string]));
}

function buildGeneratedDoc(summary: RecordingSummary, templateId: string, existing: MinutesDocument | null, preserveTitle: boolean): MinutesDocument {
  const baseByTemplate: Record<string, MinutesDocument | undefined> = {
    meeting: BASE_DOCS.meeting,
    interview: BASE_DOCS.interview,
    memo: BASE_DOCS.memo,
    lecture: BASE_DOCS.interview,
  };
  const base = structuredClone(baseByTemplate[templateId] ?? BASE_DOCS.meeting!);
  const template = TEMPLATES.find((t) => t.id === templateId) ?? TEMPLATES[0];
  const titleByTemplate: Record<string, string> = {
    meeting: "发布节奏与分工：周会纪要",
    lecture: "课堂笔记：把会议变成行动",
    interview: "访谈整理：少步骤、本地优先的会议工具",
    memo: "灵感速记：三个可以马上做的减法",
  };
  const existingActions = new Map((existing?.actionItems ?? []).map((a) => [a.task, a.done]));
  base.actionItems = base.actionItems.map((a) => ({ ...a, id: `${a.id}-${Math.random().toString(36).slice(2, 8)}`, done: existingActions.get(a.task) ?? (existing ? a.done : false) }));
  if (templateId === "lecture") {
    base.summary = "这段内容围绕「把会议变成行动」展开：先同步进展，再确定发布节奏，最后把下一步落实到人和时间。适合作为课堂笔记复习，重点理解行动项与纪要透明性的关系。";
    base.title = "课堂笔记：把会议变成行动";
    base.templateId = "lecture";
  } else if (templateId === "interview") {
    base.title = preserveTitle && existing ? existing.title : "访谈整理：少步骤、本地优先的会议工具";
    base.templateId = "interview";
  } else if (templateId === "memo") {
    base.title = preserveTitle && existing ? existing.title : "灵感速记：三个可以马上做的减法";
    base.templateId = "memo";
  } else {
    base.title = preserveTitle && existing ? existing.title : titleByTemplate.meeting;
    base.templateId = "meeting";
  }
  if (preserveTitle && existing) base.title = existing.title;
  if (!preserveTitle && summary.titleLocked) base.title = summary.title;
  base.generatedBy = agentSummary();
  base.generatedAt = new Date().toISOString();
  base.rawFallback = false;
  // If the source was an imported file and there is no existing minutes, keep its own summary.
  if (!existing && summary.source === "import") {
    base.summary = "导入的音频已完成本地转写与整理。发言人围绕工作节奏、会议筛选和工具选择展开讨论，强调明确决定、负责人和本地保存的重要性。";
  }
  void template;
  return base;
}

function createRecordingFromSession(current: DemoSession): RecordingSummary {
  const info = current.info;
  const now = new Date();
  const id = `demo-rec-${Date.now()}-${idCounter++}`;
  const titlePrefix = info.source === "tencent_meeting" ? "腾讯会议" : info.source === "microphone" ? "外部音频" : "内部音频";
  const title = `${titlePrefix} · ${shortLocalNow(now)}`;
  const summary: RecordingSummary = {
    id,
    title,
    source: info.source,
    createdAt: now.toISOString(),
    durationMs: Math.max(4000, Math.round(current.elapsedMs)),
    status: "transcribing",
    summary: "",
    wordCount: 0,
    topicCount: 0,
    actionCount: 0,
    actionDoneCount: 0,
    agentLabel: null,
    error: null,
    notice: null,
    titleLocked: false,
    hasAudio: true,
    updatedAt: now.toISOString(),
  };
  state.recordings[id] = summary;
  state.details[id] = {
    summary,
    transcript: null,
    minutes: null,
    audioPath: "",
    waveform: demoWave(id),
    recommendedTemplate: state.settings.defaultTemplate,
  };
  return summary;
}

// ---------- Demo API ----------
export const demoApi = {
  async bootstrap(): Promise<Bootstrap> {
    await delay(80);
    return snapshot();
  },

  async detectMeeting(): Promise<MeetingStatus> {
    await delay(160);
    state.meeting = { ...state.meeting, running: true, message: null };
    return state.meeting;
  },

  async openTencentMeeting(): Promise<void> {
    await delay(120);
  },

  async startRecording(source: SourceKind, includeMic: boolean): Promise<RecordingStartInfo> {
    if (session) throw new Error("已有一段录音正在进行，请先完成或放弃它。");
    const id = `demo-live-${Date.now()}-${idCounter++}`;
    const info: RecordingStartInfo = {
      recordingId: id,
      sessionId: id,
      source,
      displayName: sourceDisplay(source),
      includesSystemAudio: source !== "microphone",
      includesMicrophone: source === "microphone" || (includeMic && source !== "import"),
      livePreview: true,
    };
    const script = source === "microphone" ? MEMO_SCRIPT : source === "system" ? SYSTEM_SCRIPT : MEETING_SCRIPT;
    session = { info, elapsedMs: 0, paused: false, level: 0.12, timer: 0, liveTimer: 0, script, liveIndex: 0, includeMic };
    let phase = 0;
    session.timer = window.setInterval(() => {
      if (!session) return;
      if (!session.paused) {
        session.elapsedMs += 100;
        phase += 0.14;
        const base = 0.24 + 0.36 * Math.abs(Math.sin(phase)) + 0.22 * Math.abs(Math.sin(phase * 2.7 + 1.1));
        const jitter = 0.1 * Math.abs(Math.sin(phase * 8.3));
        session.level = Math.min(1, Math.max(0.06, base + jitter - 0.1));
      } else {
        session.level = 0;
      }
      const tick: RecorderTick = { elapsedMs: session.elapsedMs, level: session.level, paused: session.paused };
      emit("recording:tick", tick);
    }, 100);
    session.liveTimer = window.setInterval(() => {
      if (!session || session.paused) return;
      if (session.elapsedMs >= 4600 + session.liveIndex * 5200 && session.liveIndex < session.script.length) {
        const endMs = session.elapsedMs;
        const startMs = Math.max(0, endMs - 4200);
        const text = session.script[session.liveIndex];
        session.liveIndex += 1;
        const preview: LiveTranscriptPreview = { startMs, endMs, text };
        emit("recording:live", preview);
      }
    }, 200);
    return info;
  },

  async pauseRecording(): Promise<void> {
    if (!session) throw new Error("当前没有正在进行的录音。");
    session.paused = true;
  },

  async resumeRecording(): Promise<void> {
    if (!session) throw new Error("当前没有正在进行的录音。");
    session.paused = false;
  },

  async stopRecording(): Promise<RecordingSummary> {
    if (!session) throw new Error("当前没有正在进行的录音。");
    const current = session;
    window.clearInterval(current.timer);
    window.clearInterval(current.liveTimer);
    session = null;
    const summary = createRecordingFromSession(current);
    emitSummary(summary);
    const templateId = state.settings.defaultTemplate;
    window.setTimeout(() => {
      setProgress(summary.id, "transcribing", 0.18, "本地转写中…", true, null);
    }, 120);
    window.setTimeout(() => {
      const detail = state.details[summary.id];
      if (!detail) return;
      detail.transcript = makeGeneratedTranscript(summary, summary.id);
      updateSummary(summary.id, { wordCount: countWords(detail.transcript.text) });
      setProgress(summary.id, "transcribing", 0.63, "转写完成", true, null);
      pipelineAfterTranscribe(summary.id, templateId, {});
    }, 1350);
    return summary;
  },

  async discardRecording(): Promise<void> {
    if (session) {
      window.clearInterval(session.timer);
      window.clearInterval(session.liveTimer);
      session = null;
    }
  },

  async importAudio(paths: string[]): Promise<string[]> {
    if (!paths.length) throw new Error("请选择至少一个音频或视频文件。");
    const ids: string[] = [];
    for (const raw of paths) {
      const name = raw.split("/").pop() ?? raw;
      const stem = name.replace(/\.[^.]+$/, "") || "导入音频";
      const id = `demo-import-${Date.now()}-${idCounter++}`;
      const summary: RecordingSummary = {
        id,
        title: stem,
        source: "import",
        createdAt: new Date().toISOString(),
        durationMs: 0,
        status: "transcribing",
        summary: "",
        wordCount: 0,
        topicCount: 0,
        actionCount: 0,
        actionDoneCount: 0,
        agentLabel: null,
        error: null,
        notice: null,
        titleLocked: false,
        hasAudio: false,
        updatedAt: new Date().toISOString(),
      };
      state.recordings[id] = summary;
      state.details[id] = { summary, transcript: null, minutes: null, audioPath: "", waveform: demoWave(id), recommendedTemplate: state.settings.defaultTemplate };
      emitSummary(summary);
      ids.push(id);
      window.setTimeout(() => {
        const detail = state.details[id];
        if (!detail) return;
        detail.summary.hasAudio = true;
        detail.summary.durationMs = 286000;
        setProgress(id, "preparing", 0.04, "正在解码音频…", true, null);
        emitSummary(detail.summary);
      }, 250);
      window.setTimeout(() => {
        const detail = state.details[id];
        if (!detail) return;
        setProgress(id, "transcribing", 0.28, "本地转写中…", true, null);
      }, 650);
      window.setTimeout(() => {
        const detail = state.details[id];
        if (!detail) return;
        detail.transcript = makeGeneratedTranscript(detail.summary, id);
        updateSummary(id, { wordCount: countWords(detail.transcript.text) });
        setProgress(id, "transcribing", 0.63, "转写完成", true, null);
        pipelineAfterTranscribe(id, state.settings.defaultTemplate, {});
      }, 1750);
    }
    return ids;
  },

  async getRecording(id: string): Promise<RecordingDetail> {
    await delay(30);
    const detail = state.details[id];
    if (!detail) throw new Error("录音不存在或已被删除。");
    return structuredClone(detail);
  },

  async deleteRecording(id: string): Promise<void> {
    delete state.recordings[id];
    delete state.details[id];
    delete state.progress[id];
    emit("recording:deleted", id);
  },

  async renameRecording(id: string, title: string): Promise<RecordingSummary> {
    const trimmed = title.trim();
    if (!trimmed) throw new Error("标题不能为空。");
    if (trimmed.length > 80) throw new Error("标题不能超过 80 个字。");
    const detail = state.details[id];
    if (!detail) throw new Error("录音不存在或已被删除。");
    detail.summary.title = trimmed;
    detail.summary.titleLocked = true;
    if (detail.minutes) detail.minutes.title = trimmed;
    detail.summary.updatedAt = new Date().toISOString();
    emitSummary(detail.summary);
    return structuredClone(detail.summary);
  },

  async setActionDone(id: string, actionId: string, done: boolean): Promise<MinutesDocument> {
    const detail = state.details[id];
    if (!detail?.minutes) throw new Error("还没有生成纪要。");
    const item = detail.minutes.actionItems.find((a) => a.id === actionId);
    if (!item) throw new Error("找不到这个行动项，纪要可能已经更新。");
    item.done = done;
    updateSummary(id, {
      actionDoneCount: detail.minutes.actionItems.filter((a) => a.done).length,
      actionCount: detail.minutes.actionItems.length,
    });
    return structuredClone(detail.minutes);
  },

  async saveTranscript(id: string, segments: TranscriptSegment[]): Promise<RecordingDetail> {
    const detail = state.details[id];
    if (!detail?.transcript) throw new Error("还没有可编辑的转写内容。");
    const cleaned = segments
      .map((s) => ({ ...s, text: s.text.trim() }))
      .filter((s) => s.text.length > 0);
    if (!cleaned.length) throw new Error("转写内容不能为空。");
    detail.transcript = {
      ...detail.transcript,
      segments: cleaned,
      text: cleaned.map((s) => s.text).join("\n"),
      edited: true,
    };
    updateSummary(id, { wordCount: countWords(detail.transcript.text), notice: "转写已保存。如果修改较大，可以重新生成纪要。" });
    return structuredClone(detail);
  },

  async retryRecording(id: string): Promise<void> {
    const detail = state.details[id];
    if (!detail) throw new Error("录音不存在或已被删除。");
    if (detail.transcript) {
      schedulePipeline(id, "summarize", { templateId: detail.minutes?.templateId, preserveTitle: true, forceSummarize: true });
    } else {
      updateSummary(id, { error: null, notice: null });
      schedulePipeline(id, "transcribe", { preserveTitle: false });
    }
  },

  async regenerateMinutes(id: string, templateId?: string | null): Promise<void> {
    const detail = state.details[id];
    if (!detail) throw new Error("录音不存在或已被删除。");
    if (!detail.transcript) throw new Error("还没有转写内容，请先生成转写。");
    schedulePipeline(id, "summarize", { templateId: templateId ?? state.settings.defaultTemplate, preserveTitle: true, forceSummarize: true });
  },

  async transcribeRecording(id: string): Promise<void> {
    const detail = state.details[id];
    if (!detail) throw new Error("录音不存在或已被删除。");
    if (!detail.summary.hasAudio) throw new Error("找不到音频文件，无法重新转写。");
    schedulePipeline(id, "retranscribe", { templateId: detail.minutes?.templateId, preserveTitle: true, forceSummarize: Boolean(detail.minutes) });
  },

  async deleteRecordingAudio(id: string): Promise<RecordingDetail> {
    const detail = state.details[id];
    if (!detail) throw new Error("录音不存在或已被删除。");
    detail.summary.hasAudio = false;
    detail.summary.updatedAt = new Date().toISOString();
    state.recordings[id] = detail.summary;
    detail.audioPath = "";
    emit("recording:updated", detail.summary);
    return detail;
  },

  async storageUsage() {
    const modelBytes = MODEL_CATALOG.filter((model) => state.modelsInstalled[model.id])
      .reduce((total, model) => total + model.sizeMb * 1024 * 1024, 0);
    const audioBytes = Object.values(state.recordings).filter((record) => record.hasAudio)
      .reduce((total, record) => total + Math.round(record.durationMs * 4), 0);
    return { totalBytes: modelBytes + audioBytes, modelBytes, audioBytes };
  },

  async hasSavedKey(providerId: string, cloud: boolean) {
    return Boolean((cloud ? state.cloudKeys : state.agentKeys)[providerId]);
  },

  async renderMinutes(id: string, format: ExportFormat): Promise<string> {
    const detail = state.details[id];
    if (!detail?.minutes) throw new Error("还没有生成纪要，先生成后再导出。");
    return format === "html" ? buildDemoHtml(detail.minutes, detail.summary) : buildDemoMarkdown(detail.minutes, detail.summary);
  },

  async exportMinutesFile(id: string, format: ExportFormat, defaultName: string): Promise<ExportResult | null> {
    if (format === "docx") throw new Error("请在声笺桌面应用中导出Word。");
    const detail = state.details[id];
    if (!detail?.minutes) throw new Error("还没有生成纪要，先生成后再导出。");
    const content = format === "html" ? buildDemoHtml(detail.minutes, detail.summary) : buildDemoMarkdown(detail.minutes, detail.summary);
    const filename = `${defaultName}.${format === "html" ? "html" : "md"}`;
    const blob = new Blob([content], { type: format === "html" ? "text/html;charset=utf-8" : "text/markdown;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    return { path: filename, opened: false };
  },

  async openPath(path: string): Promise<void> {
    void path;
  },

  async revealPath(path: string): Promise<void> {
    void path;
  },

  async saveAgentSettings(payload: SaveAgentPayload): Promise<Bootstrap> {
    await delay(120);
    const a = payload.agent;
    if (a.kind === "cli") {
      if (!a.cliCommand.trim()) throw new Error("请填写命令行 Agent 命令，例如：claude -p --output-format text");
    } else {
      if (!a.baseUrl.trim() || !a.model.trim()) throw new Error("请填写接口地址与模型名称。");
    }
    state.settings.agent = { ...a };
    state.settings.autoSummarize = payload.autoSummarize;
    state.settings.defaultTemplate = payload.defaultTemplate;
    if (payload.clearApiKey) {
      delete state.agentKeys[a.providerId];
    } else if (payload.apiKey?.trim()) {
      state.agentKeys[a.providerId] = true;
    }
    return snapshot();
  },

  async saveTranscriptionSettings(payload: SaveTranscriptionPayload): Promise<Bootstrap> {
    await delay(120);
    const t = payload.transcription;
    if (t.engine === "cloud" && (!t.cloudBaseUrl.trim() || !t.cloudModel.trim())) {
      throw new Error("云端转写需要填写接口地址与模型名称。");
    }
    if (t.customModelPath.trim()) {
      // Demo accepts any non-empty path that looks like a model file.
      if (!/\.(bin|gguf)$/i.test(t.customModelPath.trim())) {
        throw new Error("自定义模型文件需要是 .bin 或 .gguf 文件。");
      }
    }
    state.settings.transcription = { ...t };
    if (payload.clearCloudApiKey) delete state.cloudKeys[t.cloudProviderId];
    else if (payload.cloudApiKey?.trim()) state.cloudKeys[t.cloudProviderId] = true;
    return snapshot();
  },

  async saveShortcuts(payload: SaveShortcutsPayload): Promise<Bootstrap> {
    await delay(100);
    state.settings.shortcuts = normalizeShortcuts(payload.shortcuts);
    return snapshot();
  },

  async setShortcutCapture(active: boolean): Promise<void> {
    shortcutCaptureActive = active;
  },

  async savePreferences(payload: SavePreferencesPayload): Promise<Bootstrap> {
    await delay(60);
    state.settings.livePreview = payload.livePreview;
    state.settings.showMenuBarIcon = payload.showMenuBarIcon;
    state.settings.showDockIcon = payload.showDockIcon;
    return snapshot();
  },

  async testAgent(config: AgentConfig, apiKey?: string | null): Promise<TestResult> {
    await delay(780);
    const started = performance.now();
    if (config.kind !== "cli") {
      if (!config.baseUrl.trim() || !config.model.trim()) {
        return { ok: false, latencyMs: 0, message: "请先填写接口地址与模型名称。" };
      }
      try {
        new URL(config.baseUrl);
      } catch {
        return { ok: false, latencyMs: 0, message: "接口地址格式不正确。" };
      }
      const stored = hasDemoAgentKey(config.providerId);
      if (config.requiresKey && !apiKey?.trim() && !stored) {
        return { ok: false, latencyMs: 0, message: `尚未配置 ${config.displayName} 的 API Key。请填写 API Key，或设置环境变量后再试。` };
      }
      if (config.baseUrl.includes("invalid")) {
        return { ok: false, latencyMs: 420, message: "无法连接到平台：无法建立连接，请检查网络或接口地址。" };
      }
    }
    if (config.kind === "cli" && !config.cliCommand.trim()) {
      return { ok: false, latencyMs: 0, message: "请填写命令行 Agent 命令。" };
    }
    const latency = Math.round(320 + Math.random() * 420 + (performance.now() - started));
    return { ok: true, latencyMs: latency, message: `连接成功，${config.displayName} 响应正常。` };
  },

  async listAgentModels(config: AgentConfig, apiKey?: string | null): Promise<string[]> {
    await delay(620);
    if (config.kind === "cli") throw new Error("命令行 Agent 不需要选择模型；请在命令中指定模型参数。");
    const stored = hasDemoAgentKey(config.providerId);
    if (config.requiresKey && !apiKey?.trim() && !stored) throw new Error(`尚未配置 ${config.displayName} 的 API Key。`);
    const lists: Record<string, string[]> = {
      deepseek: ["deepseek-chat", "deepseek-reasoner"],
      qwen: ["qwen-plus", "qwen-max", "qwen-turbo", "qwen3-235b-a22b"],
      kimi: ["kimi-latest", "kimi-k2-0905-preview", "moonshot-v1-32k"],
      zhipu: ["glm-4-plus", "glm-4-air", "glm-4-flash"],
      doubao: ["ep-20261215000000-demo"],
      siliconflow: ["deepseek-ai/DeepSeek-V3", "Qwen/Qwen3-235B-A22B", "THUDM/GLM-4-9B-0414"],
      openai: ["gpt-4o-mini", "gpt-4o", "gpt-4.1-mini"],
      openrouter: ["openai/gpt-4o-mini", "anthropic/claude-sonnet-4.5", "google/gemini-2.5-flash"],
      anthropic: ["claude-sonnet-4-5", "claude-opus-4-1", "claude-haiku-4-5"],
      gemini: ["gemini-2.5-flash", "gemini-2.5-pro"],
      ollama: ["qwen2.5:7b", "llama3.1:8b", "deepseek-r1:8b"],
      lmstudio: ["local-model", "qwen2.5-7b-instruct"],
    };
    if (config.providerId === "custom") {
      throw new Error("自定义平台无法列出模型，请直接填写模型名称。");
    }
    return lists[config.providerId] ?? ["default-model"];
  },

  async downloadModel(modelId: string): Promise<void> {
    const model = MODEL_CATALOG.find((m) => m.id === modelId);
    if (!model) throw new Error(`未知的模型：${modelId}`);
    if (state.modelsInstalled[modelId]) {
      emit("model:progress", { modelId, status: "done", downloaded: 0, total: 0, percent: 100, message: "模型已存在" });
      return;
    }
    if (downloadingModels.has(modelId)) throw new Error("该模型正在下载中。");
    downloadingModels.add(modelId);
    cancelledModels.delete(modelId);
    const total = model.sizeMb * 1024 * 1024;
    const durationMs = 2600 + Math.random() * 600;
    const startedAt = performance.now();
    const timer = window.setInterval(() => {
      if (cancelledModels.has(modelId)) {
        window.clearInterval(timer);
        downloadingModels.delete(modelId);
        emit("model:progress", { modelId, status: "cancelled", downloaded: 0, total, percent: 0, message: "已取消下载" });
        return;
      }
      const t = Math.min(1, (performance.now() - startedAt) / durationMs);
      const eased = 1 - Math.pow(1 - t, 2.2);
      const downloaded = Math.round(total * eased);
      const progress: ModelProgress = {
        modelId,
        status: "downloading",
        downloaded,
        total,
        percent: Math.min(99.5, eased * 100),
        message: t < 0.12 ? "正在连接模型仓库…" : null,
      };
      emit("model:progress", progress);
      if (t >= 1) {
        window.clearInterval(timer);
        downloadingModels.delete(modelId);
        state.modelsInstalled[modelId] = true;
        emit("model:progress", { modelId, status: "done", downloaded: total, total, percent: 100, message: "模型下载完成" });
      }
    }, 140);
  },

  async cancelModelDownload(modelId: string): Promise<void> {
    if (!downloadingModels.has(modelId)) throw new Error("该模型当前没有在下载。");
    cancelledModels.add(modelId);
  },

  async deleteModel(modelId: string): Promise<Bootstrap> {
    await delay(120);
    if (state.settings.transcription.engine === "local" && state.settings.transcription.localModelId === modelId && !state.settings.transcription.customModelPath.trim()) {
      throw new Error("当前正在使用这个模型。请先切换到其他模型，再删除它。");
    }
    if (downloadingModels.has(modelId)) throw new Error("模型正在下载中，请先取消下载后再删除。");
    state.modelsInstalled[modelId] = false;
    return snapshot();
  },

  subscribe<K extends keyof AppEvents>(event: K, handler: (payload: AppEvents[K]) => void): () => void {
    return on(event, handler);
  },

  audioSrc(): string {
    return "";
  },
};

let shortcutCaptureActive = false;
export function isShortcutCaptureActive(): boolean {
  return shortcutCaptureActive;
}

const downloadingModels = new Set<string>();
const cancelledModels = new Set<string>();

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, ms));
}

// ---------- Demo exports ----------
function buildDemoMarkdown(doc: MinutesDocument, summary: RecordingSummary): string {
  const lines: string[] = [`# ${doc.title}`, "", `> ${doc.summary}`, ""];
  if (doc.highlights.length) {
    lines.push("## 要点", "", ...doc.highlights.map((h) => `- ${h}`), "");
  }
  if (doc.decisions.length) {
    lines.push("## 已定事项", "", ...doc.decisions.map((d) => `- ${d}`), "");
  }
  if (doc.actionItems.length) {
    lines.push("## 下一步", "");
    doc.actionItems.forEach((a) => {
      const meta = [a.owner ? `负责人：${a.owner}` : "", a.due ? `期限：${a.due}` : ""].filter(Boolean).join("，");
      lines.push(`- [${a.done ? "x" : " "}] ${a.task}${meta ? `（${meta}）` : ""}`);
    });
    lines.push("");
  }
  if (doc.topics.length) {
    lines.push("## 议题脉络", "");
    doc.topics.forEach((t) => {
      lines.push(`### ${t.title}${t.timestamp ? ` · ${t.timestamp}` : ""}`, "", ...t.points.map((p) => `- ${p}`), "");
    });
  }
  if (doc.quotes.length) {
    lines.push("## 原声摘录", "");
    doc.quotes.forEach((q) => lines.push(`> “${q.text}”${q.timestamp ? `（${q.timestamp}）` : ""}`, ""));
  }
  if (doc.closingNote) lines.push("## 备注", "", doc.closingNote, "");
  lines.push("---", `由 ${doc.generatedBy} 生成 · ${dateTimeLabel(doc.generatedAt)} · AI 整理可能有误，请核对关键信息。`);
  lines.push(`录音来源：${SOURCE_LABEL[summary.source]} · 时长 ${formatDuration(summary.durationMs)}`);
  return lines.join("\n");
}

function esc(input: string): string {
  return input.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

function buildDemoHtml(doc: MinutesDocument, summary: RecordingSummary): string {
  const actions = doc.actionItems.length
    ? `<section class="card"><h2>行动项</h2><ul class="tasks">${doc.actionItems.map((a) => `<li><label><input type="checkbox" ${a.done ? "checked" : ""}><span>${esc(a.task)}</span></label>${a.owner ? `<em>${esc(a.owner)}</em>` : ""}${a.due ? `<em>${esc(a.due)}</em>` : ""}</li>`).join("")}</ul></section>`
    : "";
  const highlights = doc.highlights.length ? `<section class="card"><h2>要点</h2><ul>${doc.highlights.map((h) => `<li>${esc(h)}</li>`).join("")}</ul></section>` : "";
  const decisions = doc.decisions.length ? `<section class="card"><h2>已定事项</h2><ul>${doc.decisions.map((d) => `<li>${esc(d)}</li>`).join("")}</ul></section>` : "";
  const topics = doc.topics.length ? `<section class="card"><h2>议题脉络</h2>${doc.topics.map((t) => `<h3>${esc(t.title)}${t.timestamp ? ` <small>${esc(t.timestamp)}</small>` : ""}</h3><ul>${t.points.map((p) => `<li>${esc(p)}</li>`).join("")}</ul>`).join("")}</section>` : "";
  const quotes = doc.quotes.length ? `<section class="card"><h2>原声摘录</h2>${doc.quotes.map((q) => `<blockquote>“${esc(q.text)}”${q.timestamp ? ` <cite>${esc(q.timestamp)}</cite>` : ""}</blockquote>`).join("")}</section>` : "";
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(doc.title)} · 声笺纪要</title><style>
:root{--bg:#F3F4F6;--surface:#fff;--ink:#1D1D1F;--ink2:#555A63;--accent:#2848D8;--line:rgba(29,29,31,.09)}
@media(prefers-color-scheme:dark){:root{--bg:#111214;--surface:#1B1D21;--ink:#F5F5F7;--ink2:#B9BDC6;--accent:#98A9FF;--line:rgba(255,255,255,.09)}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--ink);font:15px/1.7 -apple-system,BlinkMacSystemFont,"PingFang SC",sans-serif}.wrap{max-width:900px;margin:0 auto;padding:40px 24px 64px}.hero,.card{background:var(--surface);border:1px solid var(--line);border-radius:20px;padding:26px 28px;margin-bottom:16px}.eyebrow{color:var(--accent);font-size:12px;font-weight:700;letter-spacing:.08em;margin:0 0 8px}h1{font-size:34px;line-height:1.25;margin:0 0 14px;font-family:ui-rounded,"SF Pro Rounded",-apple-system,sans-serif}h2{font-size:17px;margin:0 0 12px}h3{font-size:15px;margin:16px 0 4px}h3 small{color:var(--accent);font-family:ui-monospace,monospace;font-weight:600}.lede{color:var(--ink2);font-size:16px;margin:0 0 16px}.meta{display:flex;gap:8px;flex-wrap:wrap}.chip{font-size:12px;font-weight:600;border:1px solid var(--line);border-radius:99px;padding:4px 11px;color:var(--ink2)}.grid{display:grid;grid-template-columns:1.4fr 1fr;gap:16px;align-items:start}@media(max-width:760px){.grid{grid-template-columns:1fr}}ul{padding-left:20px;margin:8px 0;color:var(--ink2)}li{margin:5px 0}.tasks{list-style:none;padding:0}.tasks li{display:flex;gap:8px;align-items:center;flex-wrap:wrap;color:var(--ink)}.tasks label{display:flex;gap:8px;align-items:center;flex:1;min-width:220px}.tasks em{font-style:normal;font-size:11.5px;color:var(--ink2);border:1px solid var(--line);border-radius:99px;padding:2px 8px}input:checked+span{text-decoration:line-through;color:var(--ink2)}blockquote{margin:0 0 12px;padding-left:14px;border-left:3px solid var(--accent)}cite{font-style:normal;color:var(--ink2);font-family:ui-monospace,monospace;font-size:12px}.foot{color:var(--ink2);font-size:12px;margin-top:20px}
</style></head><body><div class="wrap"><header class="hero"><p class="eyebrow">AI 纪要 · ${esc(TEMPLATES.find((t) => t.id === doc.templateId)?.name ?? "会议纪要")}</p><h1>${esc(doc.title)}</h1><p class="lede">${esc(doc.summary)}</p><div class="meta"><span class="chip">${esc(SOURCE_LABEL[summary.source])}</span><span class="chip">${esc(formatDurationLong(summary.durationMs))}</span><span class="chip">${esc(dateTimeLabel(summary.createdAt))}</span></div></header>${actions}<div class="grid"><div>${highlights}${topics}${quotes}</div><div>${decisions}${doc.closingNote ? `<section class="card"><h2>备注与待确认</h2><p>${esc(doc.closingNote)}</p></section>` : ""}</div></div><p class="foot">由 ${esc(doc.generatedBy)} 整理 · ${esc(dateTimeLabel(doc.generatedAt))} · AI 整理可能有误，请核对关键数字、姓名与承诺。原始音频与完整转写保留在声笺 Sonora 中。</p></div><script>document.querySelectorAll('.tasks input').forEach(function(c){c.addEventListener('change',function(){c.parentElement.style.textDecoration=c.checked?'line-through':'none'})})</script></body></html>`;
}
