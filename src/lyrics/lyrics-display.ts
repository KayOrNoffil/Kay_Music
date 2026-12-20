// Pure helpers for resolving a lyrics lookup result into UI state.
// Extracted from App.tsx so the lookup result transitions (P0-B) can be
// unit-tested without a DOM/React test environment.

import { hasUsableLyricsContent } from "./lyrics-cache.ts";
import type { TimedLyricLine } from "./lyrics-timeline.ts";

export type LyricsDisplayState =
  | "IDLE"
  | "SEARCHING"
  | "FOUND"
  | "NOT_FOUND"
  | "INSTRUMENTAL"
  | "OFFLINE"
  | "ERROR";

export interface LyricsLookupViewData {
  plain?: string;
  lines?: ReadonlyArray<{
    text?: string;
    startTime?: number;
    endTime?: number;
    // Real per-word timings (enhanced LRC). They must survive this layer: it
    // feeds buildLyricTimeline() and therefore the KINETIC word timeline.
    words?: ReadonlyArray<{ text?: string; startTime?: number; endTime?: number }>;
  }>;
  instrumental?: boolean;
}

export interface LyricsLookupViewResult {
  status: "success" | "not_found" | "error" | "cached" | "aborted";
  data?: LyricsLookupViewData;
}

export interface LyricsDisplayResult {
  state: LyricsDisplayState;
  plain: string;
  lines: TimedLyricLine[];
  instrumental: boolean;
  hasTimestamps: boolean;
}

const EMPTY_DISPLAY_RESULT: Omit<LyricsDisplayResult, "state"> = {
  plain: "",
  lines: [],
  instrumental: false,
  hasTimestamps: false,
};

function sanitizeDisplayLines(data: LyricsLookupViewData | undefined): TimedLyricLine[] {
  if (!Array.isArray(data?.lines)) return [];

  const lines: TimedLyricLine[] = [];
  for (const line of data.lines) {
    if (!line || typeof line.text !== "string") continue;
    const text = line.text.trim();
    if (!text) continue;
    if (typeof line.startTime !== "number" || !Number.isFinite(line.startTime)) continue;
    if (line.startTime < 0) continue;

    const sanitized: TimedLyricLine = { text, startTime: line.startTime };
    if (typeof line.endTime === "number" && Number.isFinite(line.endTime) && line.endTime >= line.startTime) {
      sanitized.endTime = line.endTime;
    }
    // K2.8.1: word timings used to be dropped right here, which silently forced
    // every track into synthetic timing no matter what the source supplied.
    const words = sanitizeWordTimings(line.words, line.startTime);
    if (words) {
      sanitized.words = words;
    }
    lines.push(sanitized);
  }
  return lines;
}

type LookupLine = NonNullable<LyricsLookupViewData["lines"]>[number];
type LookupWord = NonNullable<LookupLine["words"]>[number];

// Word timings pass through only when they are complete and consistent; a
// partial set would desynchronise words from the sentence, so it is dropped.
function sanitizeWordTimings(
  words: ReadonlyArray<LookupWord> | undefined,
  lineStartTime: number,
): { text: string; startTime: number; endTime?: number }[] | null {
  if (!Array.isArray(words) || words.length === 0) return null;
  const cleaned: { text: string; startTime: number; endTime?: number }[] = [];
  let previous = -Infinity;
  for (const word of words) {
    if (!word || typeof word.text !== "string") return null;
    const text = word.text.trim();
    if (text === "") return null;
    const start = word.startTime;
    if (typeof start !== "number" || !Number.isFinite(start) || start < 0) return null;
    if (start < lineStartTime - 0.001 || start < previous - 0.001) return null;
    previous = start;
    const entry: { text: string; startTime: number; endTime?: number } = { text, startTime: start };
    if (typeof word.endTime === "number" && Number.isFinite(word.endTime) && word.endTime >= start) {
      entry.endTime = word.endTime;
    }
    cleaned.push(entry);
  }
  return cleaned.length > 0 ? cleaned : null;
}

function derivePlainText(data: LyricsLookupViewData | undefined, lines: readonly TimedLyricLine[]): string {
  if (!data) {
    return "";
  }
  if (typeof data.plain === "string" && data.plain.trim().length > 0) {
    return data.plain;
  }
  return lines.map((line) => line.text).join("\n");
}

/**
 * Resolve a lookup result into the explicit UI state and lyrics text.
 * A successful lookup never degrades to demo content: results without usable
 * lyrics become NOT_FOUND instead of an empty FOUND.
 */
export function resolveLyricsDisplay(result: LyricsLookupViewResult): LyricsDisplayResult {
  switch (result.status) {
    case "cached":
    case "success": {
      if (result.data?.instrumental) {
        return { ...EMPTY_DISPLAY_RESULT, state: "INSTRUMENTAL", instrumental: true };
      }
      if (!hasUsableLyricsContent(result.data)) {
        return { ...EMPTY_DISPLAY_RESULT, state: "NOT_FOUND" };
      }
      const lines = sanitizeDisplayLines(result.data);
      return {
        state: "FOUND",
        plain: derivePlainText(result.data, lines),
        lines,
        instrumental: false,
        hasTimestamps: lines.length > 0,
      };
    }
    case "not_found":
      return { ...EMPTY_DISPLAY_RESULT, state: "NOT_FOUND" };
    case "error":
      return { ...EMPTY_DISPLAY_RESULT, state: "ERROR" };
    default:
      return { ...EMPTY_DISPLAY_RESULT, state: "ERROR" };
  }
}

/**
 * Guard against stale async lookups: a result may only be applied when the
 * effect is still active, the source is LIVE, and the requested track is
 * still the current track.
 */
export function shouldApplyLookupResult(params: {
  disposed: boolean;
  requestedPath: string | null;
  currentPath: string | null;
  activeSource: "DEMO" | "LIVE";
  /** Batch 5: optional loadId correlation for the in-flight lookup. */
  requestedLoadId?: number | null;
  currentLoadId?: number | null;
}): boolean {
  if (
    params.requestedLoadId !== undefined &&
    params.requestedLoadId !== null &&
    params.currentLoadId !== params.requestedLoadId
  ) {
    return false;
  }
  return (
    !params.disposed &&
    params.activeSource === "LIVE" &&
    params.requestedPath !== null &&
    params.requestedPath === params.currentPath
  );
}
