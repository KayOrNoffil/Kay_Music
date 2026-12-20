// Word-level timeline and per-word visual state for KINETIC K2.8.
//
// Two responsibilities, deliberately kept pure and frame-independent:
//
// 1. buildWordTimeline() turns a lyric line into a per-word schedule. Real
//    timings are used only when the source actually provided them; otherwise the
//    words are distributed sequentially over the line (weighted by word length)
//    and the timeline reports mode "SEQUENTIAL" so nothing can claim vocal
//    accuracy it does not have.
//
// 2. computeWordStates() turns (timeline, line-relative time) into a small,
//    bounded per-word state used by the renderer for emphasis. It never moves
//    words in layout space: the composition stays exactly as built (K2.7a), and
//    only bounded scale/opacity offsets plus a glow are applied per frame.

import type { KineticLine, WordVisualState } from "./kinetic-types.ts";

export type WordTimelineMode = "REAL" | "SEQUENTIAL";

export interface WordTiming {
  index: number;
  startMs: number;
  endMs: number;
  source: "real" | "synthetic";
}

export interface WordTimeline {
  mode: WordTimelineMode;
  /** Timings are always line-relative: index 0 starts at 0 ms. */
  timings: WordTiming[];
  lineStartMs: number;
  lineEndMs: number;
  /** True when at least one word carried a real source timestamp. */
  hasRealWords: boolean;
}

export interface WordTimelineOptions {
  /** Line length used when the source has no explicit end time. */
  fallbackLineMs?: number;
  /** Longest span the sequential reveal may occupy (fraction of the line). */
  sequentialSpanRatio?: number;
  /** Longest per-word step in the sequential fallback. */
  maxStepMs?: number;
}

const DEFAULT_FALLBACK_LINE_MS = 2600;
const DEFAULT_SEQUENTIAL_SPAN_RATIO = 0.72;
const DEFAULT_MAX_STEP_MS = 420;

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function finiteOr(value: number | undefined, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

// Sequential fallback: words are spread over the first part of the line,
// weighted by their length so long words hold the screen longer. This is the
// reference behaviour (see /home/kay/Загрузки/kin lir.zip, wordTimes()):
// span = min(line * 0.72, words * 0.42 s), weight = length + 2.
function sequentialTimings(
  words: KineticLine["words"],
  lineDurationMs: number,
  options: WordTimelineOptions,
): WordTiming[] {
  const count = words.length;
  if (count === 0) return [];
  const spanRatio = clamp(
    finiteOr(options.sequentialSpanRatio, DEFAULT_SEQUENTIAL_SPAN_RATIO),
    0.2,
    1,
  );
  const maxStep = Math.max(
    80,
    finiteOr(options.maxStepMs, DEFAULT_MAX_STEP_MS),
  );
  const available = Math.max(320, lineDurationMs);
  const span = Math.min(available * spanRatio, count * maxStep);
  const weights = words.map((word) => Math.max(3, word.text.length + 2));
  const total = weights.reduce((sum, weight) => sum + weight, 0);
  const timings: WordTiming[] = [];
  let cursor = 0;
  for (let index = 0; index < count; index += 1) {
    const startMs = (span * cursor) / total;
    cursor += weights[index]!;
    const nextMs = (span * cursor) / total;
    timings.push({
      index,
      startMs: Math.round(startMs),
      endMs: Math.round(nextMs),
      source: "synthetic",
    });
  }
  return timings;
}

export function buildWordTimeline(
  line: KineticLine | null,
  lineStartMs: number,
  lineEndMs: number | null,
  options: WordTimelineOptions = {},
): WordTimeline {
  if (!line || line.words.length === 0) {
    return {
      mode: "SEQUENTIAL",
      timings: [],
      lineStartMs,
      lineEndMs: lineEndMs ?? lineStartMs,
      hasRealWords: false,
    };
  }

  const absoluteEnd =
    lineEndMs !== null && Number.isFinite(lineEndMs) && lineEndMs > lineStartMs
      ? lineEndMs
      : lineStartMs + finiteOr(options.fallbackLineMs, DEFAULT_FALLBACK_LINE_MS);
  const resolvedEnd = absoluteEnd - lineStartMs;

  const real =
    line.words.length > 0 &&
    line.words.every(
      (word) =>
        word.source === "real" &&
        typeof word.startMs === "number" &&
        Number.isFinite(word.startMs),
    );

  if (!real) {
    return {
      mode: "SEQUENTIAL",
      timings: sequentialTimings(line.words, resolvedEnd, options),
      lineStartMs,
      lineEndMs: resolvedEnd,
      hasRealWords: false,
    };
  }

  const timings: WordTiming[] = line.words.map((word, index) => {
    const startMs = finiteOr(word.startMs, lineStartMs) - lineStartMs;
    const explicitEnd =
      typeof word.endMs === "number" && Number.isFinite(word.endMs)
        ? word.endMs - lineStartMs
        : null;
    const nextStart = line.words[index + 1]?.startMs;
    let endMs =
      explicitEnd !== null && explicitEnd > startMs
        ? explicitEnd
        : nextStart !== undefined && Number.isFinite(nextStart)
          ? nextStart - lineStartMs
          : resolvedEnd;
    if (!(endMs > startMs)) {
      endMs =
        startMs +
        Math.max(
          120,
          resolvedEnd > startMs ? (resolvedEnd - startMs) / line.words.length : 260,
        );
    }
    return { index, startMs, endMs, source: "real" as const };
  });

  return {
    mode: "REAL",
    timings,
    lineStartMs,
    lineEndMs: resolvedEnd,
    hasRealWords: true,
  };
}

export interface WordStateOptions {
  /** How early (ms) a word begins to arrive before its own timestamp. */
  leadMs?: number;
  /** Entrance duration (ms). */
  revealMs?: number;
  /** Alpha floor for words that have not arrived yet. */
  pendingAlpha?: number;
  /** Contrast reduction applied to words already sung. */
  pastDim?: number;
  reducedMotion?: boolean;
}

const DEFAULT_LEAD_MS = 260;
const DEFAULT_REVEAL_MS = 320;

function smoothstep(value: number): number {
  const t = clamp(value, 0, 1);
  return t * t * (3 - 2 * t);
}

// Bounded per-word visual state. Everything returned here is a 0..1 factor;
// the renderer maps it onto small offsets (<=5% of the font size), never onto
// layout positions.
export function computeWordStates(
  timeline: WordTimeline | null,
  elapsedMs: number,
  options: WordStateOptions = {},
): WordVisualState[] {
  if (!timeline || timeline.timings.length === 0) return [];
  const reduced = options.reducedMotion === true;
  const lead = reduced ? 0 : Math.max(0, finiteOr(options.leadMs, DEFAULT_LEAD_MS));
  const revealMs = reduced ? 0 : Math.max(1, finiteOr(options.revealMs, DEFAULT_REVEAL_MS));

  return timeline.timings.map((timing) => {
    const duration = Math.max(0, timing.endMs - timing.startMs);
    const appearStart = timing.startMs - lead;
    const reveal = reduced
      ? 1
      : smoothstep((elapsedMs - appearStart) / revealMs);
    const beforeStart = elapsedMs < timing.startMs;
    // Emphasis ramps in on the word's own time, holds for its duration, and
    // releases with a short tail so neighbouring words cross-fade.
    const active = beforeStart
      ? 0
      : smoothstep(
          Math.min(
            (elapsedMs - timing.startMs) / 110,
            (timing.startMs + duration + 150 - elapsedMs) / 150,
          ),
        );
    const past = smoothstep((elapsedMs - (timing.startMs + duration)) / 420);
    return { reveal, active, past };
  });
}

export interface WordFrame {
  timeline: WordTimeline;
  states: WordVisualState[];
  /** Line-relative time used for this frame. */
  elapsedMs: number;
  activeIndex: number | null;
}

export function summarizeWordFrame(
  timeline: WordTimeline,
  states: WordVisualState[],
  elapsedMs: number,
): WordFrame {
  // The active word is the one whose own timing window contains the current
  // time. This is exact and cannot lag behind a ramp: the emphasis curves only
  // shape the look, never the identity of the word being sung.
  let activeIndex: number | null = null;
  for (let index = 0; index < timeline.timings.length; index += 1) {
    const timing = timeline.timings[index]!;
    if (elapsedMs >= timing.startMs && elapsedMs < timing.endMs) {
      activeIndex = index;
      break;
    }
  }
  if (activeIndex === null) {
    let best = 0;
    for (let index = 0; index < states.length; index += 1) {
      const value = states[index]!.active;
      if (value > best) {
        best = value;
        activeIndex = index;
      }
    }
  }
  if (activeIndex === null) {
    // Between words (or before the first one): the last word whose time has
    // already passed stays the reference for light and emphasis.
    for (let index = timeline.timings.length - 1; index >= 0; index -= 1) {
      if (timeline.timings[index]!.startMs <= elapsedMs) {
        activeIndex = index;
        break;
      }
    }
  }
  return { timeline, states, elapsedMs, activeIndex };
}
