// Phrase coherence for KINETIC K2.8.
//
// A lyric line must read as ONE phrase even when the shot is asymmetric or
// experimental. Shot builders place words with intent (stacked, radial,
// diagonal, ledger-columns), which is good, but some lines end up with a word
// (or a pair of words) stranded far away from every other word of the line: the
// eye cannot connect it to the sentence any more.
//
// This pass repairs exactly that: it detects lyric words that are *islands*
// (their own nearest neighbour is further away than a comfortable reading gap)
// and pulls them toward that neighbour until the phrase is a connected cluster
// again. It never reorders words, never moves the focal word, never touches
// labels or echo decoration, and it refuses any move that would create a
// collision or leave the safe rect. Composition shape is therefore preserved:
// a ledger keeps its two columns, a diagonal keeps its slope.
//
// Intentional spread (a ledger row, a wide banner) has a neighbour within the
// limit and is left untouched.

import type { PlacedWord } from "./kinetic-types.ts";
import type { Rect } from "./geometry.ts";
import { obbBounds, obbFromWord, obbIntersects } from "./geometry.ts";

export interface CoherenceOptions {
  /** Comfortable reading gap in em of the larger font of the pair. */
  maxGapEm?: number;
  /** Absolute floor for the gap, in px. */
  minGapPx?: number;
  /** Extra tolerance before a word counts as an island. */
  tolerancePx?: number;
  /** Maximum repair rounds. */
  rounds?: number;
}

const DEFAULT_MAX_GAP_EM = 1.15;
const DEFAULT_MIN_GAP_PX = 14;
// Tolerance in px so a small word sitting next to a very large display word is
// not counted as an island merely because the display needs room.
const DEFAULT_TOLERANCE_PX = 8;

function isLyricUnit(unit: PlacedWord): boolean {
  return unit.role !== "echo" && unit.role !== "label";
}

function isFocalUnit(unit: PlacedWord): boolean {
  return unit.role === "display" || unit.role === "accent";
}

// Half-size of a word projected onto a direction, honouring its rotation.
function projectedExtent(word: PlacedWord, ux: number, uy: number): number {
  const box = obbFromWord(word);
  const cos = Math.abs(Math.cos(box.rotation));
  const sin = Math.abs(Math.sin(box.rotation));
  const extentX = box.halfWidth * cos + box.halfHeight * sin;
  const extentY = box.halfWidth * sin + box.halfHeight * cos;
  return Math.abs(ux) * extentX + Math.abs(uy) * extentY;
}

// Gap between two words: centre distance minus both projected half-sizes.
export function wordGap(a: PlacedWord, b: PlacedWord): { gap: number; ux: number; uy: number; dist: number } {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const dist = Math.hypot(dx, dy);
  if (dist < 1e-3) return { gap: 0, ux: 1, uy: 0, dist: 0 };
  const ux = dx / dist;
  const uy = dy / dist;
  return {
    gap: dist - projectedExtent(a, ux, uy) - projectedExtent(b, ux, uy),
    ux,
    uy,
    dist,
  };
}

function gapLimit(
  a: PlacedWord,
  b: PlacedWord,
  maxGapEm: number,
  minGapPx: number,
  tolerancePx: number,
): number {
  return (
    Math.max(minGapPx, maxGapEm * Math.max(a.fontSize, b.fontSize)) + tolerancePx
  );
}

function insideSafe(word: PlacedWord, safe: Rect): PlacedWord | null {
  const bounds = obbBounds(obbFromWord(word));
  if (bounds.width > safe.width || bounds.height > safe.height) return null;
  let dx = 0;
  let dy = 0;
  if (bounds.x < safe.x) dx = safe.x - bounds.x;
  else if (bounds.x + bounds.width > safe.x + safe.width) {
    dx = safe.x + safe.width - (bounds.x + bounds.width);
  }
  if (bounds.y < safe.y) dy = safe.y - bounds.y;
  else if (bounds.y + bounds.height > safe.y + safe.height) {
    dy = safe.y + safe.height - (bounds.y + bounds.height);
  }
  if (dx === 0 && dy === 0) return word;
  return { ...word, x: word.x + dx, y: word.y + dy };
}

export interface CoherenceReport {
  /** Largest nearest-neighbour gap, in em of the larger font of the pair. */
  worstGapEm: number;
  /** Number of words that were islands before the pass. */
  islands: number;
  /** Total distance moved, in px. */
  movedPx: number;
  /** True when no lyric word is an island. */
  coherent: boolean;
}

function measureIslands(
  units: PlacedWord[],
  maxGapEm: number,
  minGapPx: number,
  tolerancePx: number,
): { worstGapEm: number; islands: number } {
  const lyric = units.filter(isLyricUnit);
  let worstGapEm = 0;
  let islands = 0;
  for (const unit of lyric) {
    let nearest = Infinity;
    let nearestUnit: PlacedWord | null = null;
    for (const other of lyric) {
      if (other === unit) continue;
      const { gap } = wordGap(unit, other);
      if (gap < nearest) {
        nearest = gap;
        nearestUnit = other;
      }
    }
    if (nearestUnit === null || !Number.isFinite(nearest)) continue;
    const em = nearest / Math.max(1, Math.max(unit.fontSize, nearestUnit.fontSize));
    worstGapEm = Math.max(worstGapEm, em);
    if (nearest > gapLimit(unit, nearestUnit, maxGapEm, minGapPx, tolerancePx)) {
      islands += 1;
    }
  }
  return { worstGapEm, islands };
}

export function coherePhraseDetailed(
  units: PlacedWord[],
  safe: Rect,
  options: CoherenceOptions = {},
): { units: PlacedWord[]; report: CoherenceReport } {
  const maxGapEm = options.maxGapEm ?? DEFAULT_MAX_GAP_EM;
  const minGapPx = options.minGapPx ?? DEFAULT_MIN_GAP_PX;
  const tolerancePx = options.tolerancePx ?? DEFAULT_TOLERANCE_PX;
  const rounds = Math.max(0, options.rounds ?? 3);

  if (units.length < 2) {
    return {
      units,
      report: { worstGapEm: 0, islands: 0, movedPx: 0, coherent: true },
    };
  }

  let working = units;
  let movedPx = 0;

  for (let round = 0; round < rounds; round += 1) {
    const lyric = working.filter(isLyricUnit);
    let changed = false;
    let next = working;

    for (const unit of lyric) {
      if (isFocalUnit(unit) && unit === lyric[0]) continue; // never move the anchor
      if (isFocalUnit(unit)) continue; // never move the focal word at all
      // Nearest neighbour among the other lyric words.
      let nearest: { other: PlacedWord; gap: number; ux: number; uy: number } | null = null;
      for (const other of lyric) {
        if (other === unit) continue;
        const { gap, ux, uy } = wordGap(unit, other);
        if (nearest === null || gap < nearest.gap) {
          nearest = { other, gap, ux, uy };
        }
      }
      if (nearest === null) continue;
      const limit = gapLimit(unit, nearest.other, maxGapEm, minGapPx, tolerancePx);
      if (nearest.gap <= limit) continue;
      const step = nearest.gap - limit;
      if (step <= 0.5) continue;
      // Walk toward the neighbour (the vector points neighbour - unit, so we
      // move along -u).
      const candidate: PlacedWord = {
        ...unit,
        x: unit.x + nearest.ux * step,
        y: unit.y + nearest.uy * step,
      };
      const contained = insideSafe(candidate, safe);
      if (!contained) continue;
      const box = obbFromWord(contained);
      let blocked = false;
      for (const other of lyric) {
        if (other === unit) continue;
        if (obbIntersects(box, obbFromWord(other), 0.5)) {
          blocked = true;
          break;
        }
      }
      if (blocked) continue;
      next = next.map((word) => (word === unit ? contained : word));
      movedPx += step;
      changed = true;
    }

    working = next;
    if (!changed) break;
  }

  const { worstGapEm, islands } = measureIslands(
    working,
    maxGapEm,
    minGapPx,
    tolerancePx,
  );

  return {
    units: working,
    report: {
      worstGapEm,
      islands,
      movedPx,
      coherent: islands === 0,
    },
  };
}

export function coherePhrase(
  units: PlacedWord[],
  safe: Rect,
  options: CoherenceOptions = {},
): PlacedWord[] {
  return coherePhraseDetailed(units, safe, options).units;
}

// Read-only measurement used by tests and diagnostics.
export function measureCoherence(
  units: PlacedWord[],
  options: CoherenceOptions = {},
): CoherenceReport {
  const { worstGapEm, islands } = measureIslands(
    units,
    options.maxGapEm ?? DEFAULT_MAX_GAP_EM,
    options.minGapPx ?? DEFAULT_MIN_GAP_PX,
    options.tolerancePx ?? DEFAULT_TOLERANCE_PX,
  );
  return { worstGapEm, islands, movedPx: 0, coherent: islands === 0 };
}
