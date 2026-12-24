import { createContext, useContext } from "react";
import type { Bootstrap, JobProgress, RecordingSummary, SourceKind } from "./lib/types";

export type DetailTab = "minutes" | "minutes-detail" | "transcript";

export type SettingsTab = "agent" | "transcription" | "shortcuts" | "general";

export type View =
  | { name: "home" }
  | { name: "detail"; id: string }
  | { name: "settings"; tab?: SettingsTab };

export interface ToastItem {
  id: number;
  message: string;
  tone: "info" | "success" | "error";
}

export interface ConfirmOptions {
  title: string;
  message: string;
  confirmLabel?: string;
  cancelLabel?: string;
  tone?: "default" | "danger";
}

export interface RecordOverlayRequest {
  autoStart?: boolean;
  preferredSource?: SourceKind;
  nonce: number;
}

export interface AppContextValue {
  bootstrap: Bootstrap | null;
  loading: boolean;
  loadError: string | null;
  recordings: RecordingSummary[];
  progress: Record<string, JobProgress>;
  view: View;
  detailTab: DetailTab;
  recordOverlay: RecordOverlayRequest | null;
  searchSignal: number;
  toggleSignal: number;
  applyBootstrap: (next: Bootstrap) => void;
  refreshBootstrap: () => Promise<void>;
  navigateHome: () => void;
  openDetail: (id: string, tab?: DetailTab) => void;
  openSettings: (tab?: SettingsTab) => void;
  setDetailTab: (tab: DetailTab) => void;
  openRecorder: (opts?: { autoStart?: boolean; preferredSource?: SourceKind }) => void;
  closeRecorder: () => void;
  toast: (message: string, tone?: ToastItem["tone"]) => void;
  confirm: (opts: ConfirmOptions) => Promise<boolean>;
}

export const AppContext = createContext<AppContextValue | null>(null);

export function useApp(): AppContextValue {
  const value = useContext(AppContext);
  if (!value) throw new Error("useApp must be used inside AppContext");
  return value;
}
