import type { RecordingStatus, RecordingSummary, SourceKind } from "./types";

export function formatClock(ms: number, withHours = false): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const mm = String(m).padStart(2, "0");
  const ss = String(s).padStart(2, "0");
  if (withHours || h > 0) return `${String(h).padStart(2, "0")}:${mm}:${ss}`;
  return `${mm}:${ss}`;
}

/** 45:12 / 1:02:33 for lists and players; always at least MM:SS. */
export function formatDuration(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h > 0) return `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

export function formatDurationLong(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h > 0) return `${h} 小时 ${m} 分钟`;
  if (m > 0) return `${m} 分 ${String(s).padStart(2, "0")} 秒`;
  return `${s} 秒`;
}

export function formatByteSize(bytes: number): string {
  if (bytes >= 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024 / 1024).toFixed(1)} GB`;
  if (bytes >= 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${bytes} B`;
}

export const SOURCE_LABEL: Record<SourceKind, string> = {
  microphone: "外部音频",
  tencent_meeting: "腾讯会议",
  system: "内部音频",
  import: "导入文件",
};

export const STATUS_LABEL: Record<RecordingStatus, string> = {
  recorded: "已保存",
  transcribing: "转写中",
  transcribed: "待生成纪要",
  generating: "整理中",
  ready: "已生成",
  failed: "处理失败",
};

export function isBusyStatus(status: RecordingStatus): boolean {
  return status === "transcribing" || status === "generating";
}

export function languageLabel(code: string): string {
  const map: Record<string, string> = {
    auto: "自动检测",
    zh: "中文",
    en: "English",
    ja: "日本語",
    ko: "한국어",
    yue: "粤语",
    fr: "Français",
    de: "Deutsch",
    es: "Español",
    ru: "Русский",
  };
  return map[code] ?? code.toUpperCase();
}

export function parseDate(iso: string): Date {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? new Date() : d;
}

export function startOfDay(d: Date): number {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
}

export function dayGroupLabel(iso: string, now = new Date()): string {
  const date = parseDate(iso);
  const diffDays = Math.round((startOfDay(now) - startOfDay(date)) / 86400000);
  if (diffDays <= 0) return "今天";
  if (diffDays === 1) return "昨天";
  if (diffDays < 7) return "更早";
  return `${date.getFullYear()}年${date.getMonth() + 1}月${date.getDate()}日`;
}

export function timeLabel(iso: string): string {
  const d = parseDate(iso);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

export function dateTimeLabel(iso: string): string {
  const d = parseDate(iso);
  return `${d.getMonth() + 1}月${d.getDate()}日 ${timeLabel(iso)}`;
}

export function fullDateLabel(iso: string): string {
  const d = parseDate(iso);
  return `${d.getFullYear()}年${d.getMonth() + 1}月${d.getDate()}日 ${timeLabel(iso)}`;
}

export function greetingFor(date = new Date()): string {
  const h = date.getHours();
  if (h < 5) return "夜深了";
  if (h < 11) return "早上好";
  if (h < 14) return "中午好";
  if (h < 18) return "下午好";
  return "晚上好";
}

export function todayHeadline(date = new Date()): string {
  const weekdays = ["星期日", "星期一", "星期二", "星期三", "星期四", "星期五", "星期六"];
  return `${date.getMonth() + 1}月${date.getDate()}日 · ${weekdays[date.getDay()]}`;
}

export function shortLocalNow(date = new Date()): string {
  return `${date.getMonth() + 1}月${date.getDate()}日 ${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
}

export function groupRecordings(recordings: RecordingSummary[]): { label: string; items: RecordingSummary[] }[] {
  const groups: { label: string; items: RecordingSummary[] }[] = [];
  const now = new Date();
  for (const record of recordings) {
    const label = dayGroupLabel(record.createdAt, now);
    const last = groups[groups.length - 1];
    if (last && last.label === label) last.items.push(record);
    else groups.push({ label, items: [record] });
  }
  return groups;
}

/** Deterministic fingerprint-like peaks for list tiles. */
export function miniWave(seed: string, count = 14, min = 0.2, max = 1): number[] {
  let hash = 2166136261;
  for (let i = 0; i < seed.length; i++) {
    hash ^= seed.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  const out: number[] = [];
  for (let i = 0; i < count; i++) {
    hash ^= hash << 13;
    hash ^= hash >>> 17;
    hash ^= hash << 5;
    const n = ((hash >>> 0) % 1000) / 1000;
    const envelope = Math.sin(((i + 0.5) / count) * Math.PI);
    const value = min + (max - min) * (0.35 + 0.65 * n) * (0.55 + 0.45 * envelope);
    out.push(Math.min(max, Math.max(min, value)));
  }
  return out;
}

export function sourceDescription(source: SourceKind): string {
  switch (source) {
    case "microphone": return "用这台 Mac 的内建麦克风录制现场谈话、课程或你的发言";
    case "tencent_meeting": return "采集腾讯会议的声音，可同时录入你的麦克风";
    case "system": return "录制腾讯会议、腾讯视频、网课等电脑里播放的声音，可同时录入你的麦克风";
    case "import": return "从本地音频或视频文件生成纪要";
  }
}
