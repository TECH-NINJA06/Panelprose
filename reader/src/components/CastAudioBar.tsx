"use client";

import { Crest } from "./Crest";
import { IconClose, IconHeadphones, IconNext, IconPause, IconPlay, IconPrev } from "./Icons";

interface Props {
  isPlaying: boolean;
  speed: number;
  currentSpeaker: string | null;
  speakerColor: string | null;
  currentBlockOrdinal: number;
  totalBlocks: number;
  onPlayPause: () => void;
  onStop: () => void;
  onPrevBlock: () => void;
  onNextBlock: () => void;
  onSpeedChange: (speed: number) => void;
}

const SPEEDS = [0.85, 1, 1.2, 1.4];

export function CastAudioBar({
  isPlaying,
  speed,
  currentSpeaker,
  speakerColor,
  currentBlockOrdinal,
  totalBlocks,
  onPlayPause,
  onStop,
  onPrevBlock,
  onNextBlock,
  onSpeedChange,
}: Props) {
  const pct = totalBlocks > 0 ? Math.min(100, ((currentBlockOrdinal + 1) / totalBlocks) * 100) : 0;
  const label = currentSpeaker ?? "Cast Mode";
  return (
    <div
      role="region"
      aria-label="Cast Mode audio player"
      data-testid="cast-audio-bar"
      className="pp-toast fixed bottom-5 left-1/2 z-30 w-[min(94vw,600px)] -translate-x-1/2 overflow-hidden rounded-2xl border border-[var(--pp-border-strong)] bg-[var(--pp-surface)]/95 font-sans text-[13px] shadow-2xl backdrop-blur"
    >
      <div className="flex items-center gap-3 px-3.5 py-2.5">
        <div className="flex items-center gap-1">
          <button type="button" onClick={onPrevBlock} className="pp-iconbtn" title="Previous line" aria-label="Previous line">
            <IconPrev size={16} />
          </button>
          <button
            type="button"
            data-testid="cast-play-btn"
            onClick={onPlayPause}
            aria-label={isPlaying ? "Pause" : "Play"}
            className="pp-focusable inline-flex h-10 w-10 items-center justify-center rounded-full bg-[var(--pp-accent)] text-[var(--pp-accent-fg)] shadow-md transition-transform hover:scale-105"
          >
            {isPlaying ? <IconPause size={16} /> : <IconPlay size={16} />}
          </button>
          <button type="button" onClick={onNextBlock} className="pp-iconbtn" title="Next line" aria-label="Next line">
            <IconNext size={16} />
          </button>
        </div>

        <div className="flex min-w-0 flex-1 items-center gap-2.5">
          {currentSpeaker && currentSpeaker !== "Narrator" ? (
            <Crest initials={currentSpeaker.slice(0, 2).toUpperCase()} color={speakerColor} seed={`name:${currentSpeaker.toLowerCase()}`} size={28} />
          ) : (
            <span className="inline-flex h-7 w-7 items-center justify-center rounded-full bg-[var(--pp-surface-2)] text-[var(--pp-muted)]">
              <IconHeadphones size={14} />
            </span>
          )}
          <div className="min-w-0">
            <div data-testid="cast-speaker-label" className="truncate font-semibold" style={{ color: speakerColor ?? undefined }}>
              {label}
            </div>
            <div className="text-[11px] text-[var(--pp-muted)]">
              Line {Math.min(currentBlockOrdinal + 1, totalBlocks)} of {totalBlocks}
            </div>
          </div>
        </div>

        <div role="group" aria-label="Playback speed" className="hidden items-center gap-0.5 sm:flex">
          {SPEEDS.map((s) => (
            <button
              key={s}
              type="button"
              aria-pressed={speed === s}
              onClick={() => onSpeedChange(s)}
              className={`rounded-md px-1.5 py-1 font-mono text-[11px] ${
                speed === s ? "bg-[var(--pp-surface-2)] text-[var(--pp-fg)]" : "text-[var(--pp-muted)] hover:text-[var(--pp-fg)]"
              }`}
            >
              {s}×
            </button>
          ))}
        </div>
        <button type="button" onClick={onStop} className="pp-iconbtn" aria-label="Close Cast Mode" title="Close Cast Mode">
          <IconClose size={15} />
        </button>
      </div>
      <div className="h-[3px] bg-[var(--pp-surface-2)]">
        <div className="h-full bg-[var(--pp-accent)] transition-[width] duration-300" style={{ width: `${pct}%` }} />
      </div>
    </div>
  );
}
