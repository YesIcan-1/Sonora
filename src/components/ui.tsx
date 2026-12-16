import {
  Check,
  CheckCircle2,
  CircleAlert,
  FileAudio,
  LoaderCircle,
  Mic,
  Monitor,
  Sparkles,
  Video,
} from "lucide-react";
import type { LucideIcon } from "lucide-react";
import {
  createContext,
  useContext,
  useEffect,
  useId,
  useRef,
  useState,
  type ButtonHTMLAttributes,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { displayShortcut } from "../lib/shortcuts";
import { formatClock, miniWave, SOURCE_LABEL, STATUS_LABEL } from "../lib/format";
import type { RecordingStatus, SourceKind } from "../lib/types";

export function BrandMark({ size = 28 }: { size?: number }) {
  return (
    <span className="brand-mark" style={{ width: size, height: size }} aria-hidden="true">
      <svg viewBox="0 0 64 64" width={size} height={size}>
        <defs>
          <linearGradient id="sonora-brand-g" x1="0" y1="0" x2="1" y2="1">
            <stop offset="0" stopColor="#18203A" />
            <stop offset="0.6" stopColor="#2B49DB" />
            <stop offset="1" stopColor="#4B66FF" />
          </linearGradient>
        </defs>
        <rect x="3" y="3" width="58" height="58" rx="16" fill="url(#sonora-brand-g)" />
        <path
          d="M13.5 33.4c3.4 0 3.1-6.3 6.6-6.3s3.5 10.9 7 10.9 3.4-14.2 6.9-14.2 3.5 12.4 7 12.4 3.4-9 6.9-9 2.7 6.2 3.6 6.2"
          fill="none"
          stroke="#F8F7F2"
          strokeWidth="4.2"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    </span>
  );
}

export function Kbd({ accelerator, className = "" }: { accelerator: string; className?: string }) {
  const keys = displayShortcut(accelerator);
  if (!keys.length) return null;
  return (
    <span className={`kbd-group ${className}`} aria-label={accelerator}>
      {keys.map((k, i) => (
        <kbd key={`${k}-${i}`}>{k}</kbd>
      ))}
    </span>
  );
}

export function WaveMark({
  seed,
  count = 16,
  className = "",
  peaks,
}: {
  seed: string;
  count?: number;
  className?: string;
  peaks?: number[];
}) {
  const values = peaks && peaks.length ? peaks : miniWave(seed, count, 0.22, 1);
  return (
    <span className={`wave-mark ${className}`} aria-hidden="true">
      {values.map((v, i) => (
        <i key={i} style={{ height: `${Math.max(8, Math.round(v * 100))}%` }} />
      ))}
    </span>
  );
}

const SOURCE_ICONS: Record<SourceKind, LucideIcon> = {
  microphone: Mic,
  tencent_meeting: Video,
  system: Monitor,
  import: FileAudio,
};

export function SourceIcon({ source, size = 14 }: { source: SourceKind; size?: number }) {
  const Icon = SOURCE_ICONS[source];
  return <Icon size={size} strokeWidth={1.9} aria-hidden="true" />;
}

export function SourceBadge({ source }: { source: SourceKind }) {
  const Icon = SOURCE_ICONS[source];
  return (
    <span className="source-badge">
      <Icon size={12} strokeWidth={2} aria-hidden="true" />
      {SOURCE_LABEL[source]}
    </span>
  );
}

const STATUS_TONE: Record<RecordingStatus, string> = {
  recorded: "neutral",
  transcribing: "accent",
  transcribed: "info",
  generating: "accent",
  ready: "accent",
  failed: "danger",
};

export function StatusBadge({
  status,
  label,
  busy = false,
}: {
  status: RecordingStatus;
  label?: string;
  busy?: boolean;
}) {
  const isBusy = busy || status === "transcribing" || status === "generating";
  const text = label ?? STATUS_LABEL[status];
  return (
    <span className={`status-badge tone-${STATUS_TONE[status]}${isBusy ? " is-busy" : ""}`}>
      {isBusy ? (
        <LoaderCircle size={11} className="spin" aria-hidden="true" />
      ) : status === "failed" ? (
        <CircleAlert size={11} aria-hidden="true" />
      ) : status === "ready" ? (
        <CheckCircle2 size={11} aria-hidden="true" />
      ) : (
        <Sparkles size={11} aria-hidden="true" />
      )}
      {text}
    </span>
  );
}

export function Spinner({ size = 16, label }: { size?: number; label?: string }) {
  return (
    <span className="spinner" role={label ? "status" : undefined} aria-label={label}>
      <LoaderCircle size={size} className="spin" aria-hidden="true" />
    </span>
  );
}

export interface SegmentedOption<T extends string> {
  value: T;
  label: string;
  icon?: LucideIcon;
  count?: number;
}

export function SegmentedControl<T extends string>({
  options,
  value,
  onChange,
  ariaLabel,
  className = "",
}: {
  options: SegmentedOption<T>[];
  value: T;
  onChange: (value: T) => void;
  ariaLabel: string;
  className?: string;
}) {
  const refs = useRef<(HTMLButtonElement | null)[]>([]);
  const onKeyDown = (e: React.KeyboardEvent, index: number) => {
    if (e.key !== "ArrowRight" && e.key !== "ArrowLeft" && e.key !== "Home" && e.key !== "End") return;
    e.preventDefault();
    let next = index;
    if (e.key === "ArrowRight") next = (index + 1) % options.length;
    if (e.key === "ArrowLeft") next = (index - 1 + options.length) % options.length;
    if (e.key === "Home") next = 0;
    if (e.key === "End") next = options.length - 1;
    onChange(options[next].value);
    refs.current[next]?.focus();
  };
  return (
    <div className={`segmented ${className}`} role="tablist" aria-label={ariaLabel}>
      {options.map((opt, index) => {
        const Icon = opt.icon;
        const selected = opt.value === value;
        return (
          <button
            key={opt.value}
            ref={(el) => { refs.current[index] = el; }}
            type="button"
            role="tab"
            aria-selected={selected}
            tabIndex={selected ? 0 : -1}
            className={`segmented-item${selected ? " is-selected" : ""}`}
            onClick={() => onChange(opt.value)}
            onKeyDown={(e) => onKeyDown(e, index)}
          >
            {Icon ? <Icon size={14} strokeWidth={2} aria-hidden="true" /> : null}
            <span>{opt.label}</span>
            {typeof opt.count === "number" ? <span className="segmented-count">{opt.count}</span> : null}
          </button>
        );
      })}
    </div>
  );
}

export interface MenuEntry {
  id: string;
  label: string;
  icon?: LucideIcon;
  hint?: string;
  onSelect: () => void;
  danger?: boolean;
  disabled?: boolean;
  checked?: boolean;
  separatorBefore?: boolean;
}

export interface MenuTriggerProps {
  onClick: (e: React.MouseEvent<HTMLButtonElement>) => void;
  "aria-haspopup": "menu";
  "aria-expanded": boolean;
  ref: (el: HTMLButtonElement | null) => void;
}

export function Menu({
  items,
  trigger,
  align = "right",
  label = "更多操作",
  menuClassName = "",
}: {
  items: MenuEntry[];
  trigger: (props: MenuTriggerProps) => ReactNode;
  align?: "left" | "right";
  label?: string;
  menuClassName?: string;
}) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const itemRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const itemsRef = useRef(items);
  itemsRef.current = items;

  useEffect(() => {
    if (!open) return;
    const onPointer = (e: PointerEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setOpen(false);
        triggerRef.current?.focus();
      }
    };
    document.addEventListener("pointerdown", onPointer, true);
    document.addEventListener("keydown", onKey);
    const firstEnabled = itemsRef.current.findIndex((i) => !i.disabled);
    window.setTimeout(() => {
      if (firstEnabled >= 0) itemRefs.current[firstEnabled]?.focus();
      else menuRef.current?.focus();
    }, 0);
    return () => {
      document.removeEventListener("pointerdown", onPointer, true);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const focusItem = (dir: 1 | -1, from: number) => {
    const list = itemsRef.current;
    const count = list.length;
    for (let step = 1; step <= count; step++) {
      const idx = (from + dir * step + count * step) % count;
      if (!list[idx]?.disabled) {
        itemRefs.current[idx]?.focus();
        return;
      }
    }
  };

  return (
    <div className={`menu-root ${menuClassName}`} ref={rootRef}>
      {trigger({
        onClick: (e) => {
          e.stopPropagation();
          setOpen((v) => !v);
        },
        "aria-haspopup": "menu",
        "aria-expanded": open,
        ref: (el) => { triggerRef.current = el; },
      })}
      {open ? (
        <div
          ref={menuRef}
          className={`menu-panel align-${align}`}
          role="menu"
          aria-label={label}
          tabIndex={-1}
          onKeyDown={(e) => {
            const current = itemRefs.current.findIndex((el) => el === document.activeElement);
            if (e.key === "ArrowDown") {
              e.preventDefault();
              focusItem(1, current);
            } else if (e.key === "ArrowUp") {
              e.preventDefault();
              focusItem(-1, current);
            } else if (e.key === "Tab") {
              setOpen(false);
            }
          }}
        >
          {items.map((item, idx) => {
            const Icon = item.icon;
            return (
              <div key={item.id}>
                {item.separatorBefore ? <div className="menu-separator" role="separator" /> : null}
                <button
                  ref={(el) => { itemRefs.current[idx] = el; }}
                  type="button"
                  role="menuitem"
                  className={`menu-item${item.danger ? " is-danger" : ""}`}
                  disabled={item.disabled}
                  onClick={(e) => {
                    e.stopPropagation();
                    setOpen(false);
                    item.onSelect();
                  }}
                >
                  <span className="menu-item-icon">
                    {item.checked ? <Check size={14} aria-hidden="true" /> : Icon ? <Icon size={14} aria-hidden="true" /> : null}
                  </span>
                  <span className="menu-item-label">{item.label}</span>
                  {item.hint ? <span className="menu-item-hint">{item.hint}</span> : null}
                </button>
              </div>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}

export interface ModalProps {
  open: boolean;
  onClose: () => void;
  children: ReactNode;
  labelledBy?: string;
  className?: string;
  dismissible?: boolean;
  initialFocusSelector?: string;
}

export function Modal({
  open,
  onClose,
  children,
  labelledBy,
  className = "",
  dismissible = true,
  initialFocusSelector,
}: ModalProps) {
  const panelRef = useRef<HTMLDivElement | null>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  useEffect(() => {
    if (!open) return;
    const previous = document.activeElement as HTMLElement | null;
    const panel = panelRef.current;
    const focusTarget = initialFocusSelector
      ? panel?.querySelector<HTMLElement>(initialFocusSelector)
      : panel?.querySelector<HTMLElement>("[data-autofocus], button, [href], input, select, textarea");
    window.setTimeout(() => focusTarget?.focus(), 20);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && dismissible) {
        e.stopPropagation();
        onCloseRef.current();
      }
      if (e.key === "Tab" && panel) {
        const focusables = Array.from(
          panel.querySelectorAll<HTMLElement>(
            'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
          ),
        ).filter((el) => el.offsetParent !== null);
        if (!focusables.length) return;
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first.focus();
        }
      }
    };
    document.addEventListener("keydown", onKey, true);
    return () => {
      document.removeEventListener("keydown", onKey, true);
      previous?.focus?.();
    };
  }, [open, dismissible, initialFocusSelector]);

  if (!open) return null;
  return createPortal(
    <div
      className="modal-scrim"
      onMouseDown={(e) => {
        if (dismissible && e.target === e.currentTarget) onClose();
      }}
    >
      <div
        ref={panelRef}
        className={`modal-panel ${className}`}
        role="dialog"
        aria-modal="true"
        aria-labelledby={labelledBy}
        tabIndex={-1}
      >
        {children}
      </div>
    </div>,
    document.body,
  );
}

export function Field({
  label,
  hint,
  htmlFor,
  children,
  optional,
}: {
  label: string;
  hint?: ReactNode;
  htmlFor?: string;
  children: ReactNode;
  optional?: boolean;
}) {
  return (
    <div className="field">
      <label className="field-label" htmlFor={htmlFor}>
        {label}
        {optional ? <span className="field-optional">可选</span> : null}
      </label>
      {children}
      {hint ? <p className="field-hint">{hint}</p> : null}
    </div>
  );
}

export function Switch({
  checked,
  onChange,
  label,
  description,
  id,
}: {
  checked: boolean;
  onChange: (checked: boolean) => void;
  label: string;
  description?: string;
  id?: string;
}) {
  const generatedId = useId();
  const inputId = id ?? generatedId;
  return (
    <div className="switch-row">
      <div className="switch-copy">
        <label htmlFor={inputId} className="switch-label">{label}</label>
        {description ? <p className="switch-desc">{description}</p> : null}
      </div>
      <button
        id={inputId}
        type="button"
        role="switch"
        aria-checked={checked}
        aria-label={label}
        className={`switch${checked ? " is-on" : ""}`}
        onClick={() => onChange(!checked)}
      >
        <span className="switch-thumb" />
      </button>
    </div>
  );
}

export function EmptyWaveArt() {
  const bars = [12, 22, 34, 18, 46, 62, 38, 74, 52, 28, 64, 44, 20, 36, 26, 16, 30, 12];
  return (
    <div className="empty-art" aria-hidden="true">
      <svg viewBox="0 0 220 88" width="220" height="88">
        <g fill="currentColor">
          {bars.map((h, i) => (
            <rect key={i} x={8 + i * 11.5} y={(88 - h) / 2} width="5" height={h} rx="2.5" opacity={0.45 + 0.5 * Math.sin((i + 0.5) / bars.length * Math.PI)} />
          ))}
        </g>
      </svg>
    </div>
  );
}

// Re-exported for convenience in views.
export { formatClock };

// Tiny context used by views to avoid prop-drilling modal focus selectors.
export const ModalStackContext = createContext<{ depth: number }>({ depth: 0 });
export function useModalStack() {
  return useContext(ModalStackContext);
}

export function IconButton({
  label,
  children,
  className = "",
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & { label: string; children: ReactNode }) {
  return (
    <button type="button" aria-label={label} title={label} className={`icon-btn ${className}`} {...rest}>
      {children}
    </button>
  );
}
