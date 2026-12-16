import { useCallback, useEffect, useRef, useState } from "react";

const RATES = [1, 1.25, 1.5, 2];

/**
 * Drives a real HTMLAudioElement when `src` is available (Tauri asset URL) and otherwise
 * simulates playback (browser demo), keeping the same seek/skip/rate interface.
 */
export function useAudioPlayer(src: string, durationMs: number, onError?: (message: string) => void) {
  const [currentMs, setCurrentMs] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [rate, setRate] = useState(1);
  const [seekTick, setSeekTick] = useState(0);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const errorRef = useRef(onError);
  errorRef.current = onError;

  useEffect(() => {
    setPlaying(false);
    setCurrentMs(0);
    setRate(1);
    if (!src) {
      audioRef.current = null;
      return;
    }
    const audio = new Audio();
    audio.preload = "auto";
    audio.src = src;
    audioRef.current = audio;
    const onEnded = () => {
      setPlaying(false);
      setCurrentMs(durationMs);
    };
    const onError = () => {
      setPlaying(false);
      errorRef.current?.("无法播放音频文件，可能已被移动或删除。");
    };
    audio.addEventListener("ended", onEnded);
    audio.addEventListener("error", onError);
    return () => {
      audio.pause();
      audio.removeEventListener("ended", onEnded);
      audio.removeEventListener("error", onError);
      audio.removeAttribute("src");
      audio.load();
      if (audioRef.current === audio) audioRef.current = null;
    };
    // Duration intentionally not a dependency: changing duration alone should not reload audio.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [src]);

  useEffect(() => {
    if (!playing) return;
    const total = Math.max(1, durationMs);
    const audio = audioRef.current;
    if (audio) {
      let raf = 0;
      let cancelled = false;
      const tick = () => {
        if (cancelled) return;
        const ms = audio.currentTime * 1000;
        setCurrentMs(Math.min(total, Math.max(0, ms)));
        raf = requestAnimationFrame(tick);
      };
      raf = requestAnimationFrame(tick);
      return () => {
        cancelled = true;
        cancelAnimationFrame(raf);
      };
    }
    // Simulated playback for browser demo.
    const base = currentMs >= total ? 0 : currentMs;
    if (currentMs >= total) setCurrentMs(0);
    const startedAt = performance.now();
    const timer = window.setInterval(() => {
      const next = base + (performance.now() - startedAt) * rate;
      if (next >= total) {
        setCurrentMs(total);
        setPlaying(false);
      } else {
        setCurrentMs(next);
      }
    }, 70);
    return () => window.clearInterval(timer);
    // currentMs is intentionally read only when starting the simulated clock.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [playing, rate, src, durationMs, seekTick]);

  const toggle = useCallback(() => {
    const audio = audioRef.current;
    if (playing) {
      if (audio) audio.pause();
      setPlaying(false);
      return;
    }
    if (audio) {
      audio.playbackRate = rate;
      void audio
        .play()
        .then(() => setPlaying(true))
        .catch(() => {
          setPlaying(false);
          errorRef.current?.("无法播放音频文件，可能已被移动或删除。");
        });
    } else {
      if (currentMs >= durationMs - 50) {
        setCurrentMs(0);
        setSeekTick((t) => t + 1);
      }
      setPlaying(true);
    }
  }, [playing, rate, currentMs, durationMs]);

  const seek = useCallback((ms: number) => {
    const clamped = Math.max(0, Math.min(Math.max(1, durationMs), Math.round(ms)));
    setCurrentMs(clamped);
    const audio = audioRef.current;
    if (audio) {
      try {
        audio.currentTime = clamped / 1000;
      } catch {
        // Metadata may not be loaded yet; the next play will start from 0.
      }
    } else {
      setSeekTick((t) => t + 1);
    }
  }, [durationMs]);

  const skip = useCallback((deltaMs: number) => {
    const audio = audioRef.current;
    const base = audio ? audio.currentTime * 1000 : currentMs;
    seek(base + deltaMs);
  }, [currentMs, seek]);

  const cycleRate = useCallback(() => {
    setRate((prev) => {
      const next = RATES[(RATES.indexOf(prev) + 1) % RATES.length] ?? 1;
      if (audioRef.current) audioRef.current.playbackRate = next;
      return next;
    });
  }, []);

  return { currentMs, playing, rate, toggle, seek, skip, cycleRate };
}
