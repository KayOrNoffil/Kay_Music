// Lyrics sync integrity — pure validation of timed lyrics against a duration.
//
// Rules were calibrated against the existing library cache (v4 entries):
// 16 of 16 valid timed entries end before the track duration (natural tails
// are common, up to ~72s early), while the known-bad Kanye West — Stronger
// entry runs +19.75s past its 286s duration. We therefore allow a small
// relative tolerance for metadata rounding / last-line fades, capped to keep
// short tracks safe, and reject LRC whose timestamps run beyond it.
//
// Plain lyrics without timestamps are NOT invalid — the validator reports a
// distinct "no-timings" status so callers can keep plain lyrics.

export const SYNC_TOLERANCE_RATIO = 0.03;
export const SYNC_TOLERANCE_MIN_SEC = 3;
export const SYNC_TOLERANCE_MAX_SEC = 10;

export interface SyncTimedWord {
  text?: string;
  startTime?: number;
  endTime?: number;
}

export interface SyncTimedLine {
  text?: string;
  startTime?: number;
  endTime?: number;
  words?: readonly SyncTimedWord[];
}

export type LyricsSyncStatus =
  | "ok"
  | "no-timings"
  | "unchecked"
  | "invalid";

export type LyricsSyncInvalidReason =
  | "invalid-timestamp"
  | "overrun";

export interface LyricsSyncValidation {
  status: LyricsSyncStatus;
  valid: boolean;
  durationSec: number | null;
  toleranceSec: number | null;
  maxTimestampSec: number | null;
  overrunSec: number | null;
  timedLineCount: number;
  linesBeyondTolerance: number;
  reason?: LyricsSyncInvalidReason;
}

/** Relative tolerance capped at 10s (3% of duration, at least 3s). */
export function syncDurationToleranceSec(durationSec: number): number {
  if (!Number.isFinite(durationSec) || durationSec <= 0) {
    return 0;
  }
  return Math.min(
    SYNC_TOLERANCE_MAX_SEC,
    Math.max(SYNC_TOLERANCE_MIN_SEC, durationSec * SYNC_TOLERANCE_RATIO),
  );
}

function isFiniteNonNegative(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

/**
 * Validate timed lines against the actual track duration.
 *
 * - No timed lines => `no-timings` (valid; plain lyrics are unaffected).
 * - No usable duration => `unchecked` (valid; nothing to compare against).
 * - Any invalid/negative timestamp (lines or words) => `invalid`.
 * - Any line/word timestamp beyond duration + tolerance => `invalid`.
 *   Existing timestamps are never clamped or rewritten here.
 */
export function validateSyncedLyricsTiming(
  lines: readonly SyncTimedLine[] | null | undefined,
  durationSec?: number | null,
): LyricsSyncValidation {
  const timed: SyncTimedLine[] = Array.isArray(lines) ? lines : [];
  const hasTimedLines = timed.some(
    (line) =>
      line !== null &&
      typeof line === "object" &&
      typeof line.text === "string" &&
      line.text.trim().length > 0 &&
      line.startTime !== undefined,
  );
  if (!hasTimedLines) {
    return {
      status: "no-timings",
      valid: true,
      durationSec:
        typeof durationSec === "number" &&
        Number.isFinite(durationSec) &&
        durationSec > 0
          ? durationSec
          : null,
      toleranceSec: null,
      maxTimestampSec: null,
      overrunSec: null,
      timedLineCount: 0,
      linesBeyondTolerance: 0,
    };
  }

  let maxTimestamp = -Infinity;
  let invalidTimestamp = false;
  const starts: number[] = [];
  const ends: number[] = [];

  for (const line of timed) {
    if (line === null || typeof line !== "object") {
      continue;
    }
    if (line.startTime !== undefined) {
      if (!isFiniteNonNegative(line.startTime)) {
        invalidTimestamp = true;
      } else {
        starts.push(line.startTime);
        maxTimestamp = Math.max(maxTimestamp, line.startTime);
      }
    }
    if (line.endTime !== undefined) {
      if (!isFiniteNonNegative(line.endTime)) {
        invalidTimestamp = true;
      } else {
        if (
          typeof line.startTime === "number" &&
          isFiniteNonNegative(line.startTime) &&
          line.endTime < line.startTime
        ) {
          invalidTimestamp = true;
        }
        ends.push(line.endTime);
        maxTimestamp = Math.max(maxTimestamp, line.endTime);
      }
    }
    if (Array.isArray(line.words)) {
      for (const word of line.words) {
        if (!word || typeof word !== "object") continue;
        if (word.startTime !== undefined) {
          if (!isFiniteNonNegative(word.startTime)) {
            invalidTimestamp = true;
          } else {
            maxTimestamp = Math.max(maxTimestamp, word.startTime);
          }
        }
        if (word.endTime !== undefined) {
          if (!isFiniteNonNegative(word.endTime)) {
            invalidTimestamp = true;
          } else {
            maxTimestamp = Math.max(maxTimestamp, word.endTime);
          }
        }
      }
    }
  }

  const validDuration =
    typeof durationSec === "number" &&
    Number.isFinite(durationSec) &&
    durationSec > 0
      ? durationSec
      : null;
  const toleranceSec =
    validDuration !== null ? syncDurationToleranceSec(validDuration) : null;

  if (invalidTimestamp) {
    return {
      status: "invalid",
      valid: false,
      durationSec: validDuration,
      toleranceSec,
      maxTimestampSec: Number.isFinite(maxTimestamp) ? maxTimestamp : null,
      overrunSec: null,
      timedLineCount: starts.length,
      linesBeyondTolerance: 0,
      reason: "invalid-timestamp",
    };
  }

  if (
    validDuration === null ||
    toleranceSec === null ||
    !Number.isFinite(maxTimestamp)
  ) {
    return {
      status: "unchecked",
      valid: true,
      durationSec: validDuration,
      toleranceSec,
      maxTimestampSec: Number.isFinite(maxTimestamp) ? maxTimestamp : null,
      overrunSec: null,
      timedLineCount: starts.length,
      linesBeyondTolerance: 0,
    };
  }

  const allowedEnd = validDuration + toleranceSec;
  const linesBeyondTolerance = starts.filter(
    (start) => start > allowedEnd,
  ).length;
  const overrunSec = Math.max(0, maxTimestamp - validDuration);
  if (maxTimestamp > allowedEnd) {
    return {
      status: "invalid",
      valid: false,
      durationSec: validDuration,
      toleranceSec,
      maxTimestampSec: maxTimestamp,
      overrunSec,
      timedLineCount: starts.length,
      linesBeyondTolerance,
      reason: "overrun",
    };
  }

  return {
    status: "ok",
    valid: true,
    durationSec: validDuration,
    toleranceSec,
    maxTimestampSec: maxTimestamp,
    overrunSec,
    timedLineCount: starts.length,
    linesBeyondTolerance,
  };
}

/** Convenience boolean for callers that only need accept/reject. */
export function isLyricsSyncTimingValid(
  lines: readonly SyncTimedLine[] | null | undefined,
  durationSec?: number | null,
): boolean {
  return validateSyncedLyricsTiming(lines, durationSec).valid;
}
