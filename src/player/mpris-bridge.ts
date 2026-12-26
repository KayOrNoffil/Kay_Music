// System Integration (MPRIS) — frontend bridge helpers.
// Pure mapping from the existing Player/Queue metadata to the MPRIS update
// payload sent to Rust. No provider-specific logic lives here.
import type { QueueState } from "./queue";
import type { StoredTrack } from "./library";
import type { TrackSnapshot } from "./queue";
import type { AudioFrameSource } from "../audio-contract.ts";

export type LivePhase =
  | "idle"
  | "loading"
  | "playing"
  | "paused"
  | "ready"
  | "ended"
  | "error";

export type MprisLoopStatus = "None" | "Track" | "Playlist";

export interface MprisMetadataUpdate {
  trackKey: string | null;
  title: string | null;
  artist: string | null;
  artists: string[];
  album: string | null;
  durationMs: number | null;
  artworkKey: string | null;
  artworkUrl: string | null;
  canPlay: boolean;
  canPause: boolean;
  canSeek: boolean;
  canGoNext: boolean;
  canGoPrevious: boolean;
  loopStatus: MprisLoopStatus;
  shuffle: boolean;
}

export interface MprisCommand {
  action: "play" | "pause" | "play_pause" | "stop" | "next" | "previous" | "seek";
  positionMs?: number;
}

function clean(value: string | null | undefined): string | null {
  if (typeof value !== "string") {
    return null;
  }
  const trimmed = value.trim();
  if (!trimmed) {
    return null;
  }
  if (
    trimmed === "UNKNOWN ARTIST" ||
    trimmed === "LOCAL FILE" ||
    trimmed === "VK"
  ) {
    return null;
  }
  return trimmed;
}

export function mprisLoopStatus(repeat: QueueState["repeat"]): MprisLoopStatus {
  if (repeat === "all") {
    return "Playlist";
  }
  if (repeat === "one") {
    return "Track";
  }
  return "None";
}

export function mprisQueueCapabilities(queue: QueueState): {
  canGoNext: boolean;
  canGoPrevious: boolean;
} {
  const currentIndex = queue.currentItemId
    ? queue.order.indexOf(queue.currentItemId)
    : -1;
  const hasCurrent = queue.currentItemId !== null && currentIndex >= 0;
  const canGoNext =
    queue.order.length > 0 &&
    (queue.repeat === "all" ||
      (hasCurrent && currentIndex < queue.order.length - 1) ||
      (!hasCurrent && queue.items.length > 0));
  const canGoPrevious =
    hasCurrent || queue.history.length > 0;
  return { canGoNext, canGoPrevious };
}

export interface MprisUpdateInput {
  activeSource: AudioFrameSource;
  activeTrackPath: string | null;
  livePhase: LivePhase;
  canSeek: boolean;
  durationMs: number;
  trackName: string | null;
  libraryTrack: StoredTrack | null;
  remoteTrack: TrackSnapshot | null;
  queueItem: TrackSnapshot | null;
  queueState: QueueState;
}

export function buildMprisUpdate(input: MprisUpdateInput): MprisMetadataUpdate {
  const live = input.activeSource === "LIVE";
  const queueTrack =
    input.queueItem && input.queueItem.path === input.activeTrackPath
      ? input.queueItem
      : null;
  const remote = input.remoteTrack ?? queueTrack;
  const library = input.libraryTrack;

  const title = live
    ? (clean(library?.title) ?? clean(remote?.title) ?? clean(input.trackName))
    : null;
  const artist = live
    ? (clean(library?.artist) ??
      clean(remote?.artist) ??
      clean(queueTrack?.artist))
    : null;
  const artists = artist ? [artist] : [];
  const album = live
    ? (clean(library?.album) ?? clean(remote?.album))
    : null;
  const liveDuration =
    typeof input.durationMs === "number" &&
    Number.isFinite(input.durationMs) &&
    input.durationMs > 0
      ? Math.round(input.durationMs)
      : null;
  const durationMs = live
    ? (liveDuration ??
      (typeof library?.duration_ms === "number" && library.duration_ms > 0
        ? Math.round(library.duration_ms)
        : null) ??
      (typeof remote?.durationMs === "number" && remote.durationMs > 0
        ? Math.round(remote.durationMs)
        : null))
    : null;
  const artworkKey =
    live && clean(library?.artworkKey) ? library?.artworkKey?.trim() ?? null : null;
  const artworkUrl =
    live ? (clean(remote?.artworkUrl) ?? null) : null;
  const { canGoNext, canGoPrevious } = mprisQueueCapabilities(input.queueState);

  return {
    trackKey: live ? input.activeTrackPath : null,
    title,
    artist,
    artists,
    album,
    durationMs,
    artworkKey,
    artworkUrl,
    canPlay: live && Boolean(input.activeTrackPath || queueTrack),
    canPause: live && (input.livePhase === "playing" || input.livePhase === "paused"),
    canSeek: live && input.canSeek,
    canGoNext,
    canGoPrevious,
    loopStatus: mprisLoopStatus(input.queueState.repeat),
    shuffle: input.queueState.shuffle,
  };
}
