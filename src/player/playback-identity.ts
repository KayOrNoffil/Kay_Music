// Batch 1 — playback load identity and event correlation.
//
// Every LIVE load attempt has a monotonic `loadId` assigned by Rust. The
// frontend keeps the active load as one state object `{ loadId, path, source }`
// and gates every status/frame/error/duration/queue/lyrics/visualizer update on
// BOTH source equality and loadId equality. A path check is an additional guard
// when both sides carry one; it is never used instead of loadId.

import type {
  AudioFrame,
  AudioFrameSource,
  PlaybackStatus,
} from "../audio-contract.ts";
import { displayTrack, type StoredTrack } from "./library.ts";

export interface ActiveLoad {
  /** Rust-assigned load id; null while a new LIVE load is in flight or for DEMO. */
  loadId: number | null;
  /** Active track path (LIVE) or null (DEMO/idle). */
  path: string | null;
  source: AudioFrameSource;
}

export const DEMO_ACTIVE_LOAD: ActiveLoad = {
  loadId: null,
  path: null,
  source: "DEMO",
};

/** A LIVE load request that was started but has not resolved yet. While in
 * this state `loadId` is null, so every event from the previous load is
 * rejected immediately — before the new Rust command finishes. */
export function pendingLiveLoad(path: string): ActiveLoad {
  return { loadId: null, path, source: "LIVE" };
}

export function isValidLiveLoadId(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isSafeInteger(value) &&
    value > 0
  );
}

export function sameActiveLoad(a: ActiveLoad, b: ActiveLoad): boolean {
  return a.loadId === b.loadId && a.path === b.path && a.source === b.source;
}

/**
 * Adopt a load_track response as the authoritative active load identity.
 * Returns null when the response cannot belong to the current pending load
 * (wrong source, missing identity, or a different path). This is what keeps
 * two rapid requests from mixing their Rust-assigned load ids.
 */
export function acceptLoadResponse(
  active: ActiveLoad,
  status: PlaybackStatus,
  expectedPath?: string,
): ActiveLoad | null {
  if (active.source !== "LIVE" || status.source !== "LIVE") {
    return null;
  }
  if (!isValidLiveLoadId(status.loadId)) {
    return null;
  }
  const statusPath =
    typeof status.trackPath === "string" && status.trackPath.length > 0
      ? status.trackPath
      : active.path;
  if (!statusPath) {
    return null;
  }
  if (expectedPath !== undefined && active.path !== expectedPath) {
    return null;
  }
  if (active.path !== null && statusPath !== active.path) {
    return null;
  }
  return { loadId: status.loadId, path: statusPath, source: "LIVE" };
}

/**
 * A LIVE status is accepted only when the active load is LIVE, the status is
 * LIVE, and the Rust-assigned load ids match. Source and load id are checked
 * as separate explicit conditions. When both sides carry a track path it must
 * match as well.
 */
export function isLiveStatusForActiveLoad(
  active: ActiveLoad,
  status: PlaybackStatus,
): boolean {
  if (active.source !== "LIVE") {
    return false;
  }
  if (status.source !== "LIVE") {
    return false;
  }
  if (active.loadId === null) {
    return false;
  }
  if (!isValidLiveLoadId(status.loadId)) {
    return false;
  }
  if (status.loadId !== active.loadId) {
    return false;
  }
  if (
    active.path !== null &&
    typeof status.trackPath === "string" &&
    status.trackPath.length > 0 &&
    status.trackPath !== active.path
  ) {
    return false;
  }
  return true;
}

/**
 * Frames are gated the same way as statuses. DEMO frames (loadId 0) are only
 * accepted while the active source is DEMO; LIVE frames must match the active
 * LIVE loadId. A DEMO source can never receive a LIVE frame and vice versa.
 */
export function isFrameForActiveLoad(
  active: ActiveLoad,
  frame: AudioFrame,
): boolean {
  if (active.source === "DEMO") {
    if (frame.source !== "DEMO") {
      return false;
    }
    return true;
  }
  if (active.source !== "LIVE") {
    return false;
  }
  if (frame.source !== "LIVE") {
    return false;
  }
  if (active.loadId === null) {
    return false;
  }
  if (!isValidLiveLoadId(frame.loadId)) {
    return false;
  }
  if (frame.loadId !== active.loadId) {
    return false;
  }
  if (
    active.path !== null &&
    typeof frame.trackPath === "string" &&
    frame.trackPath.length > 0 &&
    frame.trackPath !== active.path
  ) {
    return false;
  }
  return true;
}

/** DEMO statuses are only accepted while DEMO is the active source. */
export function isDemoStatusForActiveLoad(
  active: ActiveLoad,
  status: PlaybackStatus,
): boolean {
  return active.source === "DEMO" && status.source === "DEMO";
}

/**
 * Returns the path that is allowed to own the duration carried by `status`.
 * A stale status, a status from another load, or a status without a valid
 * duration returns null, so duration can never be persisted to another track.
 */
export function durationOwnerForStatus(
  active: ActiveLoad,
  status: PlaybackStatus,
): string | null {
  if (!isLiveStatusForActiveLoad(active, status)) {
    return null;
  }
  if (active.path === null) {
    return null;
  }
  if (
    typeof status.durationMs !== "number" ||
    !Number.isFinite(status.durationMs) ||
    status.durationMs <= 0
  ) {
    return null;
  }
  if (
    typeof status.trackPath === "string" &&
    status.trackPath.length > 0 &&
    status.trackPath !== active.path
  ) {
    return null;
  }
  return active.path;
}

export interface ActiveTrackState {
  track: StoredTrack | null;
  albumKey: string | null;
}

/**
 * Reactive metadata selector: keyed on the explicit active path (React state),
 * not on a hidden ref read. The array identity does not need to change for the
 * result to switch A → B.
 */
export function selectActiveTrackState(
  tracks: readonly StoredTrack[],
  activePath: string | null,
): ActiveTrackState {
  if (!activePath) {
    return { track: null, albumKey: null };
  }
  const track = tracks.find((candidate) => candidate.path === activePath) ?? null;
  if (!track) {
    return { track: null, albumKey: null };
  }
  const display = displayTrack(track);
  const album = display.album ?? "UNKNOWN ALBUM";
  const artist = track.albumArtist?.trim() || display.artist;
  return { track, albumKey: artist + "||" + album };
}
