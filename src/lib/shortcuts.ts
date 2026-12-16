import type { Shortcuts } from "./types";

export type ShortcutId =
  | "global.toggleWindow"
  | "global.toggleRecording"
  | "app.newRecording"
  | "app.importAudio"
  | "app.search"
  | "app.generateMinutes"
  | "app.copySummary"
  | "app.exportHtml"
  | "app.showSummary"
  | "app.showTranscript";

export interface ShortcutMeta {
  id: ShortcutId;
  scope: "global" | "app";
  label: string;
  description: string;
}

export const SHORTCUT_ACTIONS: ShortcutMeta[] = [
  { id: "global.toggleWindow", scope: "global", label: "显示 / 隐藏声笺", description: "声笺在后台时也能唤出或收起主窗口。" },
  { id: "global.toggleRecording", scope: "global", label: "开始 / 完成录音", description: "在任意应用里开始或结束一段录音。" },
  { id: "app.newRecording", scope: "app", label: "新建录音", description: "打开录音工作台，选择来源。" },
  { id: "app.importAudio", scope: "app", label: "导入音频", description: "选择一个或多个音频 / 视频文件生成纪要。" },
  { id: "app.search", scope: "app", label: "搜索纪要", description: "回到纪要列表并聚焦搜索框。" },
  { id: "app.generateMinutes", scope: "app", label: "生成纪要", description: "在详情页重新生成当前纪要。" },
  { id: "app.copySummary", scope: "app", label: "复制纪要", description: "复制当前纪要的 Markdown 文本。" },
  { id: "app.exportHtml", scope: "app", label: "导出网页", description: "把当前纪要导出为可分享的独立 HTML。" },
  { id: "app.showSummary", scope: "app", label: "显示纪要", description: "在详情页切到「纪要」。" },
  { id: "app.showTranscript", scope: "app", label: "显示转写", description: "在详情页切到「转写」。" },
];

export function shortcutMeta(id: ShortcutId): ShortcutMeta {
  return SHORTCUT_ACTIONS.find((a) => a.id === id)!;
}

export function getShortcut(shortcuts: Shortcuts, id: ShortcutId): string {
  const [scope, key] = id.split(".") as ["global" | "app", string];
  return (shortcuts[scope] as unknown as Record<string, string>)[key] ?? "";
}

export function setShortcut(shortcuts: Shortcuts, id: ShortcutId, value: string): Shortcuts {
  const [scope, key] = id.split(".") as ["global" | "app", string];
  return {
    ...shortcuts,
    [scope]: { ...shortcuts[scope], [key]: value },
  };
}

const MODIFIER_ALIASES: Record<string, "primary" | "alt" | "shift"> = {
  cmdorctrl: "primary",
  commandorcontrol: "primary",
  cmd: "primary",
  command: "primary",
  ctrl: "primary",
  control: "primary",
  alt: "alt",
  option: "alt",
  opt: "alt",
  shift: "shift",
};

const KEY_ALIASES: Record<string, string> = {
  RETURN: "ENTER",
  ESC: "ESCAPE",
  " ": "SPACE",
};

const ALLOWED_KEYS = new Set([
  "SPACE", "ENTER", "PERIOD", "COMMA", "SLASH", "SEMICOLON", "QUOTE", "BRACKETLEFT",
  "BRACKETRIGHT", "MINUS", "EQUAL", "BACKQUOTE", "UP", "DOWN", "LEFT", "RIGHT", "HOME", "END",
  "PAGEUP", "PAGEDOWN", "DELETE", "BACKSPACE", "F1", "F2", "F3", "F4", "F5", "F6", "F7", "F8",
  "F9", "F10", "F11", "F12",
]);

interface Parsed {
  primary: boolean;
  alt: boolean;
  shift: boolean;
  key: string;
}

function parseAccelerator(input: string): Parsed {
  const raw = input.trim();
  if (!raw) throw new Error("快捷键不能为空。");
  const parts = raw.split("+").map((p) => p.trim()).filter(Boolean);
  if (parts.length === 0) throw new Error(`无法识别快捷键「${input}」。`);
  let primary = false;
  let alt = false;
  let shift = false;
  let key: string | null = null;
  parts.forEach((part, index) => {
    const lower = part.toLowerCase();
    const isLast = index === parts.length - 1;
    if (MODIFIER_ALIASES[lower]) {
      if (isLast) throw new Error("快捷键需要包含一个非修饰键。");
      const role = MODIFIER_ALIASES[lower];
      if (role === "primary") primary = true;
      if (role === "alt") alt = true;
      if (role === "shift") shift = true;
    } else {
      if (!isLast || key !== null) throw new Error(`无法识别快捷键「${input}」。`);
      key = normalizeKey(part);
    }
  });
  if (!key) throw new Error("快捷键需要包含一个非修饰键。");
  return { primary, alt, shift, key };
}

function normalizeKey(part: string): string {
  const upper = part.trim().toUpperCase();
  const alias = KEY_ALIASES[upper] ?? upper;
  if (alias.length === 1) {
    const ch = alias;
    if (/[A-Z0-9]/.test(ch)) return ch;
    const punctuation: Record<string, string> = {
      ",": "COMMA", ".": "PERIOD", "/": "SLASH", ";": "SEMICOLON", "'": "QUOTE",
      "[": "BRACKETLEFT", "]": "BRACKETRIGHT", "-": "MINUS", "=": "EQUAL", "`": "BACKQUOTE",
    };
    if (punctuation[ch]) return punctuation[ch];
    throw new Error(`不支持的按键「${part}」。`);
  }
  if (ALLOWED_KEYS.has(alias)) return alias;
  throw new Error(`不支持的按键「${part}」。`);
}

function canonical(parsed: Parsed): string {
  const parts: string[] = [];
  if (parsed.primary) parts.push("CmdOrCtrl");
  if (parsed.alt) parts.push("Alt");
  if (parsed.shift) parts.push("Shift");
  parts.push(parsed.key);
  return parts.join("+");
}

export interface AcceleratorValidation {
  ok: boolean;
  normalized?: string;
  error?: string;
}

/** Mirrors the Rust-side rules; used while recording and before saving. */
export function validateAccelerator(input: string): AcceleratorValidation {
  try {
    const parsed = parseAccelerator(input);
    const isFn = /^F([1-9]|1[0-2])$/.test(parsed.key);
    if (!parsed.primary && !parsed.alt && !parsed.shift && !isFn) {
      return { ok: false, error: "快捷键至少需要一个修饰键（⌘、⌥、⌃ 或 ⇧）。" };
    }
    if (parsed.key === "ESCAPE") {
      return { ok: false, error: "Esc 保留给取消操作，不能设为快捷键。" };
    }
    if (parsed.key === "SPACE" && !parsed.primary && !parsed.alt) {
      return { ok: false, error: "Space 快捷键需要搭配 ⌘ 或 ⌥。" };
    }
    const reservedPlain = parsed.primary && !parsed.alt && !parsed.shift &&
      ["H", "M", "W", "TAB", "SPACE", "BACKQUOTE", "COMMA"].includes(parsed.key);
    const reservedLogout = parsed.primary && !parsed.alt && parsed.key === "Q";
    if (reservedPlain || reservedLogout) {
      return { ok: false, error: `⌘${parsed.key} 是系统或应用的标准快捷键，已被保留。` };
    }
    return { ok: true, normalized: canonical(parsed) };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

export function normalizeAccelerator(input: string): string {
  const result = validateAccelerator(input);
  if (!result.ok || !result.normalized) throw new Error(result.error ?? "快捷键无效。");
  return result.normalized;
}

/** Validates all shortcuts and returns a normalized copy. Throws on conflict or invalid keys. */
export function normalizeShortcuts(shortcuts: Shortcuts): Shortcuts {
  const seen = new Map<string, ShortcutMeta>();
  const next: Shortcuts = { global: { ...shortcuts.global }, app: { ...shortcuts.app } };
  for (const meta of SHORTCUT_ACTIONS) {
    const raw = getShortcut(shortcuts, meta.id);
    const result = validateAccelerator(raw);
    if (!result.ok || !result.normalized) {
      throw new Error(`${meta.label}：${result.error ?? "快捷键无效。"}`);
    }
    const existing = seen.get(result.normalized);
    if (existing) {
      throw new Error(`快捷键冲突：「${meta.label}」与「${existing.label}」重复使用了 ${displayShortcutText(result.normalized)}。`);
    }
    seen.set(result.normalized, meta);
    const [scope, key] = meta.id.split(".") as ["global" | "app", string];
    (next[scope] as unknown as Record<string, string>)[key] = result.normalized;
  }
  return next;
}

const MODIFIER_KEYS = new Set(["Meta", "Control", "Alt", "Shift", "CapsLock", "Fn", "OS"]);

function keyFromCode(e: KeyboardEvent): string | null {
  const code = e.code || "";
  if (/^Key[A-Z]$/.test(code)) return code.slice(3);
  if (/^Digit[0-9]$/.test(code)) return code.slice(5);
  if (/^F([1-9]|1[0-2])$/.test(code)) return code;
  const map: Record<string, string> = {
    Space: "SPACE",
    Enter: "ENTER",
    NumpadEnter: "ENTER",
    Comma: "COMMA",
    Period: "PERIOD",
    Slash: "SLASH",
    Semicolon: "SEMICOLON",
    Quote: "QUOTE",
    BracketLeft: "BRACKETLEFT",
    BracketRight: "BRACKETRIGHT",
    Minus: "MINUS",
    Equal: "EQUAL",
    Backquote: "BACKQUOTE",
    ArrowUp: "UP",
    ArrowDown: "DOWN",
    ArrowLeft: "LEFT",
    ArrowRight: "RIGHT",
    Home: "HOME",
    End: "END",
    PageUp: "PAGEUP",
    PageDown: "PAGEDOWN",
    Delete: "DELETE",
    Backspace: "BACKSPACE",
    Tab: "TAB",
  };
  return map[code] ?? null;
}

/** Converts a keydown event into a canonical accelerator, or null for bare modifier keys. */
export function acceleratorFromEvent(e: KeyboardEvent): string | null {
  if (MODIFIER_KEYS.has(e.key)) return null;
  const key = keyFromCode(e);
  if (!key) return null;
  const parsed: Parsed = {
    primary: e.metaKey || e.ctrlKey,
    alt: e.altKey,
    shift: e.shiftKey,
    key,
  };
  return canonical(parsed);
}

const KEY_DISPLAY: Record<string, string> = {
  SPACE: "Space",
  ENTER: "↩",
  COMMA: ",",
  PERIOD: ".",
  SLASH: "/",
  SEMICOLON: ";",
  QUOTE: "'",
  BRACKETLEFT: "[",
  BRACKETRIGHT: "]",
  MINUS: "-",
  EQUAL: "=",
  BACKQUOTE: "`",
  UP: "↑",
  DOWN: "↓",
  LEFT: "←",
  RIGHT: "→",
  PAGEUP: "⇞",
  PAGEDOWN: "⇟",
  DELETE: "⌦",
  BACKSPACE: "⌫",
};

/** Keycaps for display: ["⌘", "⇧", "R"]. */
export function displayShortcut(accelerator: string): string[] {
  if (!accelerator) return [];
  const result = validateAccelerator(accelerator);
  if (!result.ok || !result.normalized) return [accelerator];
  const parts = result.normalized.split("+");
  return parts.map((part) => {
    switch (part) {
      case "CmdOrCtrl": return "⌘";
      case "Alt": return "⌥";
      case "Shift": return "⇧";
      default: return KEY_DISPLAY[part] ?? part;
    }
  });
}

export function displayShortcutText(accelerator: string): string {
  return displayShortcut(accelerator).join("");
}

/** Matches a keyboard event against an accelerator using the primary modifier (⌘ / Ctrl). */
export function eventMatchesAccelerator(e: KeyboardEvent, accelerator: string): boolean {
  let parsed: Parsed;
  try {
    parsed = parseAccelerator(accelerator);
  } catch {
    return false;
  }
  const key = keyFromCode(e);
  if (!key || key !== parsed.key) return false;
  const primary = e.metaKey || e.ctrlKey;
  return (
    primary === parsed.primary &&
    e.altKey === parsed.alt &&
    e.shiftKey === parsed.shift
  );
}
