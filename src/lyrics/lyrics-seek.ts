import { clampSeekPosition } from "../playback.ts";
import type { LyricTimeline } from "./lyrics-timeline.ts";

export interface LyricsSeekSelection {
  lineIndex: number;
  positionMs: number;
}

export function lyricStartTimeToMs(startTimeSec: number): number | null {
  if (!Number.isFinite(startTimeSec) || startTimeSec < 0) {
    return null;
  }
  const startTimeMs = Math.round(startTimeSec * 1000);
  return Number.isSafeInteger(startTimeMs) ? startTimeMs : null;
}

export function resolveLyricSeekPosition(
  timeline: LyricTimeline,
  selection: LyricsSeekSelection,
  durationMs: number | null | undefined,
): number | null {
  if (timeline.kind !== "timed") {
    return null;
  }
  if (
    !Number.isSafeInteger(selection.lineIndex) ||
    selection.lineIndex < 0
  ) {
    return null;
  }

  const line = timeline.lines[selection.lineIndex];
  if (!line) {
    return null;
  }

  const lineStartMs = lyricStartTimeToMs(line.startTime);
  if (lineStartMs === null) {
    return null;
  }
  if (
    !Number.isSafeInteger(selection.positionMs) ||
    selection.positionMs !== lineStartMs
  ) {
    return null;
  }
  if (
    typeof durationMs !== "number" ||
    !Number.isFinite(durationMs) ||
    durationMs <= 0
  ) {
    return null;
  }

  return clampSeekPosition(lineStartMs, durationMs);
}
