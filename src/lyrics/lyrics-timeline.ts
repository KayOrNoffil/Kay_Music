import type { LineData } from "./types.ts";

export interface TimedLyricLine extends LineData {
  startTime: number;
  endTime?: number;
}

export type LyricTimelineKind = "timed" | "plain" | "instrumental" | "empty";
export type LyricLineDensity = "normal" | "dense" | "very-dense";

export interface LyricTimeline {
  kind: LyricTimelineKind;
  lines: TimedLyricLine[];
  plain: string;
  hasWordSync: boolean;
}

export interface LyricTimelineSource {
  plain?: string | null;
  lines?: ReadonlyArray<LineData> | null;
  instrumental?: boolean;
}

export interface LyricsSyncContext {
  source: "LIVE" | "DEMO";
  trackKey: string | null;
}

export interface LyricsSyncState {
  source: "LIVE" | "DEMO";
  trackKey: string | null;
  positionMs: number;
  activeIndex: number;
}

export interface ApplyLyricsPositionOptions {
  authoritative?: boolean;
  backwardSeekThresholdMs?: number;
  maxForwardFrameJumpMs?: number;
}

export const DEFAULT_BACKWARD_SEEK_THRESHOLD_MS = 1_200;
export const DEFAULT_MAX_FORWARD_FRAME_JUMP_MS = 10_000;

function buildPlainFromLines(lines: readonly TimedLyricLine[]): string {
  const chunks: string[] = [];
  for (const line of lines) {
    if (chunks[chunks.length - 1] !== line.text) chunks.push(line.text);
  }
  return chunks.join("\n");
}

function sanitizeLines(data: LyricTimelineSource | null | undefined): TimedLyricLine[] {
  if (!data?.lines) return [];

  const candidates: TimedLyricLine[] = [];
  for (const line of data.lines) {
    if (!line || typeof line.text !== "string") continue;
    const text = line.text.trim();
    if (!text) continue;
    if (typeof line.startTime !== "number" || !Number.isFinite(line.startTime)) continue;
    if (line.startTime < 0) continue;

    const candidate: TimedLyricLine = { ...line, text, startTime: line.startTime };
    if (typeof line.endTime === "number" && Number.isFinite(line.endTime) && line.endTime >= line.startTime) {
      candidate.endTime = line.endTime;
    } else {
      delete candidate.endTime;
    }
    const words = sanitizeWords(line.words, text, line.startTime);
    if (words !== null) {
      candidate.words = words;
    } else {
      delete candidate.words;
    }
    candidates.push(candidate);
  }

  candidates.sort((left, right) => left.startTime - right.startTime);

  const seen = new Set<string>();
  const unique: TimedLyricLine[] = [];
  for (const candidate of candidates) {
    const key = `${candidate.startTime}\u0000${candidate.text}`;
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(candidate);
  }
  return unique;
}

// Real word timings survive only when they are internally consistent: finite,
// non-negative, inside the line, and strictly non-decreasing. Anything else is
// dropped so the visual layer can fall back to synthetic timing and say so.
function normalizeWordToken(text: string): string {
  return text.toLowerCase().replace(/[^\p{L}\p{N}']/gu, "");
}

function wordsDescribeLine(
  lineText: string,
  words: readonly { text: string }[],
): boolean {
  const tokens = lineText
    .split(/\s+/)
    .map((token) => token.trim())
    .filter(Boolean);
  if (tokens.length !== words.length) {
    return false;
  }
  return tokens.every(
    (token, index) =>
      normalizeWordToken(token) === normalizeWordToken(words[index].text),
  );
}

function sanitizeWords(
  words: LineData["words"],
  lineText: string,
  lineStartTime: number,
): { text: string; startTime: number; endTime?: number }[] | null {
  if (!Array.isArray(words) || words.length === 0) return null;
  const cleaned: { text: string; startTime: number; endTime?: number }[] = [];
  let previous = -Infinity;
  for (const word of words) {
    if (!word || typeof word.text !== "string") return null;
    const text = word.text.trim();
    if (text === "") return null;
    if (typeof word.startTime !== "number" || !Number.isFinite(word.startTime)) return null;
    if (word.startTime < lineStartTime - 0.001 || word.startTime < 0) return null;
    if (word.startTime < previous - 0.001) return null;
    previous = word.startTime;
    const entry: { text: string; startTime: number; endTime?: number } = {
      text,
      startTime: word.startTime,
    };
    if (typeof word.endTime === "number" && Number.isFinite(word.endTime) && word.endTime >= word.startTime) {
      entry.endTime = word.endTime;
    }
    cleaned.push(entry);
  }
  if (cleaned.length === 0 || !wordsDescribeLine(lineText, cleaned)) {
    return null;
  }
  return cleaned;
}

function resolveEndTimes(lines: TimedLyricLine[], durationSec: number | undefined): void {
  const hasDuration = typeof durationSec === "number" && Number.isFinite(durationSec) && durationSec > 0;

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    const nextStart = lines[index + 1]?.startTime;

    let endTime = line.endTime;
    if (endTime !== undefined && nextStart !== undefined && endTime > nextStart) {
      endTime = nextStart;
    }
    if (endTime === undefined) {
      if (nextStart !== undefined) endTime = nextStart;
      else if (hasDuration && durationSec > line.startTime) endTime = durationSec;
    }

    if (endTime !== undefined) line.endTime = endTime;
    else delete line.endTime;
  }
}

export function buildLyricTimeline(
  data: LyricTimelineSource | null | undefined,
  durationSec?: number,
): LyricTimeline {
  if (!data) {
    return { kind: "empty", lines: [], plain: "", hasWordSync: false };
  }

  if (data.instrumental === true) {
    return { kind: "instrumental", lines: [], plain: "", hasWordSync: false };
  }

  const plain = typeof data.plain === "string" && data.plain.trim().length > 0 ? data.plain : "";
  const lines = sanitizeLines(data);

  if (lines.length === 0) {
    if (plain) return { kind: "plain", lines: [], plain, hasWordSync: false };
    return { kind: "empty", lines: [], plain: "", hasWordSync: false };
  }

  resolveEndTimes(lines, durationSec);
  const hasWordSync = lines.some(
    (line) => Array.isArray(line.words) && line.words.length > 0,
  );
  return {
    kind: "timed",
    lines,
    plain: plain || buildPlainFromLines(lines),
    hasWordSync,
  };
}

export function findLineIndex(lines: readonly TimedLyricLine[], positionSec: number): number {
  if (!Number.isFinite(positionSec) || positionSec < 0 || lines.length === 0) return -1;

  let low = 0;
  let high = lines.length - 1;
  let candidate = -1;

  while (low <= high) {
    const middle = Math.floor((low + high) / 2);
    if (lines[middle].startTime <= positionSec) {
      candidate = middle;
      low = middle + 1;
    } else {
      high = middle - 1;
    }
  }

  if (candidate < 0) return -1;

  const endTime = lines[candidate].endTime;
  if (endTime !== undefined && positionSec >= endTime) return -1;
  return candidate;
}

export function resolveActiveLineIndex(
  lines: readonly TimedLyricLine[],
  previousIndex: number,
  previousPositionMs: number,
  nextPositionMs: number,
  backwardSeekThresholdMs = DEFAULT_BACKWARD_SEEK_THRESHOLD_MS,
): number {
  if (!Number.isFinite(nextPositionMs) || nextPositionMs < 0) return previousIndex;

  const threshold = Number.isFinite(backwardSeekThresholdMs) && backwardSeekThresholdMs >= 0
    ? backwardSeekThresholdMs
    : DEFAULT_BACKWARD_SEEK_THRESHOLD_MS;
  const previousPosition = Number.isFinite(previousPositionMs) && previousPositionMs >= 0
    ? previousPositionMs
    : nextPositionMs;

  const smallBackwardStep = nextPositionMs < previousPosition
    && previousPosition - nextPositionMs <= threshold;
  const effectivePositionMs = smallBackwardStep
    ? Math.max(previousPosition, nextPositionMs)
    : nextPositionMs;

  return findLineIndex(lines, effectivePositionMs / 1000);
}

function isLiveContext(context: LyricsSyncContext): boolean {
  return context.source === "LIVE"
    && typeof context.trackKey === "string"
    && context.trackKey.length > 0;
}

function inactiveState(context: LyricsSyncContext, positionMs: number): LyricsSyncState {
  return {
    source: context.source,
    trackKey: context.trackKey,
    positionMs: Number.isFinite(positionMs) && positionMs > 0 ? positionMs : 0,
    activeIndex: -1,
  };
}

export function createLyricsSyncState(
  context: LyricsSyncContext,
  lines: readonly TimedLyricLine[],
  positionMs = 0,
): LyricsSyncState {
  const safePosition = Number.isFinite(positionMs) && positionMs > 0 ? positionMs : 0;
  if (!isLiveContext(context)) return inactiveState(context, safePosition);
  return {
    source: context.source,
    trackKey: context.trackKey,
    positionMs: safePosition,
    activeIndex: findLineIndex(lines, safePosition / 1000),
  };
}

export function applyLyricsPosition(
  state: LyricsSyncState,
  context: LyricsSyncContext,
  lines: readonly TimedLyricLine[],
  positionMs: number,
  options: ApplyLyricsPositionOptions = {},
): LyricsSyncState {
  const threshold = Number.isFinite(options.backwardSeekThresholdMs)
    && (options.backwardSeekThresholdMs ?? 0) >= 0
    ? options.backwardSeekThresholdMs as number
    : DEFAULT_BACKWARD_SEEK_THRESHOLD_MS;
  const maxForwardJump = Number.isFinite(options.maxForwardFrameJumpMs)
    && (options.maxForwardFrameJumpMs ?? 0) >= 0
    ? options.maxForwardFrameJumpMs as number
    : DEFAULT_MAX_FORWARD_FRAME_JUMP_MS;
  const authoritative = options.authoritative === true;

  if (!isLiveContext(context)) return inactiveState(context, positionMs);
  if (!Number.isFinite(positionMs) || positionMs < 0) return state;

  const sameContext = state.source === context.source && state.trackKey === context.trackKey;
  if (!sameContext) {
    const resetState: LyricsSyncState = {
      source: context.source,
      trackKey: context.trackKey,
      positionMs: 0,
      activeIndex: findLineIndex(lines, 0),
    };
    if (!authoritative && positionMs > maxForwardJump) return resetState;
    return {
      ...resetState,
      positionMs,
      activeIndex: findLineIndex(lines, positionMs / 1000),
    };
  }

  if (authoritative) {
    return {
      ...state,
      positionMs,
      activeIndex: findLineIndex(lines, positionMs / 1000),
    };
  }

  const delta = positionMs - state.positionMs;
  if (delta > maxForwardJump) return state;
  if (delta < -threshold) return state;

  const effectivePosition = Math.max(state.positionMs, positionMs);
  return {
    ...state,
    positionMs: effectivePosition,
    activeIndex: findLineIndex(lines, effectivePosition / 1000),
  };
}

export function lineDensity(text: string): LyricLineDensity {
  const length = typeof text === "string" ? text.trim().length : 0;
  if (length > 110) return "very-dense";
  if (length > 64) return "dense";
  return "normal";
}
