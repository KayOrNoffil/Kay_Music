// Lyrics → KINETIC adapter for K2.2.
// Converts existing Lyrics Engine data into the KINETIC render contract.
// Does not depend on LyricsStage, React JSX, or DOM elements.
// Does not duplicate lookup or timeline logic.
// Does not invent word timestamps.

import type { LyricTimeline } from "../lyrics/lyrics-timeline.ts";
import type { LineData } from "../lyrics/types.ts";
import type { LyricsDisplayState } from "../lyrics/lyrics-display.ts";
import type {
  KineticSource,
  KineticSyncMode,
  KineticTrack,
  KineticLine,
  KineticWord,
} from "./kinetic-types.ts";

export interface AdaptLyricsInput {
  source: KineticSource;
  timeline: LyricTimeline;
  activeIndex: number;
  plainText: string;
  state: LyricsDisplayState;
  trackName: string;
  artistName: string;
  albumName: string;
  /** Unicode-safe path/Library identity for LIVE tracks (QA-018). */
  trackPath?: string | null;
  /** Current Rust load id; a new id is a new playback identity. */
  loadId?: number | null;
  durationMs?: number | null;
  demoLines?: readonly string[];
  /**
   * DEMO only: timed demo lines that carry real word timings. Used by the
   * diagnostics build (?words=1) so the word-timing path can be exercised in a
   * browser without the desktop audio engine.
   */
  demoTimedLines?: readonly LineData[];
  demoIndex?: number;
}

function clampIndex(index: number, length: number): number {
  if (!Number.isFinite(index)) return -1;
  if (length <= 0) return -1;
  return Math.min(length - 1, Math.max(0, Math.trunc(index)));
}

function trackId(
  trackName: string,
  artistName: string,
  trackPath?: string | null,
): string {
  // A real path is already a unique, Unicode-safe identity: never sanitize it
  // through an ASCII whitelist that would collapse different Cyrillic names.
  const path = (trackPath ?? "").trim();
  if (path.length > 0) {
    return path;
  }
  const name = (trackName || "").trim() || "unknown-track";
  const artist = (artistName || "").trim() || "unknown-artist";
  // Fallback (DEMO/no path) is also Unicode-safe: never collapse non-Latin
  // names through an ASCII whitelist.
  return `${artist}|${name}`.normalize("NFC").toLowerCase();
}

function tokenizeWords(text: string): string[] {
  return text
    .split(/\s+/)
    .map((t) => t.trim())
    .filter(Boolean);
}

function lineToKineticLine(
  index: number,
  line: {
    text: string;
    startTime: number;
    endTime?: number;
    words?: { text: string; startTime: number; endTime?: number }[];
  },
): KineticLine {
  return {
    index,
    text: line.text,
    startMs: line.startTime * 1000,
    endMs:
      typeof line.endTime === "number" && Number.isFinite(line.endTime)
        ? line.endTime * 1000
        : undefined,
    words: buildKineticWords(line.text, line.words),
  };
}

// Real per-word timings are used only when they describe exactly this line's
// words. A mismatch (different token count or different token text) means the
// source data cannot be trusted word by word, so the words are marked
// synthetic and timed downstream. Synthetic timings are never presented as
// vocal-accurate.
function buildKineticWords(
  text: string,
  timings?: { text: string; startTime: number; endTime?: number }[],
): KineticWord[] {
  const tokens = tokenizeWords(text);
  const usable =
    Array.isArray(timings) &&
    timings.length === tokens.length &&
    timings.every(
      (timing, index) =>
        typeof timing.startTime === "number" &&
        Number.isFinite(timing.startTime) &&
        normalizeToken(timing.text) === normalizeToken(tokens[index]!),
    );

  if (!usable) {
    return tokens.map(
      (token, index): KineticWord => ({
        text: token,
        indexInLine: index,
        startMs: undefined,
        endMs: undefined,
        durationMs: undefined,
        source: "synthetic",
      }),
    );
  }

  const list = timings as { text: string; startTime: number; endTime?: number }[];
  return tokens.map((token, index): KineticWord => {
    const timing = list[index]!;
    const startMs = timing.startTime * 1000;
    const rawEnd =
      typeof timing.endTime === "number" && Number.isFinite(timing.endTime)
        ? timing.endTime * 1000
        : undefined;
    const endMs = rawEnd !== undefined && rawEnd > startMs ? rawEnd : undefined;
    return {
      text: token,
      indexInLine: index,
      startMs,
      endMs,
      durationMs: endMs !== undefined ? endMs - startMs : undefined,
      source: "real",
    };
  });
}

function normalizeToken(text: string): string {
  return text.toLowerCase().replace(/[^\p{L}\p{N}']/gu, "");
}

function plainLineToKineticLine(index: number, text: string): KineticLine {
  return {
    index,
    text,
    startMs: undefined,
    endMs: undefined,
    words: tokenizeWords(text).map(
      (text, i): KineticWord => ({
        text,
        indexInLine: i,
        startMs: undefined,
        endMs: undefined,
        durationMs: undefined,
        source: "synthetic" as const,
      }),
    ),
  };
}

export function adaptLyricsForKinetic(
  input: AdaptLyricsInput,
): KineticTrack {
  const {
    source,
    timeline,
    activeIndex,
    plainText,
    trackName,
    artistName,
    albumName,
    trackPath,
    loadId,
    durationMs,
    demoLines,
    demoTimedLines,
    demoIndex,
  } = input;

  let syncMode: KineticSyncMode = "EMPTY";
  let lines: KineticLine[] = [];
  let activeLineIndex: number | null = null;
  let plain = "";

  if (source === "LIVE") {
    if (
      timeline.kind === "timed" &&
      timeline.lines.length > 0 &&
      typeof timeline.plain === "string"
    ) {
      syncMode = "LINE_SYNC";
      const idx = clampIndex(activeIndex, timeline.lines.length);
      activeLineIndex = idx;
      lines = timeline.lines.map((line, i) => lineToKineticLine(i, line));
      plain = timeline.plain;
    } else if (
      timeline.kind === "plain" &&
      typeof timeline.plain === "string" &&
      timeline.plain.trim().length > 0
    ) {
      syncMode = "PLAIN";
      const parts = timeline.plain.split("\n").filter(Boolean);
      lines = parts.map((t, i) => plainLineToKineticLine(i, t));
      plain = timeline.plain;
    } else {
      syncMode = "EMPTY";
      plain = typeof plainText === "string" ? plainText : "";
    }
  } else {
    // DEMO: explicit demo content only, never presented as LIVE.
    const demoTimed = demoTimedLines ?? [];
    const demo = (demoLines ?? []).filter(Boolean);
    if (demoTimed.length > 0) {
      // A demo track may carry its own word timings (diagnostics build). They
      // are labelled by the data itself: real when the line supplied them.
      syncMode = "LINE_SYNC";
      activeLineIndex = clampIndex(demoIndex ?? 0, demoTimed.length);
      lines = demoTimed.map((line, i) => lineToKineticLine(i, line));
      plain = demoTimed.map((line) => line.text).join("\n");
    } else if (demo.length > 0) {
      syncMode = "PLAIN";
      lines = demo.map((t, i) => plainLineToKineticLine(i, t));
      const di = demoIndex ?? 0;
      activeLineIndex = clampIndex(di, demo.length);
      plain = demo.join("\n");
    } else {
      syncMode = "EMPTY";
      plain = typeof plainText === "string" ? plainText : "";
    }
  }

  const hasRealWordSync = lines.some((line) =>
    line.words.some((word) => word.source === "real"),
  );

  return {
    trackId: trackId(trackName, artistName, trackPath),
    loadId: loadId ?? null,
    trackPath: trackPath ?? null,
    trackName: trackName ?? "",
    artistName: artistName ?? "",
    albumName: albumName ?? "",
    durationMs:
      typeof durationMs === "number" && Number.isFinite(durationMs)
        ? durationMs
        : undefined,
    source,
    syncMode,
    hasRealWordSync,
    plain,
    lines,
    activeLineIndex,
    updatedAt: Date.now(),
  };
}
