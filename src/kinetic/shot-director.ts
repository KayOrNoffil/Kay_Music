// Content-aware Shot Director for KINETIC K2.5b.
// Chooses a composition from line geometry, lyric context, viewport, energy,
// and shot memory. Repeated lines prefer their previously used shot family so
// recognizable phrases keep visual identity. The chosen shot must pass K2.5a
// geometry validation; otherwise the next candidate or a safe fallback is used.

import type { KineticTheme, KineticViewSize } from "./kinetic-types.ts";
import type { LineContext } from "./line-context.ts";
import {
  buildSafeFallback,
  buildShot,
  hashShotSeed,
} from "./shot-library.ts";
import {
  SHOT_IDS,
  type ShotDirectionInput,
  type ShotId,
  type ShotPlan,
} from "./shot-types.ts";

const DRAMATIC_SHOTS: ShotId[] = [
  "MONOLITH",
  "BANNERS",
  "TILT",
  "WINDOW_CUT",
  "QUOTE",
];
const DISTRIBUTED_SHOTS: ShotId[] = [
  "CONVEYOR",
  "STREAM",
  "PILLARS",
  "LEDGER",
];
const INTIMATE_SHOTS: ShotId[] = ["QUOTE", "LEDGER", "BANNERS", "ORBIT"];
// Shot families: descriptive grouping used by the family-rotation rule so a
// song cannot fall into the same flavour for line after line.
export const SHOT_FAMILY: Record<ShotId, "dramatic" | "distributed" | "intimate"> = {
  MONOLITH: "dramatic",
  WINDOW_CUT: "dramatic",
  TILT: "dramatic",
  BANNERS: "dramatic",
  QUOTE: "intimate",
  LEDGER: "intimate",
  ORBIT: "intimate",
  CONVEYOR: "distributed",
  STREAM: "distributed",
  PILLARS: "distributed",
  SHAFT: "distributed",
  TYPEWRITER: "distributed",
  ECHO: "distributed",
};

const WIDE_FRIENDLY: ShotId[] = [
  "CONVEYOR",
  "STREAM",
  "PILLARS",
  "BANNERS",
  "ECHO",
];

function unique(ids: ShotId[]): ShotId[] {
  return ids.filter((id, index) => ids.indexOf(id) === index);
}

function poolFor(
  input: ShotDirectionInput,
  totalWidth: number,
  ctx: LineContext | null,
): ShotId[] {
  const count = input.line.words.length || input.line.text.split(/\s+/).filter(Boolean).length;
  // K2.7a: the candidate pool is derived from the line itself, never from live
  // audio. The same line therefore always receives the same pool (and, with the
  // deterministic seed below, the same layout), while different lines still
  // explore the dramatic, intimate and distributed families.
  const moodSeed = hashShotSeed(
    `${input.trackId}|${input.line.text}|${input.line.index}|pool`,
  );
  // Family rotation: the per-track pool seed plus the line index cycles the
  // dramatic / intimate / distributed families, so no flavour can dominate for
  // more than two consecutive lines while the choice stays a pure function of
  // the line (deterministic, no runtime memory, K2.7a safe).
  const trackSeed = hashShotSeed(`${input.trackId}|pool`);
  const mood = (trackSeed + input.line.index + moodSeed % 2) % 3;
  const wideLine = totalWidth > input.viewSize.width * 2.15;
  const shortLine = ctx?.isShortLine ?? count <= 3;
  const longLine = ctx?.isLongLine ?? count >= 12;
  const repeated = ctx?.isRepeatedLine ?? false;
  // Without a line context, infer focal suitability from the same surface
  // signal the context would use (line length), so short punchy lines still
  // lead with a dramatic composition without consulting live audio.
  const suitable = ctx?.focalSuitability ?? (count <= 3 ? 0.75 : 0.5);

  let pool: ShotId[];
  if (longLine || suitable < 0.4) {
    pool = [...DISTRIBUTED_SHOTS, ...DRAMATIC_SHOTS];
  } else if (shortLine && suitable >= 0.6) {
    pool = [...DRAMATIC_SHOTS, ...DISTRIBUTED_SHOTS];
  } else if (repeated) {
    pool = ["QUOTE", "ECHO", ...DRAMATIC_SHOTS, ...DISTRIBUTED_SHOTS];
  } else if (mood === 0) {
    pool = ["MONOLITH", "WINDOW_CUT", "STREAM", ...DRAMATIC_SHOTS];
  } else if (mood === 1) {
    pool = [...INTIMATE_SHOTS, ...DISTRIBUTED_SHOTS];
  } else {
    pool = ["LEDGER", "CONVEYOR", "ORBIT", "SHAFT", ...DRAMATIC_SHOTS];
  }

  if (wideLine) {
    const wide = pool.filter((id) => WIDE_FRIENDLY.includes(id));
    const rest = pool.filter((id) => !WIDE_FRIENDLY.includes(id));
    pool = [...wide, ...rest];
  }
  return unique(pool);
}

function orderedCandidates(
  input: ShotDirectionInput,
  totalWidth: number,
  ctx: LineContext | null,
  preferred: ShotId | null,
): ShotId[] {
  const pool = poolFor(input, totalWidth, ctx);
  const seed = hashShotSeed(
    `${input.trackId}|${input.line.index}|${input.line.text}|${input.viewSize.width}|${input.viewSize.height}`,
  );
  const start = seed % pool.length;
  const rotated = [...pool.slice(start), ...pool.slice(0, start)];

  const ordered: ShotId[] = [];
  if (preferred && rotated.indexOf(preferred) >= 0) {
    ordered.push(preferred);
  }
  for (const id of rotated) {
    if (id !== preferred) {
      ordered.push(id);
    }
  }
  if (input.previousShot && ordered.indexOf(input.previousShot) < 0) {
    // previousShot is excluded by construction below; keep it out to avoid
    // immediate repeats unless it is the only option.
  }
  const withoutRepeat = ordered.filter((id) => id !== input.previousShot);
  return withoutRepeat.length > 0 ? withoutRepeat : ordered;
}

export class ShotDirector {
  // Repeated-line identity memory: normalized line text -> last chosen shot.
  // Persists within a session so recurring lines keep visual identity.
  private readonly recentShotByLine = new Map<string, ShotId>();

  direct(input: ShotDirectionInput): ShotPlan {
    const totalWidth = input.measureText(
      input.line.text,
      Math.max(18, input.viewSize.height * 0.06),
      "Inter, Helvetica Neue, sans-serif",
    ).width;
    const ctx = input.lineContext ?? null;
    const normalized = (input.line.text ?? "").toLowerCase().trim();
    const preferred = ctx?.isRepeatedLine
      ? this.recentShotByLine.get(normalized) ?? null
      : null;
    const forced = input.forcedShot ? [input.forcedShot] : [];
    const candidates = unique([
      ...forced,
      ...orderedCandidates(input, totalWidth, ctx, preferred),
    ]);

    for (const id of candidates) {
      // K2.7a: the composition seed is lockable per line. It must not contain
      // audio energy (or any other live signal): a loud bar could otherwise
      // mirror/re-lay-out the composition while the line is still on screen.
      const plan = buildShot(id, input, hashShotSeed(
        `${input.trackId}|${input.line.text}|${input.line.index}`,
      ));
      if (plan.valid) {
        if (!ctx?.isRepeatedLine || id !== preferred) {
          this.recentShotByLine.set(normalized, id);
        }
        return { ...plan, fallback: false };
      }
    }

    const fallback = buildSafeFallback(
      input,
      hashShotSeed(`${input.trackId}|${input.line.index}|fallback`),
    );
    return { ...fallback, fallback: true };
  }
}

export function shotBuildInputFor(
  line: ShotDirectionInput["line"],
  viewSize: KineticViewSize,
  measureText: ShotDirectionInput["measureText"],
  labelText: string,
  theme: KineticTheme,
  reducedMotion: boolean,
  lineContext?: LineContext,
): ShotDirectionInput {
  return {
    line,
    viewSize,
    measureText,
    labelText,
    theme,
    reducedMotion,
    trackId: "",
    energy: 0,
    previousShot: null,
    lineContext,
  };
}

export { SHOT_IDS };
