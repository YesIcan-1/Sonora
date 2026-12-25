import { convertFileSrc, invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { writeText } from "@tauri-apps/plugin-clipboard-manager";
import { open as openDialog, save as saveDialog } from "@tauri-apps/plugin-dialog";
import { demoApi } from "./demo";
import type {
  AgentConfig,
  AppEvents,
  Bootstrap,
  ExportFormat,
  ExportResult,
  MeetingStatus,
  ModelProgress,
  RecordingDetail,
  RecordingStartInfo,
  RecordingSummary,
  SaveAgentPayload,
  SavePreferencesPayload,
  SaveShortcutsPayload,
  SaveTranscriptionPayload,
  SourceKind,
  StorageUsage,
  TestResult,
  TranscriptSegment,
} from "./types";

export interface BackendApi {
  bootstrap(): Promise<Bootstrap>;
  detectMeeting(): Promise<MeetingStatus>;
  openTencentMeeting(): Promise<void>;
  startRecording(source: SourceKind, includeMic: boolean): Promise<RecordingStartInfo>;
  pauseRecording(): Promise<void>;
  resumeRecording(): Promise<void>;
  stopRecording(): Promise<RecordingSummary>;
  discardRecording(): Promise<void>;
  importAudio(paths: string[]): Promise<string[]>;
  getRecording(id: string): Promise<RecordingDetail>;
  deleteRecording(id: string): Promise<void>;
  deleteRecordingAudio(id: string): Promise<RecordingDetail>;
  storageUsage(): Promise<StorageUsage>;
  hasSavedKey(providerId: string, cloud: boolean): Promise<boolean>;
  renameRecording(id: string, title: string): Promise<RecordingSummary>;
  setActionDone(id: string, actionId: string, done: boolean): Promise<import("./types").MinutesDocument>;
  saveTranscript(id: string, segments: TranscriptSegment[]): Promise<RecordingDetail>;
  retryRecording(id: string): Promise<void>;
  regenerateMinutes(id: string, templateId?: string | null): Promise<void>;
  transcribeRecording(id: string): Promise<void>;
  renderMinutes(id: string, format: ExportFormat): Promise<string>;
  exportMinutesFile(id: string, format: ExportFormat, defaultName: string): Promise<ExportResult | null>;
  openPath(path: string): Promise<void>;
  revealPath(path: string): Promise<void>;
  saveAgentSettings(payload: SaveAgentPayload): Promise<Bootstrap>;
  saveTranscriptionSettings(payload: SaveTranscriptionPayload): Promise<Bootstrap>;
  saveShortcuts(payload: SaveShortcutsPayload): Promise<Bootstrap>;
  setShortcutCapture(active: boolean): Promise<void>;
  savePreferences(payload: SavePreferencesPayload): Promise<Bootstrap>;
  testAgent(config: AgentConfig, apiKey?: string | null): Promise<TestResult>;
  listAgentModels(config: AgentConfig, apiKey?: string | null): Promise<string[]>;
  downloadModel(modelId: string): Promise<void>;
  cancelModelDownload(modelId: string): Promise<void>;
  deleteModel(modelId: string): Promise<Bootstrap>;
  subscribe<K extends keyof AppEvents>(event: K, handler: (payload: AppEvents[K]) => void): Promise<() => void>;
  audioSrc(audioPath: string): string;
  pickAudioFiles(): Promise<string[]>;
  pickModelFile(): Promise<string | null>;
  copyText(text: string): Promise<void>;
}

const AUDIO_EXTENSIONS = [
  "wav", "mp3", "m4a", "aac", "flac", "ogg", "opus", "mp4", "mov", "m4v", "mkv", "webm",
  "caf", "aiff", "aif", "wma", "amr", "3gp",
];

export const isTauri =
  typeof window !== "undefined" && "__TAURI_INTERNALS__" in (window as unknown as Record<string, unknown>);

function hiddenFileInput(accept: string, multiple: boolean): Promise<File[]> {
  return new Promise((resolve) => {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = accept;
    input.multiple = multiple;
    input.style.position = "fixed";
    input.style.left = "-9999px";
    document.body.appendChild(input);
    let settled = false;
    const finish = (files: File[]) => {
      if (settled) return;
      settled = true;
      input.remove();
      resolve(files);
    };
    input.addEventListener("change", () => finish(Array.from(input.files ?? [])));
    window.addEventListener(
      "focus",
      () => {
        window.setTimeout(() => finish(Array.from(input.files ?? [])), 350);
      },
      { once: true },
    );
    input.click();
  });
}

async function fallbackCopy(text: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.select();
    try {
      document.execCommand("copy");
    } finally {
      ta.remove();
    }
  }
}

const tauriApi: BackendApi = {
  bootstrap: () => invoke<Bootstrap>("bootstrap"),
  detectMeeting: () => invoke<MeetingStatus>("detect_meeting"),
  openTencentMeeting: () => invoke<void>("open_tencent_meeting"),
  startRecording: (source, includeMic) =>
    invoke<RecordingStartInfo>("start_recording", { source, includeMic }),
  pauseRecording: () => invoke<void>("pause_recording"),
  resumeRecording: () => invoke<void>("resume_recording"),
  stopRecording: () => invoke<RecordingSummary>("stop_recording"),
  discardRecording: () => invoke<void>("discard_recording"),
  importAudio: (paths) => invoke<string[]>("import_audio", { paths }),
  getRecording: (id) => invoke<RecordingDetail>("get_recording", { id }),
  deleteRecording: (id) => invoke<void>("delete_recording", { id }),
  deleteRecordingAudio: (id) => invoke<RecordingDetail>("delete_recording_audio", { id }),
  storageUsage: () => invoke<StorageUsage>("storage_usage"),
  hasSavedKey: (providerId, cloud) => invoke<boolean>("has_saved_key", { providerId, cloud }),
  renameRecording: (id, title) => invoke<RecordingSummary>("rename_recording", { id, title }),
  setActionDone: (id, actionId, done) =>
    invoke<import("./types").MinutesDocument>("set_action_done", { id, actionId, done }),
  saveTranscript: (id, segments) =>
    invoke<RecordingDetail>("save_transcript", { id, segments }),
  retryRecording: (id) => invoke<void>("retry_recording", { id }),
  regenerateMinutes: (id, templateId) =>
    invoke<void>("regenerate_minutes", { id, templateId: templateId ?? null }),
  transcribeRecording: (id) => invoke<void>("transcribe_recording", { id }),
  renderMinutes: (id, format) => invoke<string>("render_minutes", { id, format }),
  exportMinutesFile: async (id, format, defaultName) => {
    const options = {
      html: { title: "导出纪要网页", name: "网页", ext: "html" },
      markdown: { title: "导出 Markdown", name: "Markdown", ext: "md" },
      docx: { title: "导出Word", name: "Word 文档", ext: "docx" },
    }[format];
    const path = await saveDialog({
      title: options.title,
      defaultPath: `${defaultName}.${options.ext}`,
      filters: [{ name: options.name, extensions: [options.ext] }],
    });
    if (!path) return null;
    const exported = await invoke<string>("export_minutes", { id, format, path });
    return { path: exported, opened: false };
  },
  openPath: (path) => invoke<void>("open_path", { path }),
  revealPath: (path) => invoke<void>("reveal_path", { path }),
  saveAgentSettings: (payload) => invoke<Bootstrap>("save_agent_settings", { payload }),
  saveTranscriptionSettings: (payload) =>
    invoke<Bootstrap>("save_transcription_settings", { payload }),
  saveShortcuts: (payload) => invoke<Bootstrap>("save_shortcuts", { payload }),
  setShortcutCapture: (active) => invoke<void>("set_shortcut_capture", { active }),
  savePreferences: (payload) => invoke<Bootstrap>("save_preferences", { payload }),
  testAgent: (config, apiKey) =>
    invoke<TestResult>("test_agent", { config, apiKey: apiKey ?? null }),
  listAgentModels: (config, apiKey) =>
    invoke<string[]>("list_agent_models", { config, apiKey: apiKey ?? null }),
  downloadModel: (modelId) => invoke<void>("download_model", { modelId }),
  cancelModelDownload: (modelId) => invoke<void>("cancel_model_download", { modelId }),
  deleteModel: (modelId) => invoke<Bootstrap>("delete_model", { modelId }),
  subscribe: async (event, handler) => {
    const unlisten = await listen(event, (e) => handler(e.payload as AppEvents[typeof event]));
    return unlisten;
  },
  audioSrc: (audioPath) => (audioPath ? convertFileSrc(audioPath) : ""),
  pickAudioFiles: async () => {
    const selected = await openDialog({
      title: "选择音频或视频文件",
      multiple: true,
      directory: false,
      filters: [{ name: "音频或视频", extensions: AUDIO_EXTENSIONS }],
    });
    if (!selected) return [];
    return Array.isArray(selected) ? selected : [selected];
  },
  pickModelFile: async () => {
    const selected = await openDialog({
      title: "选择 Whisper 模型文件",
      multiple: false,
      directory: false,
      filters: [{ name: "Whisper 模型", extensions: ["bin", "gguf"] }],
    });
    if (!selected) return null;
    return Array.isArray(selected) ? selected[0] ?? null : selected;
  },
  copyText: (text) => writeText(text),
};

const demoBridge: BackendApi = {
  bootstrap: () => demoApi.bootstrap(),
  detectMeeting: () => demoApi.detectMeeting(),
  openTencentMeeting: () => demoApi.openTencentMeeting(),
  startRecording: (source, includeMic) => demoApi.startRecording(source, includeMic),
  pauseRecording: () => demoApi.pauseRecording(),
  resumeRecording: () => demoApi.resumeRecording(),
  stopRecording: () => demoApi.stopRecording(),
  discardRecording: () => demoApi.discardRecording(),
  importAudio: (paths) => demoApi.importAudio(paths),
  getRecording: (id) => demoApi.getRecording(id),
  deleteRecording: (id) => demoApi.deleteRecording(id),
  deleteRecordingAudio: (id) => demoApi.deleteRecordingAudio(id),
  storageUsage: () => demoApi.storageUsage(),
  hasSavedKey: (providerId, cloud) => demoApi.hasSavedKey(providerId, cloud),
  renameRecording: (id, title) => demoApi.renameRecording(id, title),
  setActionDone: (id, actionId, done) => demoApi.setActionDone(id, actionId, done),
  saveTranscript: (id, segments) => demoApi.saveTranscript(id, segments),
  retryRecording: (id) => demoApi.retryRecording(id),
  regenerateMinutes: (id, templateId) => demoApi.regenerateMinutes(id, templateId),
  transcribeRecording: (id) => demoApi.transcribeRecording(id),
  renderMinutes: (id, format) => demoApi.renderMinutes(id, format),
  exportMinutesFile: (id, format, defaultName) => demoApi.exportMinutesFile(id, format, defaultName),
  openPath: (path) => demoApi.openPath(path),
  revealPath: (path) => demoApi.revealPath(path),
  saveAgentSettings: (payload) => demoApi.saveAgentSettings(payload),
  saveTranscriptionSettings: (payload) => demoApi.saveTranscriptionSettings(payload),
  saveShortcuts: (payload) => demoApi.saveShortcuts(payload),
  setShortcutCapture: (active) => demoApi.setShortcutCapture(active),
  savePreferences: (payload) => demoApi.savePreferences(payload),
  testAgent: (config, apiKey) => demoApi.testAgent(config, apiKey),
  listAgentModels: (config, apiKey) => demoApi.listAgentModels(config, apiKey),
  downloadModel: (modelId) => demoApi.downloadModel(modelId),
  cancelModelDownload: (modelId) => demoApi.cancelModelDownload(modelId),
  deleteModel: (modelId) => demoApi.deleteModel(modelId),
  subscribe: async (event, handler) => demoApi.subscribe(event, handler),
  audioSrc: () => "",
  pickAudioFiles: async () => {
    const accept = AUDIO_EXTENSIONS.map((e) => `.${e}`).join(",");
    const files = await hiddenFileInput(accept, true);
    return files.map((f) => f.name);
  },
  pickModelFile: async () => {
    const files = await hiddenFileInput(".bin,.gguf", false);
    return files[0]?.name ?? null;
  },
  copyText: (text) => fallbackCopy(text),

};

export const api: BackendApi = isTauri ? tauriApi : demoBridge;

export function errorMessage(err: unknown): string {
  if (typeof err === "string") return err;
  if (err instanceof Error) return err.message;
  if (err && typeof err === "object" && "message" in err) return String((err as { message: unknown }).message);
  return "发生未知错误，请重试。";
}

export { isShortcutCaptureActive } from "./demo";
export type { ModelProgress };
