"use client";

interface Props {
  isPlaying: boolean;
  speed: number;
  currentSpeaker: string | null;
  currentBlockOrdinal: number;
  totalBlocks: number;
  onPlayPause: () => void;
  onStop: () => void;
  onPrevBlock: () => void;
  onNextBlock: () => void;
  onSpeedChange: (speed: number) => void;
}

export function CastAudioBar({
  isPlaying,
  speed,
  currentSpeaker,
  currentBlockOrdinal,
  totalBlocks,
  onPlayPause,
  onStop,
  onPrevBlock,
  onNextBlock,
  onSpeedChange,
}: Props) {
  return (
    <div
      role="region"
      aria-label="Cast Mode audio player"
      data-testid="cast-audio-bar"
      className="fixed bottom-4 left-1/2 z-20 flex w-[min(92vw,540px)] -translate-x-1/2 items-center justify-between gap-3 rounded-full border border-[var(--pp-border-strong)] bg-[var(--pp-bg)]/95 px-4 py-2 text-xs shadow-xl backdrop-blur"
    >
      <div className="flex items-center gap-1.5">
        <button
          type="button"
          onClick={onPrevBlock}
          className="rounded-full border border-[var(--pp-border)] px-2 py-1 text-[var(--pp-muted)] hover:text-[var(--pp-fg)]"
          title="Previous block"
          aria-label="Previous block"
        >
          ⏮
        </button>
        <button
          type="button"
          data-testid="cast-play-btn"
          onClick={onPlayPause}
          className="rounded-full border border-[var(--pp-border-strong)] bg-[var(--pp-dialogue-bg)] px-3 py-1 font-medium text-[var(--pp-fg)]"
        >
          {isPlaying ? "Pause" : "Play"}
        </button>
        <button
          type="button"
          onClick={onNextBlock}
          className="rounded-full border border-[var(--pp-border)] px-2 py-1 text-[var(--pp-muted)] hover:text-[var(--pp-fg)]"
          title="Next block"
          aria-label="Next block"
        >
          ⏭
        </button>
      </div>

      <div className="min-w-0 flex-1 truncate text-center">
        <span
          data-testid="cast-speaker-label"
          className="font-medium text-[var(--pp-fg)]"
        >
          {currentSpeaker ?? "Cast Mode"}
        </span>
        <span className="ml-2 text-[11px] text-[var(--pp-muted)]">
          {Math.min(currentBlockOrdinal + 1, totalBlocks)}/{totalBlocks}
        </span>
      </div>

      <div className="flex items-center gap-1.5">
        <select
          aria-label="Playback speed"
          value={speed}
          onChange={(e) => onSpeedChange(Number(e.target.value))}
          className="rounded border border-[var(--pp-border)] bg-[var(--pp-bg)] px-1.5 py-0.5 text-[11px] text-[var(--pp-fg)]"
        >
          <option value={0.85}>0.85×</option>
          <option value={1}>1.0×</option>
          <option value={1.2}>1.2×</option>
          <option value={1.4}>1.4×</option>
        </select>
        <button
          type="button"
          onClick={onStop}
          className="rounded-full px-1.5 py-0.5 text-[var(--pp-muted)] hover:text-[var(--pp-fg)]"
          aria-label="Close Cast Mode"
          title="Close Cast Mode"
        >
          ✕
        </button>
      </div>
    </div>
  );
}
