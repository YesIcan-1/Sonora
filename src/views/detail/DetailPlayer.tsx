import { Pause, Play, SkipBack, SkipForward } from "lucide-react";
import { WaveScrubber } from "../../components/Wave";
import { formatClock } from "../../lib/format";

export default function DetailPlayer({
  peaks,
  seed,
  currentMs,
  durationMs,
  playing,
  rate,
  onToggle,
  onSeek,
  onSkip,
  onCycleRate,
}: {
  peaks: number[];
  seed: string;
  currentMs: number;
  durationMs: number;
  playing: boolean;
  rate: number;
  onToggle: () => void;
  onSeek: (ms: number) => void;
  onSkip: (deltaMs: number) => void;
  onCycleRate: () => void;
}) {
  const total = Math.max(1, durationMs);
  const progress = Math.max(0, Math.min(1, currentMs / total));
  return (
    <div className="detail-player" role="group" aria-label="音频播放">
      <button
        type="button"
        className="player-toggle"
        onClick={onToggle}
        aria-label={playing ? "暂停播放" : "播放录音"}
        title={playing ? "暂停播放" : "播放录音"}
      >
        {playing ? <Pause size={15} fill="currentColor" aria-hidden="true" /> : <Play size={15} fill="currentColor" aria-hidden="true" />}
      </button>
      <button type="button" className="icon-btn subtle player-skip" onClick={() => onSkip(-10000)} aria-label="后退 10 秒" title="后退 10 秒">
        <SkipBack size={15} />
      </button>
      <button type="button" className="icon-btn subtle player-skip" onClick={() => onSkip(10000)} aria-label="前进 10 秒" title="前进 10 秒">
        <SkipForward size={15} />
      </button>
      <span className="player-time" aria-hidden="true">{formatClock(currentMs)}</span>
      <WaveScrubber
        peaks={peaks}
        seed={seed}
        progress={progress}
        durationMs={durationMs}
        currentMs={currentMs}
        onSeek={onSeek}
        compact
      />
      <span className="player-time" aria-hidden="true">{formatClock(durationMs)}</span>
      <button
        type="button"
        className="speed-btn"
        onClick={onCycleRate}
        aria-label={`播放速度 ${rate} 倍，点击切换`}
        title="切换播放速度"
      >
        {rate}×
      </button>
    </div>
  );
}
