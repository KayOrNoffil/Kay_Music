import type { MouseEvent as ReactMouseEvent, ReactNode, RefObject } from "react";
import {
  PauseIcon,
  PlayIcon,
  QueueIcon,
  RepeatIcon,
  RepeatOneIcon,
  ShuffleIcon,
  SkipBackIcon,
  SkipForwardIcon,
  VolumeIcon,
} from "./icons";

export interface PersistentPlayerProps {
  artwork: ReactNode;
  title: string;
  artist: string;
  activeSource: "LIVE" | "DEMO";
  isPlaying: boolean;
  shuffle: boolean;
  repeat: "off" | "all" | "one";
  canSeek: boolean;
  progressRef: RefObject<HTMLSpanElement | null>;
  timeRef: RefObject<HTMLSpanElement | null>;
  currentTimeLabel: string;
  durationLabel: string;
  volume: number;
  volumeOpen: boolean;
  volumePinned: boolean;
  volumeControlRef: RefObject<HTMLDivElement | null>;
  queueOpen: boolean;
  onSetVolumeHover: (hover: boolean) => void;
  onChangeVolume: (value: number) => void;
  onVolumeToggle: () => void;
  onQueueToggle: () => void;
  onTogglePlay: () => void;
  onPrevious: () => void;
  onNext: () => void;
  onToggleShuffle: () => void;
  onCycleRepeat: () => void;
  onSeekClick: (event: ReactMouseEvent<HTMLButtonElement>) => void;
  onSwitchDemo: () => void;
}

export function PersistentPlayer({
  artwork,
  title,
  artist,
  activeSource,
  isPlaying,
  shuffle,
  repeat,
  canSeek,
  progressRef,
  timeRef,
  currentTimeLabel,
  durationLabel,
  volume,
  volumeOpen,
  volumePinned,
  volumeControlRef,
  queueOpen,
  onSetVolumeHover,
  onChangeVolume,
  onVolumeToggle,
  onQueueToggle,
  onTogglePlay,
  onPrevious,
  onNext,
  onToggleShuffle,
  onCycleRepeat,
  onSeekClick,
  onSwitchDemo,
}: PersistentPlayerProps) {
  const controlsDisabled = activeSource !== "LIVE";
  return (
    <footer className="dock" aria-label="Управление воспроизведением">
      <div className="dock-track">
        {artwork}
        <div className="dock-track-copy">
          <p title={title}>{title}</p>
          <span className="dock-artist" title={artist}>
            {artist}
          </span>
        </div>
        {activeSource === "LIVE" ? (
          <button
            type="button"
            className="source-switch"
            onClick={onSwitchDemo}
            title="Switch to the synthetic demo track"
          >
            DEMO
          </button>
        ) : (
          <span className="dock-source-tag">DEMO</span>
        )}
      </div>

      <div className="transport">
        <button
          type="button"
          className="skip-button"
          onClick={onPrevious}
          disabled={controlsDisabled}
          aria-label="Previous track"
          title="PREVIOUS"
        >
          <SkipBackIcon />
        </button>
        <button
          type="button"
          className="play-button"
          onClick={onTogglePlay}
          aria-label={isPlaying ? "Pause audio" : "Play audio"}
          title={isPlaying ? "PAUSE" : "PLAY"}
        >
          {isPlaying ? <PauseIcon /> : <PlayIcon />}
        </button>
        <button
          type="button"
          className="skip-button"
          onClick={onNext}
          disabled={controlsDisabled}
          aria-label="Next track"
          title="NEXT"
        >
          <SkipForwardIcon />
        </button>
        <button
          type="button"
          className={shuffle ? "mode-icon-button active" : "mode-icon-button"}
          onClick={onToggleShuffle}
          aria-pressed={shuffle}
          aria-label="Shuffle"
          title={shuffle ? "SHUFFLE: ON" : "SHUFFLE: OFF"}
        >
          <ShuffleIcon />
        </button>
        <button
          type="button"
          className={repeat !== "off" ? "mode-icon-button active" : "mode-icon-button"}
          onClick={onCycleRepeat}
          aria-label={`Repeat: ${repeat}`}
          title={`REPEAT: ${repeat.toUpperCase()}`}
        >
          {repeat === "one" ? <RepeatOneIcon /> : <RepeatIcon />}
        </button>
      </div>

      <div className="progress-wrap">
        <button
          type="button"
          className="progress-track"
          onClick={onSeekClick}
          disabled={!canSeek}
          aria-label="Seek live track"
        >
          <span ref={progressRef} className="progress-fill" />
        </button>
        <div className="progress-meta">
          <span ref={timeRef}>{currentTimeLabel}</span>
          <span>{durationLabel}</span>
        </div>
      </div>

      <div
        className="dock-utils"
        ref={volumeControlRef}
        onMouseEnter={() => onSetVolumeHover(true)}
        onMouseLeave={() => onSetVolumeHover(false)}
      >
        <div className={volumeOpen ? "volume-popover open" : "volume-popover"}>
          <input
            type="range"
            min="0"
            max="1"
            step="0.01"
            value={volume}
            onChange={(event) => onChangeVolume(Number(event.target.value))}
            disabled={controlsDisabled}
            aria-label="Live track volume"
            tabIndex={volumeOpen ? 0 : -1}
          />
          <strong>{Math.round(volume * 100)}%</strong>
        </div>
        <button
          type="button"
          className={volumeOpen ? "volume-toggle open" : "volume-toggle"}
          onClick={onVolumeToggle}
          aria-expanded={volumeOpen}
          aria-label={volume === 0 ? "Unmute volume" : "Open volume controls"}
          title={volumePinned ? "MUTE / UNMUTE" : "VOLUME"}
        >
          <VolumeIcon muted={volume === 0} />
        </button>
        <button
          type="button"
          className={queueOpen ? "queue-toggle active" : "queue-toggle"}
          aria-pressed={queueOpen}
          aria-label="Toggle queue panel"
          title="QUEUE"
          onClick={onQueueToggle}
        >
          <QueueIcon />
        </button>
      </div>
    </footer>
  );
}
