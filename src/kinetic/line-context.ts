// Lyric-derived context for KINETIC K2.5b.
// Pure, deterministic, and explicitly heuristic. It never claims to detect
// confirmed choruses, verses, bridges, BPM, beats, or musical sections. It only
// describes surface text properties: repetition, length, density, punctuation,
// and gaps between lines. These inform content-aware shot direction.

import type { KineticLine, KineticTrack } from "./kinetic-types.ts";

function normalize(text: string): string {
  return text
    .toLowerCase()
    .replace(/\s+/g, " ")
    .replace(/[.,;:!?]+$/, "")
    .trim();
}

function terminalPunctuation(text: string): boolean {
  return /[.,;:!?]$/.test(text.trim());
}

function isAllCaps(text: string): boolean {
  const letters = text.replace(/[^A-Za-z]/g, "");
  return letters.length > 0 && letters === letters.toUpperCase();
}

export interface LineContext {
  index: number;
  text: string;
  normalized: string;
  wordCount: number;
  charCount: number;
  isRepeatedLine: boolean;
  repeatCount: number;
  previousOccurrenceIndex: number | null;
  nextOccurrenceIndex: number | null;
  gapToPreviousMs: number | null;
  gapToNextMs: number | null;
  density: number; // average chars per word
  hasTerminalPunctuation: boolean;
  isAllCaps: boolean;
  isShortLine: boolean;
  isLongLine: boolean;
  // 0..1 suitability for a dramatic single-focal composition. Higher for short,
  // punchy, repeated, all-caps lines; lower for long prose-like lines.
  focalSuitability: number;
}

export interface LineContextResult {
  contexts: LineContext[];
  // Normalized line texts that appear more than once across the track.
  repeatedLines: Set<string>;
  // Indices of lines that look chorus-like by surface heuristics only.
  chorusCandidates: number[];
  // 0..1 measure of how much textual density varies across the track.
  densityVariation: number;
}

function lineStartMs(line: KineticLine): number {
  return typeof line.startMs === "number" && Number.isFinite(line.startMs)
    ? line.startMs
    : line.index * 5000;
}

export function buildLineContext(track: KineticTrack): LineContextResult {
  const lines = track.lines ?? [];
  const normalizedCounts = new Map<string, number>();
  for (const line of lines) {
    const n = normalize(line.text);
    normalizedCounts.set(n, (normalizedCounts.get(n) ?? 0) + 1);
  }
  const repeatedLines = new Set(
    [...normalizedCounts.entries()]
      .filter(([, count]) => count > 1)
      .map(([n]) => n),
  );

  // Index of each normalized text, in line order, to handle repeated words/lines.
  const occurrences = new Map<string, number[]>();
  for (let i = 0; i < lines.length; i += 1) {
    const n = normalize(lines[i].text);
    const arr = occurrences.get(n) ?? [];
    arr.push(i);
    occurrences.set(n, arr);
  }

  const contexts: LineContext[] = [];
  let prevDensity: number | null = null;
  let densityDeltaSum = 0;
  let densityDeltaCount = 0;

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const words = line.words ?? [];
    const text = line.text;
    const normalized = normalize(text);
    const wordCount = words.length > 0 ? words.length : text.split(/\s+/).filter(Boolean).length;
    const charCount = text.length;
    const density = wordCount > 0 ? charCount / Math.max(1, wordCount) : 0;
    const repeatCount = normalizedCounts.get(normalized) ?? 1;
    const occ = occurrences.get(normalized) ?? [];
    const occPosition = occ.indexOf(i);
    const isRepeatedLine = repeatCount > 1;
    const previousOccurrenceIndex =
      occPosition > 0 ? occ[occPosition - 1] : null;
    const nextOccurrenceIndex =
      occPosition >= 0 && occPosition < occ.length - 1
        ? occ[occPosition + 1]
        : null;

    const start = lineStartMs(line);
    const prevStart = previousOccurrenceIndex != null
      ? lineStartMs(lines[previousOccurrenceIndex])
      : null;
    const nextStart = nextOccurrenceIndex != null
      ? lineStartMs(lines[nextOccurrenceIndex])
      : null;
    const gapToPreviousMs =
      prevStart != null ? Math.max(0, start - prevStart) : null;
    const gapToNextMs =
      nextStart != null ? Math.max(0, nextStart - start) : null;

    const hasTerminalPunctuation = terminalPunctuation(text);
    const allCaps = isAllCaps(text);
    const isShortLine = wordCount <= 3;
    const isLongLine = wordCount >= 12;

    // Focal suitability heuristic: short, repeated, all-caps, non-punctuated
    // lines suit a dramatic focal composition; long prose lines do not.
    let focalSuitability = 0.5;
    if (isShortLine) focalSuitability += 0.25;
    if (isRepeatedLine) focalSuitability += 0.2;
    if (allCaps) focalSuitability += 0.15;
    if (!hasTerminalPunctuation) focalSuitability += 0.1;
    if (isLongLine) focalSuitability -= 0.3;
    focalSuitability = Math.min(1, Math.max(0, focalSuitability));

    if (prevDensity != null) {
      densityDeltaSum += Math.abs(density - prevDensity);
      densityDeltaCount += 1;
    }
    prevDensity = density;

    contexts.push({
      index: i,
      text,
      normalized,
      wordCount,
      charCount,
      isRepeatedLine,
      repeatCount,
      previousOccurrenceIndex,
      nextOccurrenceIndex,
      gapToPreviousMs,
      gapToNextMs,
      density,
      hasTerminalPunctuation,
      isAllCaps: allCaps,
      isShortLine,
      isLongLine,
      focalSuitability,
    });
  }

  const densityVariation =
    densityDeltaCount > 0 ? densityDeltaSum / densityDeltaCount : 0;

  // Chorus candidates: repeated, short-ish, non-punctuated lines. Heuristic only.
  const chorusCandidates = contexts
    .filter(
      (c) =>
        c.isRepeatedLine &&
        c.wordCount <= 8 &&
        !c.hasTerminalPunctuation &&
        c.focalSuitability >= 0.6,
    )
    .map((c) => c.index);

  return {
    contexts,
    repeatedLines,
    chorusCandidates,
    densityVariation,
  };
}

export function contextForLine(
  result: LineContextResult,
  index: number,
): LineContext | null {
  return result.contexts.find((c) => c.index === index) ?? null;
}
