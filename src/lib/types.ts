export type SourceKind = "microphone" | "tencent_meeting" | "system" | "import";

export type RecordingStatus =
  | "recorded"
  | "transcribing"
  | "transcribed"
  | "generating"
  | "ready"
  | "failed";

export interface RecordingSummary {
  id: string;
  title: string;
  source: SourceKind;
  createdAt: string;
  durationMs: number;
  status: RecordingStatus;
  summary: string;
  wordCount: number;
  topicCount: number;
  actionCount: number;
  actionDoneCount: number;
  agentLabel?: string | null;
  error?: string | null;
  notice?: string | null;
  titleLocked: boolean;
  hasAudio: boolean;
  updatedAt: string;
}

export interface TranscriptSegment {
  startMs: number;
  endMs: number;
  text: string;
}

export interface Transcript {
  text: string;
  language: string;
  engine: string;
  segments: TranscriptSegment[];
  createdAt: string;
  edited: boolean;
}

export interface ActionItem {
  id: string;
  task: string;
  owner?: string | null;
  due?: string | null;
  done: boolean;
}

export interface Topic {
  title: string;
  timestamp?: string | null;
  points: string[];
  discussion?: string | null;
}

export interface Quote {
  text: string;
  timestamp?: string | null;
}

export interface MinutesDocument {
  title: string;
  summary: string;
  highlights: string[];
  decisions: string[];
  actionItems: ActionItem[];
  topics: Topic[];
  quotes: Quote[];
  closingNote?: string | null;
  templateId: string;
  generatedBy: string;
  generatedAt: string;
  rawFallback: boolean;
}

export interface MinutesTemplateInfo {
  id: string;
  name: string;
  description: string;
}

export type AgentKind = "openai_compatible" | "anthropic" | "gemini" | "cli";

export interface AgentConfig {
  providerId: string;
  kind: AgentKind;
  displayName: string;
  baseUrl: string;
  model: string;
  cliCommand: string;
  requiresKey: boolean;
}

export interface AgentPreset {
  id: string;
  name: string;
  group: string;
  kind: AgentKind;
  baseUrl: string;
  model: string;
  cliCommand: string;
  requiresKey: boolean;
  description: string;
  modelPlaceholder: string;
  envVar: string;
}

export interface SttPreset {
  id: string;
  name: string;
  baseUrl: string;
  model: string;
  requiresKey: boolean;
  description: string;
  envVar: string;
}

export type TranscriptionEngineKind = "local" | "cloud";

export interface TranscriptionConfig {
  engine: TranscriptionEngineKind;
  language: string;
  localModelId: string;
  customModelPath: string;
  cloudProviderId: string;
  cloudBaseUrl: string;
  cloudModel: string;
}

export interface GlobalShortcuts {
  toggleWindow: string;
  toggleRecording: string;
}

export interface AppShortcuts {
  newRecording: string;
  importAudio: string;
  search: string;
  generateMinutes: string;
  copySummary: string;
  exportHtml: string;
  showSummary: string;
  showTranscript: string;
}

export interface Shortcuts {
  global: GlobalShortcuts;
  app: AppShortcuts;
}

export interface AppSettings {
  agent: AgentConfig;
  transcription: TranscriptionConfig;
  shortcuts: Shortcuts;
  autoSummarize: boolean;
  defaultTemplate: string;
  livePreview: boolean;
  lastSource: SourceKind;
  showMenuBarIcon: boolean;
  showDockIcon: boolean;
}

export interface ModelInfo {
  id: string;
  name: string;
  fileName: string;
  sizeMb: number;
  description: string;
  badge: string;
  installed: boolean;
  active: boolean;
}

export interface MeetingStatus {
  running: boolean;
  appName: string;
  bundleId: string;
  message?: string | null;
}

export interface ModelProgress {
  modelId: string;
  status: "downloading" | "done" | "error" | "cancelled";
  downloaded: number;
  total: number;
  percent: number;
  message?: string | null;
}

export interface SecretStatus {
  agent: boolean;
  cloudStt: boolean;
}

export interface JobProgress {
  recordingId: string;
  stage: string;
  progress: number;
  message: string;
  active: boolean;
  error?: string | null;
}

export interface RecorderTick {
  elapsedMs: number;
  level: number;
  paused: boolean;
}

export interface LiveTranscriptPreview {
  startMs: number;
  endMs: number;
  text: string;
  partial?: boolean;
}

export interface RecordingStartInfo {
  recordingId: string;
  sessionId: string;
  source: SourceKind;
  displayName: string;
  includesSystemAudio: boolean;
  includesMicrophone: boolean;
  livePreview: boolean;
  inputChannels?: number;
}

export interface RecordingDetail {
  summary: RecordingSummary;
  transcript?: Transcript | null;
  minutes?: MinutesDocument | null;
  audioPath: string;
  waveform: number[];
  recommendedTemplate: string;
}

export interface Bootstrap {
  appVersion: string;
  dataDir: string;
  recordings: RecordingSummary[];
  settings: AppSettings;
  defaultShortcuts: Shortcuts;
  secrets: SecretStatus;
  agentPresets: AgentPreset[];
  sttPresets: SttPreset[];
  templates: MinutesTemplateInfo[];
  models: ModelInfo[];
  agentConfigured: boolean;
  agentSummary: string;
  transcriptionReady: boolean;
  transcriptionSummary: string;
  cloudSttConfigured: boolean;
  customModelActive: boolean;
  meeting: MeetingStatus;
  platform: string;
  progress: Record<string, JobProgress>;
}

export interface TestResult {
  ok: boolean;
  latencyMs: number;
  message: string;
}

export interface SaveAgentPayload {
  agent: AgentConfig;
  autoSummarize: boolean;
  defaultTemplate: string;
  apiKey?: string | null;
  clearApiKey?: boolean;
}

export interface SaveTranscriptionPayload {
  transcription: TranscriptionConfig;
  cloudApiKey?: string | null;
  clearCloudApiKey?: boolean;
}

export interface SaveShortcutsPayload {
  shortcuts: Shortcuts;
}

export interface SavePreferencesPayload {
  livePreview: boolean;
  showMenuBarIcon: boolean;
  showDockIcon: boolean;
}

export interface AppEvents {
  "recording:updated": RecordingSummary;
  "recording:deleted": string;
  "recording:tick": RecorderTick;
  "recording:live": LiveTranscriptPreview;
  "job:progress": JobProgress;
  "model:progress": ModelProgress;
  "shortcut:action": string;
  "menu:action": string;
  "mini:recording-stopped": RecordingSummary;
  "mini:recording-failed": string;
}

export type ExportFormat = "html" | "markdown" | "docx";

export interface StorageUsage {
  totalBytes: number;
  audioBytes: number;
  modelBytes: number;
}

export interface ExportResult {
  path: string;
  opened: boolean;
}
