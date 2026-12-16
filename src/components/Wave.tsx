import { useEffect, useMemo, useRef, useState } from "react";
import { formatClock, miniWave } from "../lib/format";

function usePrefersReducedMotion(): boolean {
  const [reduced, setReduced] = useState(() =>
    typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches,
  );
  useEffect(() => {
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    const handler = () => setReduced(mq.matches);
    mq.addEventListener("change", handler);
    return () => mq.removeEventListener("change", handler);
  }, []);
  return reduced;
}

function usePrefersDark(): boolean {
  const [dark, setDark] = useState(() =>
    typeof window !== "undefined" && window.matchMedia("(prefers-color-scheme: dark)").matches,
  );
  useEffect(() => {
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    const handler = () => setDark(mq.matches);
    mq.addEventListener("change", handler);
    return () => mq.removeEventListener("change", handler);
  }, []);
  return dark;
}

function readColors(el: HTMLElement | null) {
  if (!el) return { accent: "#2B4BE0", soft: "rgba(40,72,216,0.18)" };
  const style = getComputedStyle(el);
  return {
    accent: style.getPropertyValue("--accent-fill").trim() || style.getPropertyValue("--accent").trim() || "#2B4BE0",
    soft: style.getPropertyValue("--wave-soft").trim() || "rgba(40,72,216,0.22)",
  };
}

/**
 * Live "sound ribbon" for the recorder. Canvas-based so 60fps updates never re-render React.
 */
export function LiveWaveform({
  level,
  active,
  paused = false,
  className = "",
}: {
  level: number;
  active: boolean;
  paused?: boolean;
  className?: string;
}) {
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const levelRef = useRef(level);
  const activeRef = useRef(active);
  const pausedRef = useRef(paused);
  const reduced = usePrefersReducedMotion();
  const dark = usePrefersDark();
  levelRef.current = level;
  activeRef.current = active;
  pausedRef.current = paused;

  useEffect(() => {
    const wrap = wrapRef.current;
    const canvas = canvasRef.current;
    if (!wrap || !canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    let width = 0;
    let height = 0;
    let raf = 0;
    let smooth: number[] = [];
    let phase = 0;
    let lastDraw = 0;
    const colors = readColors(wrap);

    const resize = () => {
      const rect = wrap.getBoundingClientRect();
      width = Math.max(1, Math.round(rect.width));
      height = Math.max(1, Math.round(rect.height));
      const dpr = Math.min(window.devicePixelRatio || 1, 2.5);
      canvas.width = Math.round(width * dpr);
      canvas.height = Math.round(height * dpr);
      canvas.style.width = `${width}px`;
      canvas.style.height = `${height}px`;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      const count = Math.max(34, Math.min(92, Math.floor(width / 7.2)));
      if (smooth.length !== count) {
        smooth = new Array(count).fill(0.08);
      }
    };

    const draw = (now: number) => {
      raf = requestAnimationFrame(draw);
      if (now - lastDraw < 30) return;
      const dt = Math.min(0.06, (now - lastDraw) / 1000 || 0.03);
      lastDraw = now;
      phase += dt * 2.2;

      const count = smooth.length;
      const gap = 3.2;
      const barWidth = Math.max(2, (width - gap * (count - 1)) / count);
      const maxH = height * 0.82;
      const live = activeRef.current && !pausedRef.current;
      const lvl = Math.max(0, Math.min(1, levelRef.current));
      const t = now / 1000;

      ctx.clearRect(0, 0, width, height);
      const centerY = height / 2;

      // soft center guide
      ctx.fillStyle = colors.soft;
      ctx.globalAlpha = 0.5;
      ctx.fillRect(0, centerY - 0.5, width, 1);
      ctx.globalAlpha = 1;

      for (let i = 0; i < count; i++) {
        const norm = count <= 1 ? 0 : i / (count - 1);
        const envelope = 0.42 + 0.58 * Math.pow(Math.sin(Math.PI * norm), 0.7);
        const waveA = 0.5 + 0.5 * Math.sin(phase * 1.7 + i * 0.42);
        const waveB = 0.5 + 0.5 * Math.sin(phase * 0.9 - i * 0.23 + 1.3);
        const jitter = 0.5 + 0.5 * Math.sin(t * 3.1 + i * 1.31 + Math.sin(i * 0.7) * 2.0);
        let target: number;
        if (live) {
          const energy = 0.16 + lvl * (0.46 + 0.38 * waveA);
          target = energy * envelope * (0.55 + 0.45 * jitter) + 0.05 * waveB;
        } else {
          target = (0.05 + (paused ? 0.02 : 0.015) * waveB) * envelope;
        }
        if (reduced) {
          target = live ? (0.12 + lvl * 0.6) * envelope * (0.7 + 0.3 * jitter) : 0.05 * envelope;
          smooth[i] = target;
        } else {
          smooth[i] = smooth[i] + (target - smooth[i]) * (live ? 0.16 : 0.07);
        }
        const h = Math.max(barWidth, Math.min(maxH, smooth[i] * maxH));
        const x = i * (barWidth + gap) + (width - (count * barWidth + gap * (count - 1))) / 2;
        const y = centerY - h / 2;
        ctx.globalAlpha = live ? 0.36 + 0.64 * Math.min(1, smooth[i] * 1.9) : 0.22;
        ctx.fillStyle = colors.accent;
        if (typeof ctx.roundRect === "function") {
          ctx.beginPath();
          ctx.roundRect(x, y, barWidth, h, barWidth / 2);
          ctx.fill();
        } else {
          ctx.fillRect(x, y, barWidth, h);
        }
      }
      ctx.globalAlpha = 1;
    };

    resize();
    const ro = new ResizeObserver(() => resize());
    ro.observe(wrap);
    raf = requestAnimationFrame(draw);
    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
    };
  }, [reduced, dark]);

  return (
    <div ref={wrapRef} className={`live-waveform ${className}`} aria-hidden="true">
      <canvas ref={canvasRef} />
    </div>
  );
}

function resample(peaks: number[], count: number): number[] {
  if (!peaks.length) return [];
  const out: number[] = [];
  for (let i = 0; i < count; i++) {
    const start = Math.floor((i / count) * peaks.length);
    const end = Math.max(start + 1, Math.floor(((i + 1) / count) * peaks.length));
    let max = 0;
    for (let j = start; j < Math.min(peaks.length, end); j++) max = Math.max(max, peaks[j]);
    out.push(max);
  }
  return out;
}

/** Accessible, pointer-draggable waveform progress bar used in the detail player. */
export function WaveScrubber({
  peaks,
  seed,
  progress,
  durationMs,
  currentMs,
  onSeek,
  compact = false,
}: {
  peaks: number[];
  seed: string;
  progress: number;
  durationMs: number;
  currentMs: number;
  onSeek: (ms: number) => void;
  compact?: boolean;
}) {
  const bars = useMemo(() => {
    const count = compact ? 56 : 84;
    if (peaks.length) {
      const sampled = resample(peaks, count);
      const max = Math.max(...sampled, 0.001);
      return sampled.map((v) => Math.max(0.12, v / max));
    }
    return miniWave(seed, count, 0.2, 1);
  }, [peaks, seed, compact]);
  const ref = useRef<HTMLDivElement | null>(null);
  const [dragging, setDragging] = useState(false);

  const seekFromClientX = (clientX: number, el: HTMLElement) => {
    const rect = el.getBoundingClientRect();
    const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / Math.max(1, rect.width)));
    onSeek(Math.round(durationMs * ratio));
  };

  const p = Math.max(0, Math.min(1, progress));
  return (
    <div
      ref={ref}
      className={`wave-scrubber${compact ? " is-compact" : ""}${dragging ? " is-dragging" : ""}`}
      role="slider"
      tabIndex={0}
      aria-label="播放进度"
      aria-valuemin={0}
      aria-valuemax={Math.round(durationMs)}
      aria-valuenow={Math.round(currentMs)}
      aria-valuetext={`${formatClock(currentMs)} / ${formatClock(durationMs)}`}
      onPointerDown={(e) => {
        e.currentTarget.setPointerCapture(e.pointerId);
        setDragging(true);
        seekFromClientX(e.clientX, e.currentTarget);
      }}
      onPointerMove={(e) => {
        if (dragging) seekFromClientX(e.clientX, e.currentTarget);
      }}
      onPointerUp={(e) => {
        setDragging(false);
        try {
          e.currentTarget.releasePointerCapture(e.pointerId);
        } catch {
          // ignore
        }
      }}
      onPointerCancel={() => setDragging(false)}
      onKeyDown={(e) => {
        const step = e.shiftKey ? 15000 : 5000;
        if (e.key === "ArrowRight" || e.key === "ArrowUp") {
          e.preventDefault();
          onSeek(Math.min(durationMs, currentMs + step));
        } else if (e.key === "ArrowLeft" || e.key === "ArrowDown") {
          e.preventDefault();
          onSeek(Math.max(0, currentMs - step));
        } else if (e.key === "Home") {
          e.preventDefault();
          onSeek(0);
        } else if (e.key === "End") {
          e.preventDefault();
          onSeek(durationMs);
        }
      }}
    >
      {bars.map((v, i) => {
        const played = (i + 0.5) / bars.length <= p;
        return (
          <span
            key={i}
            className={`scrub-bar${played ? " is-played" : ""}`}
            style={{ height: `${Math.max(12, Math.round(v * 100))}%` }}
          />
        );
      })}
    </div>
  );
}
