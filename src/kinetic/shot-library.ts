// Original KAY shot compositions for KINETIC K2.4.
// Every shot is measured, collision-aware, and deterministic. Display type may
// bleed beyond the viewport, but support/labels stay inside the safe rect and
// the focal unit keeps a meaningful visible area.

import type { KineticTheme, PlacedWord, TypographyRole } from "./kinetic-types.ts";
import type {
  ShotBackdrop,
  ShotBuildInput,
  ShotId,
  ShotPlan,
  CameraPlan,
} from "./shot-types.ts";
import {
  clampCameraForComposition,
  obbBounds,
  obbFromWord,
  obbInsideRect,
  obbIntersects,
  obbVisibleFraction,
  safeRect,
  unionObbBounds,
  type Obb,
  type Rect,
} from "./geometry.ts";
import { resolveTypeStyle, rolePriority, roleZIndex, typeScaleFor } from "./typography.ts";
import {
  DISPLAY_MIN_SIZE,
  FOCAL_BLEED_MIN_VISIBLE,
  FOCAL_CONTAIN_MAX_WIDTH_RATIO,
  LABEL_MIN_SIZE,
  SUPPORT_MIN_SIZE,
  SUPPORT_SAFE_INSET,
  focalPolicyForShot,
  isSupportRole,
  minimumFontForRole,
  type DisplayPolicy,
} from "./display-policy.ts";
import {
  compositionIssueMessages,
  validateComposition,
} from "./composition-validation.ts";
import { coherePhrase } from "./phrase-coherence.ts";

const DISPLAY_MIN = DISPLAY_MIN_SIZE;
const SUPPORT_MIN = SUPPORT_MIN_SIZE;
const FOCAL_MIN_VISIBLE = FOCAL_BLEED_MIN_VISIBLE;
const WINDOW_CUT_MIN_VISIBLE = FOCAL_BLEED_MIN_VISIBLE;
const MAX_PLACEMENT_SCALES = [1, 0.94, 0.88, 0.82] as const;
// K2.8.3: collision resizing used to shrink words to 58% (13px floor), which is
// how support words ended up several times smaller than their neighbours in
// real tracks. Lyrics words keep at least 85% of their composed size; the
// placement offsets above do the moving. Decorative roles keep the old ladder.
const MAX_PLACEMENT_SCALES_DECOR = [1, 0.94, 0.88, 0.82, 0.76, 0.7, 0.64, 0.58] as const;

interface WordToken {
  text: string;
  indexInLine: number;
}

interface UnitOptions {
  role: TypographyRole;
  x: number;
  y: number;
  fontSize: number;
  align?: "left" | "center" | "right";
  rotate?: number;
  scale?: number;
  opacity?: number;
  theme: KineticTheme;
  measureText: ShotBuildInput["measureText"];
  intentionalOverlap?: boolean;
  overlapGroup?: string;
}

function hashString(value: string): number {
  let hash = 2166136261;
  for (let index = 0; index < value.length; index += 1) {
    hash = Math.imul(hash ^ value.charCodeAt(index), 16777619);
  }
  return hash >>> 0;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function lineTokens(input: ShotBuildInput): WordToken[] {
  if (input.line.words.length > 0) {
    return input.line.words
      .filter((word) => word.text.trim().length > 0)
      .map((word) => ({ text: word.text, indexInLine: word.indexInLine }));
  }
  return input.line.text
    .split(/\s+/)
    .filter(Boolean)
    .map((text, index) => ({ text, indexInLine: index }));
}

function displayedText(text: string, role: TypographyRole): string {
  return role === "support" ? text : text.toUpperCase();
}

function measureUnit(
  text: string,
  fontSize: number,
  role: TypographyRole,
  theme: KineticTheme,
  measureText: ShotBuildInput["measureText"],
): { width: number; height: number } {
  const style = resolveTypeStyle(role, theme);
  const measured = measureText(text, fontSize, style.family);
  const tracking =
    style.letterSpacingEm * fontSize * Math.max(0, text.length - 1);
  return {
    width: Math.max(1, measured.width + tracking),
    height: Math.max(1, Math.max(measured.height, fontSize * 1.08)),
  };
}

function makeUnit(text: string, indexInLine: number, options: UnitOptions): PlacedWord {
  const role = options.role;
  const style = resolveTypeStyle(role, options.theme);
  const rendered = displayedText(text, role);
  const measured = measureUnit(
    rendered,
    options.fontSize,
    role,
    options.theme,
    options.measureText,
  );
  return {
    word: {
      text: rendered,
      indexInLine,
      source: "synthetic",
    },
    x: options.x,
    y: options.y,
    fontSize: options.fontSize,
    rotate: options.rotate ?? 0,
    scale: options.scale ?? 1,
    opacity: options.opacity ?? style.opacity,
    zIndex: roleZIndex(role),
    role,
    align: options.align ?? "center",
    textWidth: measured.width,
    textHeight: measured.height,
    fontFamily: style.family,
    fontWeight: style.weight,
    letterSpacingEm: style.letterSpacingEm,
    fill: style.fill,
    stroke: style.stroke,
    strokeWidthEm: style.strokeWidthEm,
    intentionalOverlap: options.intentionalOverlap,
    overlapGroup: options.overlapGroup,
    revealRank:
      role === "display" || role === "accent"
        ? 0
        : role === "label"
          ? 8
          : role === "echo"
            ? 7
            : role === "whisper"
              ? 6
              : 1 + Math.min(5, Math.max(0, indexInLine)),
  };
}

function resizeUnit(
  unit: PlacedWord,
  fontSize: number,
  input: ShotBuildInput,
): PlacedWord {
  const measured = measureUnit(unit.word.text, fontSize, unit.role ?? "support", input.theme, input.measureText);
  return {
    ...unit,
    fontSize,
    textWidth: measured.width,
    textHeight: measured.height,
  };
}

function chooseFocalIndex(tokens: WordToken[], seed: number): number {
  if (tokens.length <= 1) {
    return 0;
  }
  let best = 0;
  let bestLength = -1;
  for (let index = 0; index < tokens.length; index += 1) {
    const length = tokens[index].text.length;
    if (length > bestLength) {
      bestLength = length;
      best = index;
    }
  }
  // A stable alternate focal word for short lines keeps repeated one- or
  // two-word hooks from always selecting the same word.
  if (tokens.length <= 3 && seed % 3 === 0) {
    return Math.min(tokens.length - 1, (best + 1) % tokens.length);
  }
  return best;
}

function fitDisplaySize(
  text: string,
  desired: number,
  role: TypographyRole,
  input: ShotBuildInput,
  maxWidth: number,
  maxHeight: number,
): number {
  let size = Math.max(DISPLAY_MIN, desired);
  for (let attempt = 0; attempt < 32; attempt += 1) {
    const measured = measureUnit(text, size, role, input.theme, input.measureText);
    if (measured.width <= maxWidth && measured.height <= maxHeight) {
      return size;
    }
    size *= 0.9;
    if (size < DISPLAY_MIN) {
      break;
    }
  }
  return Math.max(DISPLAY_MIN, size);
}

function innerSafe(safe: Rect, inset = SUPPORT_SAFE_INSET): Rect {
  return {
    x: safe.x + inset,
    y: safe.y + inset,
    width: Math.max(1, safe.width - inset * 2),
    height: Math.max(1, safe.height - inset * 2),
  };
}

function containUnitInRect(unit: PlacedWord, rect: Rect): PlacedWord {
  const box = obbFromWord(unit);
  const bounds = obbBounds(box);
  let dx = 0;
  let dy = 0;
  if (bounds.width > rect.width) {
    dx = rect.x + rect.width / 2 - box.cx;
  } else if (bounds.x < rect.x) {
    dx = rect.x - bounds.x;
  } else if (bounds.x + bounds.width > rect.x + rect.width) {
    dx = rect.x + rect.width - (bounds.x + bounds.width);
  }
  if (bounds.height > rect.height) {
    dy = rect.y + rect.height / 2 - box.cy;
  } else if (bounds.y < rect.y) {
    dy = rect.y - bounds.y;
  } else if (bounds.y + bounds.height > rect.y + rect.height) {
    dy = rect.y + rect.height - (bounds.y + bounds.height);
  }
  if (dx === 0 && dy === 0) {
    return unit;
  }
  return { ...unit, x: unit.x + dx, y: unit.y + dy };
}

function makeDisplay(
  token: WordToken,
  desiredX: number,
  desiredY: number,
  desiredSize: number,
  role: TypographyRole,
  input: ShotBuildInput,
  policy: DisplayPolicy = "CONTAIN",
): PlacedWord {
  const view = input.viewSize;
  const safe = innerSafe(safeRect(view.width, view.height));
  const maxWidth =
    policy === "BLEED"
      ? view.width * 1.7
      : view.width * FOCAL_CONTAIN_MAX_WIDTH_RATIO;
  const maxHeight = policy === "BLEED" ? view.height * 0.9 : safe.height;
  const size = fitDisplaySize(
    displayedText(token.text, role),
    desiredSize,
    role,
    input,
    maxWidth,
    maxHeight,
  );
  let unit = makeUnit(token.text, token.indexInLine, {
    role,
    x: desiredX,
    y: desiredY,
    fontSize: size,
    align: "center",
    theme: input.theme,
    measureText: input.measureText,
  });
  if (policy === "CONTAIN") {
    return containUnitInRect(unit, safe);
  }
  if ((unit.textWidth ?? 0) > view.width * 0.96) {
    unit = { ...unit, x: view.width / 2 };
  }
  const candidates = [unit.x, view.width / 2, view.width * 0.35, view.width * 0.65];
  let best = unit;
  let bestVisible = -1;
  for (const x of candidates) {
    const candidate = { ...unit, x };
    const visible = obbVisibleFraction(
      obbFromWord(candidate),
      view.width,
      view.height,
    );
    if (visible > bestVisible) {
      bestVisible = visible;
      best = candidate;
    }
    if (visible >= FOCAL_MIN_VISIBLE) {
      break;
    }
  }
  return best;
}

function makeSupportRows(
  tokens: WordToken[],
  fontSize: number,
  maxWidth: number,
  input: ShotBuildInput,
  role: TypographyRole = "support",
): { rows: WordToken[][]; fontSize: number } {
  let size = Math.max(SUPPORT_MIN, fontSize);
  // K2.8.3: a support block used to shrink ×0.9 per attempt until it fit its
  // column, which turned long phrases into microtype. Wrapping into one more
  // row is the readable answer; the block only shrinks to 82% at most.
  const wrapFloor = Math.max(SUPPORT_MIN, fontSize * 0.82);
  let rows: WordToken[][] = [];
  for (let attempt = 0; attempt < 24; attempt += 1) {
    rows = [];
    let row: WordToken[] = [];
    let rowWidth = 0;
    const gap = size * 0.26;
    for (const token of tokens) {
      const width = measureUnit(displayedText(token.text, role), size, role, input.theme, input.measureText).width;
      const nextWidth = row.length === 0 ? width : rowWidth + gap + width;
      if (row.length > 0 && nextWidth > maxWidth) {
        rows.push(row);
        row = [token];
        rowWidth = width;
      } else {
        row.push(token);
        rowWidth = nextWidth;
      }
    }
    if (row.length > 0) {
      rows.push(row);
    }
    const widest = rows.reduce((max, current) => {
      const currentWidth =
        current.reduce(
          (sum, token) =>
            sum + measureUnit(displayedText(token.text, role), size, role, input.theme, input.measureText).width,
          0,
        ) +
        gap * Math.max(0, current.length - 1);
      return Math.max(max, currentWidth);
    }, 0);
    if (widest <= maxWidth || size <= wrapFloor) {
      return { rows, fontSize: size };
    }
    size = Math.max(wrapFloor, size * 0.9);
  }
  return { rows, fontSize: Math.max(wrapFloor, size) };
}

function buildSupportBlock(
  tokens: WordToken[],
  fontHint: number,
  blockWidth: number,
  x: number,
  yTop: number,
  align: "left" | "center" | "right",
  input: ShotBuildInput,
  role: TypographyRole = "support",
): PlacedWord[] {
  if (tokens.length === 0) {
    return [];
  }
  const rows = makeSupportRows(tokens, fontHint, blockWidth, input, role);
  const lineHeight = rows.fontSize * 1.2;
  const units: PlacedWord[] = [];
  rows.rows.forEach((row, rowIndex) => {
    const widths = row.map(
      (token) => measureUnit(displayedText(token.text, role), rows.fontSize, role, input.theme, input.measureText).width,
    );
    const gap = rows.fontSize * 0.26;
    const rowWidth = widths.reduce((sum, width) => sum + width, 0) + gap * Math.max(0, widths.length - 1);
    let cursor = x;
    if (align === "center") {
      cursor = x - rowWidth / 2;
    } else if (align === "right") {
      cursor = x - rowWidth;
    }
    row.forEach((token, tokenIndex) => {
      const width = widths[tokenIndex];
      units.push(
        makeUnit(token.text, token.indexInLine, {
          role,
          x: cursor + width / 2,
          y: yTop + rowIndex * lineHeight,
          fontSize: rows.fontSize,
          align: "center",
          theme: input.theme,
          measureText: input.measureText,
        }),
      );
      cursor += width + gap;
    });
  });
  return units;
}

function makeLabel(input: ShotBuildInput, safe: Rect): PlacedWord {
  const text = (input.labelText || "KAY / KINETIC").slice(0, 28).toUpperCase();
  const scale = typeScaleFor(input.viewSize.width, input.viewSize.height);
  let fontSize = scale.label;
  const labelUnit = (value: string, size: number): PlacedWord => {
    const width = measureUnit(
      displayedText(value, "label"),
      size,
      "label",
      input.theme,
      input.measureText,
    ).width;
    return makeUnit(value, -1, {
      role: "label",
      x: safe.x + width / 2 + SUPPORT_SAFE_INSET / 2,
      y: safe.y + size / 2 + SUPPORT_SAFE_INSET / 2,
      fontSize: size,
      align: "left",
      theme: input.theme,
      measureText: input.measureText,
    });
  };
  let unit = labelUnit(text, fontSize);
  for (let attempt = 0; attempt < 8 && !obbInsideRect(obbFromWord(unit), safe, 0.5); attempt += 1) {
    fontSize = Math.max(LABEL_MIN_SIZE, fontSize * 0.9);
    unit = labelUnit(text, fontSize);
  }
  let trimmed = text;
  while (
    trimmed.length > 1 &&
    !obbInsideRect(obbFromWord(unit), safe, 0.5)
  ) {
    trimmed = trimmed.slice(0, -1);
    unit = labelUnit(trimmed, fontSize);
  }
  return unit;
}

function sharesOverlapGroup(a: PlacedWord, b: PlacedWord): boolean {
  return (
    typeof a.overlapGroup === "string" &&
    a.overlapGroup.length > 0 &&
    a.overlapGroup === b.overlapGroup
  );
}

function collidesWithAccepted(unit: PlacedWord, accepted: PlacedWord[]): boolean {
  const box = obbFromWord(unit);
  for (const candidate of accepted) {
    if (sharesOverlapGroup(unit, candidate)) {
      continue;
    }
    if (obbIntersects(box, obbFromWord(candidate))) {
      return true;
    }
  }
  return false;
}

function placementOffsets(view: ShotBuildInput["viewSize"]): { dx: number; dy: number }[] {
  const xSteps = [0, 0.04, -0.04, 0.08, -0.08, 0.12, -0.12, 0.16, -0.16, 0.2, -0.2];
  const ySteps = [0, 0.05, -0.05, 0.1, -0.1, 0.15, -0.15, 0.2, -0.2];
  const offsets: { dx: number; dy: number }[] = [];
  for (const stepY of ySteps) {
    for (const stepX of xSteps) {
      offsets.push({ dx: stepX * view.width, dy: stepY * view.height });
    }
  }
  return offsets.sort((a, b) => {
    const da = Math.abs(a.dx) + Math.abs(a.dy);
    const db = Math.abs(b.dx) + Math.abs(b.dy);
    if (da !== db) return da - db;
    if (a.dy !== b.dy) return a.dy - b.dy;
    return a.dx - b.dx;
  });
}

export interface CollisionResolution {
  units: PlacedWord[];
  valid: boolean;
  issues: string[];
  dropped: string[];
}

// Deterministic bounded collision resolver.
// The focal unit is preserved. Lower-priority units are nudged, then shrunk
// within readability limits. Optional decorative labels are dropped when space
// runs out. Essential units that cannot be placed make the plan invalid; an
// unresolved candidate is never accepted or appended to the composition.
export function resolveCollisions(
  focal: PlacedWord,
  others: PlacedWord[],
  input: ShotBuildInput,
  safe: Rect,
): CollisionResolution {
  const accepted: PlacedWord[] = [focal];
  const issues: string[] = [];
  const dropped: string[] = [];
  const placementRect = innerSafe(safe);
  const offsets = placementOffsets(input.viewSize);
  const ordered = others
    .map((unit, index) => ({ unit, index }))
    .sort((a, b) => {
      const priority =
        rolePriority(b.unit.role ?? "support") -
        rolePriority(a.unit.role ?? "support");
      return priority !== 0 ? priority : a.index - b.index;
    })
    .map((entry) => entry.unit);

  for (const original of ordered) {
    let placed: PlacedWord | null = null;
    let attempts = 0;
    const lyricRole = original.role === "support" || original.role === "whisper";
    const scales = lyricRole ? MAX_PLACEMENT_SCALES : MAX_PLACEMENT_SCALES_DECOR;
    // A lyric word never shrinks below 85% of its composed size; it moves
    // instead. Decorative echo/label units may still step down.
    const roleFloor = lyricRole
      ? Math.max(minimumFontForRole(original.role), original.fontSize * 0.85)
      : minimumFontForRole(original.role);
    outer: for (const scale of scales) {
      const floor = roleFloor;
      const target = Math.max(floor, original.fontSize * scale);
      const resized =
        target === original.fontSize
          ? original
          : resizeUnit(original, target, input);
      for (const offset of offsets) {
        if (attempts >= 240) break outer;
        attempts += 1;
        const candidate = containUnitInRect(
          { ...resized, x: resized.x + offset.dx, y: resized.y + offset.dy },
          placementRect,
        );
        if (!obbInsideRect(obbFromWord(candidate), placementRect, 0.5)) {
          continue;
        }
        if (collidesWithAccepted(candidate, accepted)) {
          continue;
        }
        placed = candidate;
        break;
      }
      if (placed) break;
    }

    if (placed) {
      accepted.push(placed);
      continue;
    }
    if (original.role === "label" || original.role === "echo") {
      dropped.push(original.word.text);
      continue;
    }
    issues.push(`unresolved collision for ${original.word.text}`);
  }

  return { units: accepted, valid: issues.length === 0, issues, dropped };
}

// Backwards-compatible string view over the authoritative validator.
export function validateShotPlan(plan: ShotPlan): string[] {
  return compositionIssueMessages(validateComposition(plan));
}

function backdropFor(
  id: ShotId,
  view: ShotBuildInput["viewSize"],
  theme: KineticTheme,
  side: number,
  lightX: number,
  lightY: number,
): ShotBackdrop {
  const normalizedX = clamp(lightX / Math.max(1, view.width), 0.12, 0.88);
  const normalizedY = clamp(lightY / Math.max(1, view.height), 0.14, 0.86);
  return {
    variant: id,
    lightX: normalizedX,
    lightY: normalizedY,
    lightRadius: id === "MONOLITH" || id === "WINDOW_CUT" ? 0.72 : 0.52,
    depth: 0.65 + Math.abs(side) * 0.12,
    tint: theme.accent,
  };
}

function cameraFor(
  id: ShotId,
  view: ShotBuildInput["viewSize"],
  side: number,
): CameraPlan {
  const width = view.width;
  const height = view.height;
  const base = {
    x: 0,
    y: 0,
    zoom: 1,
    rotate: 0,
  };
  switch (id) {
    case "MONOLITH":
      return {
        behavior: "dolly",
        target: {
          x: side * width * 0.022,
          y: -height * 0.012,
          zoom: 1.06,
          rotate: side * 0.7,
        },
        driftX: width * 0.007,
        driftY: height * 0.006,
      };
    case "WINDOW_CUT":
      return {
        behavior: "dolly",
        target: {
          x: -side * width * 0.028,
          y: 0,
          zoom: 1.07,
          rotate: side * -0.5,
        },
        driftX: width * 0.006,
        driftY: height * 0.005,
      };
    case "LEDGER":
      return {
        behavior: "pan",
        target: {
          x: side * width * 0.018,
          y: height * 0.008,
          zoom: 1.03,
          rotate: side * 0.5,
        },
        driftX: width * 0.008,
        driftY: height * 0.004,
      };
    case "CONVEYOR":
      return {
        behavior: "stream",
        target: {
          x: side * width * 0.05,
          y: height * 0.004,
          zoom: 1.035,
          rotate: side * 0.9,
        },
        driftX: width * 0.014,
        driftY: height * 0.006,
      };
    case "SHAFT":
      return {
        behavior: "crane",
        target: {
          x: side * width * 0.02,
          y: -height * 0.05,
          zoom: 1.03,
          rotate: 0,
        },
        driftX: width * 0.006,
        driftY: height * 0.01,
      };
    case "ORBIT":
      return {
        behavior: "stream",
        target: {
          x: -side * width * 0.018,
          y: height * 0.016,
          zoom: 1.04,
          rotate: side * -0.8,
        },
        driftX: width * 0.01,
        driftY: height * 0.008,
      };
    case "QUOTE":
      return {
        behavior: "hold",
        target: base,
        driftX: width * 0.003,
        driftY: height * 0.002,
      };
    case "STREAM":
      return {
        behavior: "stream",
        target: {
          x: side * width * 0.06,
          y: -height * 0.02,
          zoom: 1.025,
          rotate: side * 1.2,
        },
        driftX: width * 0.016,
        driftY: height * 0.008,
      };
    case "TYPEWRITER":
      return {
        behavior: "pan",
        target: {
          x: -width * 0.03,
          y: 0,
          zoom: 1.015,
          rotate: 0,
        },
        driftX: width * 0.005,
        driftY: 0,
      };
    case "ECHO":
      return {
        behavior: "dolly",
        target: { x: 0, y: 0, zoom: 1.1, rotate: 0 },
        driftX: 0,
        driftY: 0,
      };
    case "PILLARS":
      return {
        behavior: "crane",
        target: {
          x: 0,
          y: -height * 0.04,
          zoom: 1.03,
          rotate: 0,
        },
        driftX: 0,
        driftY: height * 0.009,
      };
    case "BANNERS":
      return {
        behavior: "open",
        target: { x: 0, y: 0, zoom: 0.92, rotate: 0 },
        driftX: width * 0.004,
        driftY: height * 0.003,
      };
    case "TILT":
      return {
        behavior: "follow",
        target: {
          x: side * width * 0.03,
          y: height * 0.02,
          zoom: 1.02,
          rotate: side * 3,
        },
        driftX: width * 0.007,
        driftY: height * 0.005,
      };
    default:
      return {
        behavior: "hold",
        target: base,
        driftX: 0,
        driftY: 0,
      };
  }
}

function finalizePlan(
  id: ShotId,
  input: ShotBuildInput,
  focal: PlacedWord,
  support: PlacedWord[],
  safe: Rect,
  side: number,
  focalRole: TypographyRole,
): ShotPlan {
  const policy = focalPolicyForShot(id);
  const containedFocal =
    policy === "CONTAIN" ? containUnitInRect(focal, innerSafe(safe)) : focal;
  // K2.8.4: hierarchy ceiling. The focal word stays dominant: a supporting
  // word never grows past ~29% of the focal size (focal/support >= 2.9),
  // bounded by the readability floor — where the two rules conflict (QUOTE's
  // focal is 95px by design), readability wins and the deviation is reported.
  // This is a ceiling, not a driver; sizes come from typeScaleFor. Shrinks
  // below ~12% of the word's own size are skipped: they cannot fix a hierarchy
  // problem but can break tight layouts (positions were chosen for that size).
  const hierarchyCeiling = Math.max(
    containedFocal.fontSize * 0.345,
    Math.min(input.viewSize.width, input.viewSize.height) * 0.052,
  );
  for (const unit of support) {
    if (unit.role !== "support" && unit.role !== "whisper") continue;
    if (unit.fontSize > hierarchyCeiling * 1.02) {
      const shrunk = resizeUnit(unit, Math.max(minimumFontForRole(unit.role), hierarchyCeiling), input);
      unit.fontSize = shrunk.fontSize;
      unit.textWidth = shrunk.textWidth;
      unit.textHeight = shrunk.textHeight;
    }
  }
  const resolved = resolveCollisions(containedFocal, support, input, safe);
  // K2.8 phrase coherence: keep the words of one line connected in reading
  // order. Directions, rotations, sizes and roles are preserved; only the
  // longest links are shortened, so the shot keeps its authored shape.
  const coherent = coherePhrase(resolved.units, innerSafe(safe, 2), {
    maxGapEm: 1.15,
    minGapPx: Math.max(14, Math.min(input.viewSize.width, input.viewSize.height) * 0.05),
    tolerancePx: 8,
  });
  // Final containment guard: an essential word must never be clipped, whatever
  // the shot or the line length. Already-contained words are untouched.
  const all = coherent.map((unit) => {
    if (unit.role === "echo") return unit;
    if (obbInsideRect(obbFromWord(unit), safe, 1.5)) return unit;
    const contained = containUnitInRect(unit, safe);
    // A unit wider/taller than the safe rect cannot be contained by moving it;
    // shrink it until it fits so an essential word is never clipped.
    let fitted = contained;
    for (let attempt = 0; attempt < 8; attempt += 1) {
      if (obbInsideRect(obbFromWord(fitted), safe, 1.5)) break;
      fitted = {
        ...fitted,
        fontSize: Math.max(minimumFontForRole(fitted.role), fitted.fontSize * 0.9),
        textWidth: (fitted.textWidth ?? 0) * 0.9,
        textHeight: (fitted.textHeight ?? 0) * 0.9,
      };
    }
    return containUnitInRect(fitted, safe);
  });
  const focalUnit = all[0] ?? containedFocal;
  const focalBounds = obbFromWord(focalUnit);
  const focalVisible = obbVisibleFraction(
    focalBounds,
    input.viewSize.width,
    input.viewSize.height,
  );
  const viewportRect: Rect = {
    x: 0,
    y: 0,
    width: input.viewSize.width,
    height: input.viewSize.height,
  };
  const supportBoxes = all
    .slice(1)
    .filter((unit) => isSupportRole(unit.role))
    .map((unit) => obbFromWord(unit));
  const rawCamera = cameraFor(id, input.viewSize, side);
  // K2.8: the safe rect already reserves camera headroom (~6.5% of the smaller
  // axis). Validate the authored camera against the viewport with a bounded pan
  // instead of demanding the focal stay 94% inside the safe rect, which used to
  // collapse every dolly/pan into an identity pose.
  const headroom = Math.max(
    14,
    Math.min(input.viewSize.width, input.viewSize.height) * 0.065,
  );
  let camera: CameraPlan = {
    ...rawCamera,
    target: clampCameraForComposition(
      rawCamera.target,
      focalBounds,
      supportBoxes,
      input.viewSize.width,
      input.viewSize.height,
      {
        focalMinVisible:
          policy === "CONTAIN"
            ? 0.995
            : FOCAL_BLEED_MIN_VISIBLE + 0.02,
        focalRect: viewportRect,
        supportRect: viewportRect,
        panLimitX: headroom * 0.8,
        panLimitY: headroom * 0.7,
      },
    ),
  };

  const roleMismatch = (focalUnit.role ?? focalRole) !== focalRole;
  const buildPlan = (currentCamera: CameraPlan): ShotPlan => ({
    id,
    viewport: { width: input.viewSize.width, height: input.viewSize.height },
    units: all,
    focal: focalUnit,
    focalBounds,
    focalVisible,
    camera: currentCamera,
    backdrop: backdropFor(
      id,
      input.viewSize,
      input.theme,
      side,
      focalUnit.x,
      focalUnit.y,
    ),
    safeRect: safe,
    focalPolicy: policy,
    valid: false,
    fallback: false,
    issues: [],
  });

  let plan = buildPlan(camera);
  let validation = validateComposition(plan);
  for (let attempt = 0; attempt < 8 && validation.length > 0; attempt += 1) {
    const cameraOnly = validation.every(
      (item) =>
        item.code === "camera_focal" ||
        item.code === "camera_support" ||
        item.code === "invalid_camera",
    );
    if (!cameraOnly) break;
    camera = {
      ...camera,
      target: {
        x: camera.target.x * 0.6,
        y: camera.target.y * 0.6,
        zoom: 1 + (camera.target.zoom - 1) * 0.6,
        rotate: camera.target.rotate * 0.6,
      },
    };
    plan = buildPlan(camera);
    validation = validateComposition(plan);
  }

  const issues = [
    ...resolved.issues,
    ...(roleMismatch ? ["focal role mismatch"] : []),
    ...compositionIssueMessages(validation),
  ];
  return {
    ...plan,
    valid: resolved.valid && !roleMismatch && validation.length === 0,
    issues,
  };
}

function buildMonolith(
  tokens: WordToken[],
  focalIndex: number,
  input: ShotBuildInput,
  seed: number,
): ShotPlan {
  const focalToken = tokens[focalIndex];
  const side = seed % 2 === 0 ? -1 : 1;
  const safe = safeRect(input.viewSize.width, input.viewSize.height);
  const scale = typeScaleFor(input.viewSize.width, input.viewSize.height, tokens.length);
  const focal = makeDisplay(
    focalToken,
    input.viewSize.width * (0.5 + side * 0.08),
    input.viewSize.height * 0.48,
    scale.display,
    "display",
    input,
    "CONTAIN",
  );
  const others = tokens.filter((_, index) => index !== focalIndex);
  const support = buildSupportBlock(
    others,
    scale.support,
    safe.width * 0.78,
    safe.x + safe.width * 0.5,
    safe.y + safe.height * 0.8,
    "center",
    input,
  );
  support.push(makeLabel(input, safe));
  return finalizePlan("MONOLITH", input, focal, support, safe, side, "display");
}

function buildWindowCut(
  tokens: WordToken[],
  focalIndex: number,
  input: ShotBuildInput,
  seed: number,
): ShotPlan {
  const focalToken = tokens[focalIndex];
  const side = seed % 2 === 0 ? 1 : -1;
  const safe = safeRect(input.viewSize.width, input.viewSize.height);
  const scale = typeScaleFor(input.viewSize.width, input.viewSize.height, tokens.length);
  const focal = makeDisplay(
    focalToken,
    input.viewSize.width * (0.5 + side * 0.22),
    input.viewSize.height * 0.5,
    Math.min(scale.display * 0.55, input.viewSize.height * 0.34),
    "accent",
    input,
    "CONTAIN",
  );
  const others = tokens.filter((_, index) => index !== focalIndex);
  const support: PlacedWord[] = [];
  // Support stacks vertically on the opposite side of the focal pane.
  const columnX =
    side > 0 ? safe.x + safe.width * 0.22 : safe.x + safe.width * 0.78;
  // K2.8.4 research: the column step adapts to the phrase length so the stack
  // always fits its band (leading tightens from 1.3x down to ~1.05x instead of
  // overflowing into the focal).
  const stackStart = safe.y + safe.height * 0.12;
  const stackEnd = safe.y + safe.height * 0.94;
  const rows = others.length;
  const step =
    rows > 1
      ? Math.max(
          Math.min(
            Math.max(scale.support * 1.3, input.viewSize.height * 0.085),
            (stackEnd - stackStart) / (rows - 1),
          ),
          // leading never drops below 1.2x the font: rows must stay readable
          scale.support * 1.2,
        )
      : 0;
  let sy = stackStart;
  others.forEach((token) => {
    support.push(
      makeUnit(token.text, token.indexInLine, {
        role: "support",
        x: columnX,
        y: sy,
        fontSize: scale.support,
        align: "center",
        theme: input.theme,
        measureText: input.measureText,
      }),
    );
    sy += step;
  });
  support.push(makeLabel(input, safe));
  return finalizePlan("WINDOW_CUT", input, focal, support, safe, side, "accent");
}

function buildLedger(
  tokens: WordToken[],
  focalIndex: number,
  input: ShotBuildInput,
  seed: number,
): ShotPlan {
  const safe = safeRect(input.viewSize.width, input.viewSize.height);
  const scale = typeScaleFor(input.viewSize.width, input.viewSize.height, tokens.length);
  const side = seed % 2 === 0 ? -1 : 1;
  const focalToken = tokens[focalIndex];
  const focalSize = Math.min(scale.display * 0.48, input.viewSize.height * 0.31);
  const focal = makeDisplay(
    focalToken,
    side < 0 ? safe.x : safe.x + safe.width,
    safe.y + input.viewSize.height * 0.22,
    focalSize,
    "display",
    input,
    "CONTAIN",
  );
  focal.align = side < 0 ? "left" : "right";
  const others = tokens.filter((_, index) => index !== focalIndex);
  const rowHeight = Math.max(scale.support * 1.32, input.viewSize.height * 0.08);
  const support: PlacedWord[] = [];
  const availableRows = 5;
  others.slice(0, availableRows).forEach((token, index) => {
    const align = (index + (side > 0 ? 1 : 0)) % 2 === 0 ? "left" : "right";
    const unit = makeUnit(token.text, token.indexInLine, {
      role: "support",
      x: align === "left" ? safe.x : safe.x + safe.width,
      y: safe.y + input.viewSize.height * 0.45 + index * rowHeight,
      fontSize: scale.support,
      align,
      theme: input.theme,
      measureText: input.measureText,
    });
    support.push(unit);
  });
  support.push(makeLabel(input, safe));
  return finalizePlan("LEDGER", input, focal, support, safe, side, "display");
}

function buildConveyor(
  tokens: WordToken[],
  focalIndex: number,
  input: ShotBuildInput,
  seed: number,
): ShotPlan {
  const safe = safeRect(input.viewSize.width, input.viewSize.height);
  const scale = typeScaleFor(input.viewSize.width, input.viewSize.height, tokens.length);
  const side = seed % 2 === 0 ? -1 : 1;
  const focal = makeDisplay(
    tokens[focalIndex],
    input.viewSize.width * (0.5 + side * 0.12),
    input.viewSize.height * 0.34,
    Math.min(scale.display * 0.48, input.viewSize.height * 0.3),
    "display",
    input,
    "CONTAIN",
  );
  const others = tokens.filter((_, index) => index !== focalIndex);
  const support: PlacedWord[] = [];
  let row = 0;
  let y = safe.y + safe.height * 0.56;
  const maxRows = 3;
  while (row < maxRows) {
    const start = Math.floor((row * others.length) / maxRows);
    const end = Math.floor(((row + 1) * others.length) / maxRows);
    const rowTokens = others.slice(start, end);
    if (rowTokens.length > 0) {
      const units = buildSupportBlock(
        rowTokens,
        scale.support,
        safe.width * 0.72,
        safe.x + safe.width * (side < 0 ? 0.4 : 0.6),
        y,
        side < 0 ? "left" : "right",
        input,
      );
      support.push(...units);
      y += Math.max(scale.support * 1.28, input.viewSize.height * 0.09);
    }
    row += 1;
  }
  support.push(makeLabel(input, safe));
  return finalizePlan("CONVEYOR", input, focal, support, safe, side, "display");
}

function buildShaft(
  tokens: WordToken[],
  focalIndex: number,
  input: ShotBuildInput,
  seed: number,
): ShotPlan {
  const safe = safeRect(input.viewSize.width, input.viewSize.height);
  const scale = typeScaleFor(input.viewSize.width, input.viewSize.height, tokens.length);
  const side = seed % 2 === 0 ? -1 : 1;
  const focal = makeDisplay(
    tokens[focalIndex],
    side < 0 ? safe.x + safe.width * 0.26 : safe.x + safe.width * 0.74,
    input.viewSize.height * 0.48,
    Math.min(scale.display * 0.44, input.viewSize.height * 0.28),
    "display",
    input,
    "CONTAIN",
  );
  const others = tokens.filter((_, index) => index !== focalIndex);
  const support: PlacedWord[] = [];
  const columnX = side < 0 ? safe.x + safe.width * 0.26 : safe.x + safe.width * 0.74;
  const above = others.filter((_, index) => index % 2 === 0);
  const below = others.filter((_, index) => index % 2 === 1);
  const stack = (items: WordToken[], startY: number, direction: number) => {
    items.forEach((token, index) => {
      support.push(
        makeUnit(token.text, token.indexInLine, {
          role: "support",
          x: columnX,
          y: startY + direction * index * scale.support * 1.34,
          fontSize: scale.support,
          align: "center",
          theme: input.theme,
          measureText: input.measureText,
        }),
      );
    });
  };
  stack(above, safe.y + safe.height * 0.2, 1);
  // K2.8.3: the lower stack grows upward from near the bottom edge instead of
  // downward past it, so long phrases use the column instead of overflowing.
  stack(below, safe.y + safe.height * 0.86, -1);
  support.push(makeLabel(input, safe));
  return finalizePlan("SHAFT", input, focal, support, safe, side, "display");
}

function buildOrbit(
  tokens: WordToken[],
  focalIndex: number,
  input: ShotBuildInput,
  seed: number,
): ShotPlan {
  const safe = safeRect(input.viewSize.width, input.viewSize.height);
  const scale = typeScaleFor(input.viewSize.width, input.viewSize.height, tokens.length);
  const side = seed % 2 === 0 ? -1 : 1;
  const focal = makeDisplay(
    tokens[focalIndex],
    input.viewSize.width * 0.5,
    input.viewSize.height * 0.48,
    Math.min(scale.display * 0.42, input.viewSize.height * 0.28),
    "display",
    input,
    "CONTAIN",
  );
  const others = tokens.filter((_, index) => index !== focalIndex);
  const support: PlacedWord[] = [];
  const radiusX = Math.min(safe.width * 0.36, input.viewSize.width * 0.3);
  const radiusY = Math.min(safe.height * 0.33, input.viewSize.height * 0.28);
  const startAngle = side < 0 ? Math.PI * 0.86 : Math.PI * 0.14;
  others.slice(0, 4).forEach((token, index) => {
    const angle = startAngle + index * (Math.PI / 2) * (side < 0 ? 1 : -1);
    const x = input.viewSize.width * 0.5 + Math.cos(angle) * radiusX;
    const y = input.viewSize.height * 0.48 + Math.sin(angle) * radiusY;
    support.push(
      makeUnit(token.text, token.indexInLine, {
        role: "support",
        x,
        y,
        fontSize: scale.support,
        align: "center",
        theme: input.theme,
        measureText: input.measureText,
      }),
    );
  });
  support.push(makeLabel(input, safe));
  return finalizePlan("ORBIT", input, focal, support, safe, side, "display");
}

function buildQuote(
  tokens: WordToken[],
  focalIndex: number,
  input: ShotBuildInput,
  seed: number,
): ShotPlan {
  const safe = safeRect(input.viewSize.width, input.viewSize.height);
  const scale = typeScaleFor(input.viewSize.width, input.viewSize.height, tokens.length);
  const side = seed % 2 === 0 ? -1 : 1;
  const focal = makeDisplay(
    tokens[focalIndex],
    input.viewSize.width * (0.5 + side * 0.1),
    input.viewSize.height * 0.44,
    Math.min(scale.display * 0.34, input.viewSize.height * 0.22),
    "display",
    input,
    "CONTAIN",
  );
  const others = tokens.filter((_, index) => index !== focalIndex);
  const support = buildSupportBlock(
    others,
    scale.support * 0.92,
    safe.width * 0.5,
    input.viewSize.width * (0.5 + side * 0.1),
    input.viewSize.height * 0.62,
    "center",
    input,
    "whisper",
  );
  support.push(makeLabel(input, safe));
  return finalizePlan("QUOTE", input, focal, support, safe, side, "display");
}

function placeHorizontalRow(
  tokens: WordToken[],
  y: number,
  startX: number,
  maxRight: number,
  role: TypographyRole,
  fontHint: number,
  input: ShotBuildInput,
): { units: PlacedWord[]; endX: number; fontSize: number } {
  const units: PlacedWord[] = [];
  let size = fontHint;
  // K2.8.3: readable floor for the row-shrink loop (see makeSupportRows).
  const wrapFloor = Math.max(SUPPORT_MIN, fontHint * 0.82);
  let cursor = startX;
  let gap = size * 0.3;
  let best: { units: PlacedWord[]; endX: number; fontSize: number } | null = null;
  for (let attempt = 0; attempt < 20; attempt += 1) {
    units.length = 0;
    cursor = startX;
    let fits = true;
    gap = size * 0.3;
    for (const token of tokens) {
      const width = measureUnit(
        displayedText(token.text, role),
        size,
        role,
        input.theme,
        input.measureText,
      ).width;
      if (cursor + width / 2 > maxRight && cursor > startX) {
        fits = false;
        break;
      }
      units.push(
        makeUnit(token.text, token.indexInLine, {
          role,
          x: cursor + width / 2,
          y,
          fontSize: size,
          align: "center",
          theme: input.theme,
          measureText: input.measureText,
        }),
      );
      cursor += width + gap;
    }
    if (fits) {
      best = { units, endX: cursor, fontSize: size };
      break;
    }
    // K2.8.3: same readable floor as makeSupportRows — wrapping beats shrinking.
    size = Math.max(SUPPORT_MIN, size * 0.88);
    if (size <= wrapFloor) {
      best = { units, endX: cursor, fontSize: size };
      break;
    }
  }
  return best ?? { units, endX: cursor, fontSize: size };
}

function buildStream(
  tokens: WordToken[],
  focalIndex: number,
  input: ShotBuildInput,
  seed: number,
): ShotPlan {
  const safe = safeRect(input.viewSize.width, input.viewSize.height);
  const scale = typeScaleFor(input.viewSize.width, input.viewSize.height, tokens.length);
  const side = seed % 2 === 0 ? -1 : 1;
  const focalToken = tokens[focalIndex];
  const focal = makeDisplay(
    focalToken,
    input.viewSize.width * (0.3 + side * 0.12),
    input.viewSize.height * 0.34,
    Math.min(scale.display * 0.5, input.viewSize.height * 0.3),
    "display",
    input,
    "CONTAIN",
  );
  const others = tokens.filter((_, index) => index !== focalIndex);
  const support: PlacedWord[] = [];
  let x = focal.x + (side > 0 ? 1 : -1) * scale.display * 0.55;
  let y = focal.y + scale.display * 0.55;
  let size = scale.support;
  for (const token of others.slice(0, 6)) {
    const width = measureUnit(
      displayedText(token.text, "support"),
      size,
      "support",
      input.theme,
      input.measureText,
    ).width;
    support.push(
      makeUnit(token.text, token.indexInLine, {
        role: "support",
        x,
        y,
        fontSize: size,
        align: "center",
        theme: input.theme,
        measureText: input.measureText,
      }),
    );
    x += (side > 0 ? 1 : -1) * (width * 0.62 + size * 0.42);
    y += size * 0.82;
    // K2.8.3: the stream used to slide to 60% of the support size; words keep
    // at least 80% so the whole phrase reads as one sentence.
    size = Math.max(SUPPORT_MIN, scale.support * Math.max(0.8, (size / scale.support) * 0.88));
  }
  support.push(makeLabel(input, safe));
  return finalizePlan("STREAM", input, focal, support, safe, side, "display");
}

function buildTypewriter(
  tokens: WordToken[],
  _focalIndex: number,
  input: ShotBuildInput,
  _seed: number,
): ShotPlan {
  // The typewriter treats the first word as the focal and reveals the rest
  // left-to-right along a single baseline.
  const effectiveFocalIndex = 0;
  const focalToken = tokens[effectiveFocalIndex];
  const side = _seed % 2 === 0 ? -1 : 1;
  const safe = safeRect(input.viewSize.width, input.viewSize.height);
  const scale = typeScaleFor(input.viewSize.width, input.viewSize.height, tokens.length);
  const focal = makeDisplay(
    focalToken,
    safe.x + safe.width * 0.14,
    input.viewSize.height * 0.44,
    Math.min(scale.display * 0.55, input.viewSize.height * 0.34),
    "display",
    input,
    "CONTAIN",
  );
  const others = tokens.filter((_, index) => index !== effectiveFocalIndex);
  const startX = focal.x + (focal.textWidth ?? 0) / 2 + scale.support * 0.5;
  const row = placeHorizontalRow(
    others,
    input.viewSize.height * 0.44,
    startX,
    safe.x + safe.width * 0.94,
    "support",
    scale.support,
    input,
  );
  const support = [...row.units, makeLabel(input, safe)];
  return finalizePlan("TYPEWRITER", input, focal, support, safe, side, "display");
}

function buildEcho(
  tokens: WordToken[],
  focalIndex: number,
  input: ShotBuildInput,
  seed: number,
): ShotPlan {
  const safe = safeRect(input.viewSize.width, input.viewSize.height);
  const scale = typeScaleFor(input.viewSize.width, input.viewSize.height, tokens.length);
  const side = seed % 2 === 0 ? -1 : 1;
  const focalToken = tokens[focalIndex];
  const focal = makeDisplay(
    focalToken,
    input.viewSize.width * 0.5,
    input.viewSize.height * 0.44,
    Math.min(scale.display * 0.5, input.viewSize.height * 0.3),
    "display",
    input,
    "CONTAIN",
  );
  const others = tokens.filter((_, index) => index !== focalIndex);
  const support: PlacedWord[] = [];
  const echoCount = Math.min(others.length, 4);
  const radius = Math.min(safe.width * 0.28, input.viewSize.width * 0.22);
  for (let i = 0; i < echoCount; i += 1) {
    const token = others[i];
    const angle = (Math.PI * 2 * i) / Math.max(1, echoCount);
    const x =
      input.viewSize.width * 0.5 + Math.cos(angle) * radius * (i % 2 === 0 ? 1 : 0.6);
    const y =
      input.viewSize.height * 0.44 + Math.sin(angle) * radius * 0.55;
    const size = Math.max(
      SUPPORT_MIN,
      scale.support * Math.max(0.8, 1 - i * 0.18),
    );
    // K2.8.4 research: the ring must clear the focal box, which can be very
    // wide ("EVERYTHING" at display size). Side words are pushed out of the
    // focal's span instead of colliding with it.
    const wordHalfW = (measureUnit(displayedText(token.text, "support"), size, "support", input.theme, input.measureText).width) / 2;
    const focalHalfW = (focal.textWidth ?? 0) / 2;
    const focalHalfH = focal.fontSize / 2;
    const wordHalfH = size / 2;
    let ex = x;
    const ey = y;
    if (
      Math.abs(ex - focal.x) < focalHalfW + wordHalfW + 12 &&
      Math.abs(ey - focal.y) < focalHalfH + wordHalfH + 12
    ) {
      ex =
        focal.x +
        Math.sign(ex - focal.x || 1) * (focalHalfW + wordHalfW + 24);
    }
    support.push(
      makeUnit(token.text, token.indexInLine, {
        role: "support",
        x: ex,
        y: ey,
        fontSize: size,
        align: "center",
        theme: input.theme,
        measureText: input.measureText,
      }),
    );
  }
  // K2.8.4 research: the whisper tail wraps into two columns under the echo
  // ring instead of one long column running past the bottom edge.
  const whisperTokens = others.slice(echoCount);
  const perColumn = Math.max(1, Math.ceil(whisperTokens.length / 2));
  const whisperStep = scale.support * 1.1;
  // start below the echo ring, never on top of it
  const ringBottom = input.viewSize.height * 0.44 + radius * 0.55;
  const whisperStart = Math.max(
    input.viewSize.height * 0.66,
    ringBottom + scale.support * 0.65,
  );
  for (let i = 0; i < whisperTokens.length; i += 1) {
    const token = whisperTokens[i];
    const column = i < perColumn ? -1 : 1;
    const row = i % perColumn;
    support.push(
      makeUnit(token.text, token.indexInLine, {
        role: "whisper",
        x: input.viewSize.width * 0.5 + column * input.viewSize.width * 0.18,
        y: whisperStart + row * whisperStep,
        fontSize: scale.support * 0.85,
        align: "center",
        theme: input.theme,
        measureText: input.measureText,
      }),
    );
  }
  support.push(makeLabel(input, safe));
  return finalizePlan("ECHO", input, focal, support, safe, side, "display");
}

function buildPillars(
  tokens: WordToken[],
  focalIndex: number,
  input: ShotBuildInput,
  seed: number,
): ShotPlan {
  const safe = safeRect(input.viewSize.width, input.viewSize.height);
  const scale = typeScaleFor(input.viewSize.width, input.viewSize.height, tokens.length);
  const side = seed % 2 === 0 ? -1 : 1;
  const focalToken = tokens[focalIndex];
  const focal = makeDisplay(
    focalToken,
    input.viewSize.width * 0.5,
    input.viewSize.height * 0.42,
    Math.min(scale.display * 0.45, input.viewSize.height * 0.3),
    "display",
    input,
    "CONTAIN",
  );
  const others = tokens.filter((_, index) => index !== focalIndex);
  const support: PlacedWord[] = [];
  const columnCount = 2;
  const perColumn = Math.ceil(others.length / columnCount);
  for (let col = 0; col < columnCount; col += 1) {
    const colTokens = others.slice(col * perColumn, (col + 1) * perColumn);
    const cx =
      side < 0
        ? safe.x + safe.width * 0.3
        : safe.x + safe.width * 0.7;
    colTokens.forEach((token, index) => {
      support.push(
        makeUnit(token.text, token.indexInLine, {
          role: "support",
          x: cx,
          y:
            safe.y +
            safe.height * 0.2 +
            index * Math.max(scale.support * 1.26, input.viewSize.height * 0.08),
          fontSize: scale.support,
          align: "center",
          theme: input.theme,
          measureText: input.measureText,
        }),
      );
    });
  }
  support.push(makeLabel(input, safe));
  return finalizePlan("PILLARS", input, focal, support, safe, side, "display");
}

function buildBanners(
  tokens: WordToken[],
  focalIndex: number,
  input: ShotBuildInput,
  seed: number,
): ShotPlan {
  const safe = safeRect(input.viewSize.width, input.viewSize.height);
  const scale = typeScaleFor(input.viewSize.width, input.viewSize.height, tokens.length);
  const side = seed % 2 === 0 ? -1 : 1;
  const focalToken = tokens[focalIndex];
  const focal = makeDisplay(
    focalToken,
    input.viewSize.width * 0.5,
    input.viewSize.height * 0.3,
    Math.min(scale.display * 0.5, input.viewSize.height * 0.32),
    "display",
    input,
    "CONTAIN",
  );
  const others = tokens.filter((_, index) => index !== focalIndex);
  const support: PlacedWord[] = [];
  const bannerRow = input.viewSize.height * 0.62;
  const startX = safe.x + safe.width * 0.06;
  const maxRight = safe.x + safe.width * 0.94;
  const row = placeHorizontalRow(
    others,
    bannerRow,
    startX,
    maxRight,
    "support",
    scale.support,
    input,
  );
  support.push(...row.units, makeLabel(input, safe));
  return finalizePlan("BANNERS", input, focal, support, safe, side, "display");
}

function buildTilt(
  tokens: WordToken[],
  focalIndex: number,
  input: ShotBuildInput,
  seed: number,
): ShotPlan {
  const safe = safeRect(input.viewSize.width, input.viewSize.height);
  const scale = typeScaleFor(input.viewSize.width, input.viewSize.height, tokens.length);
  const side = seed % 2 === 0 ? -1 : 1;
  const focalToken = tokens[focalIndex];
  const focal = makeDisplay(
    focalToken,
    input.viewSize.width * (0.5 + side * 0.1),
    input.viewSize.height * 0.44,
    Math.min(scale.display * 0.48, input.viewSize.height * 0.3),
    "display",
    input,
    "CONTAIN",
  );
  focal.rotate = side * 6;
  const others = tokens.filter((_, index) => index !== focalIndex);
  const support: PlacedWord[] = [];
  let y = input.viewSize.height * 0.62;
  others.slice(0, 5).forEach((token, index) => {
    const x =
      input.viewSize.width *
      (0.5 + side * (0.08 + index * 0.05));
    support.push(
      makeUnit(token.text, token.indexInLine, {
        role: "support",
        x,
        y: y + index * scale.support * 1.25,
        fontSize: scale.support * 0.9,
        align: "center",
        theme: input.theme,
        measureText: input.measureText,
        rotate: side * 3,
      }),
    );
  });
  support.push(makeLabel(input, safe));
  return finalizePlan("TILT", input, focal, support, safe, side, "display");
}

export function buildShot(
  id: ShotId,
  input: ShotBuildInput,
  seed: number,
): ShotPlan {
  const tokens = lineTokens(input);
  if (tokens.length === 0) {
    const empty = makeUnit("", 0, {
      role: "display",
      x: input.viewSize.width / 2,
      y: input.viewSize.height / 2,
      fontSize: DISPLAY_MIN,
      theme: input.theme,
      measureText: input.measureText,
    });
    return {
      id,
      viewport: { width: input.viewSize.width, height: input.viewSize.height },
      units: [],
      focal: empty,
      focalBounds: obbFromWord(empty),
      focalVisible: 0,
      camera: cameraFor(id, input.viewSize, 1),
      backdrop: backdropFor(id, input.viewSize, input.theme, 1, input.viewSize.width / 2, input.viewSize.height / 2),
      safeRect: safeRect(input.viewSize.width, input.viewSize.height),
      focalPolicy: focalPolicyForShot(id),
      valid: false,
      fallback: false,
      issues: ["empty line"],
    };
  }

  const focalIndex = chooseFocalIndex(tokens, seed);
  switch (id) {
    case "MONOLITH":
      return buildMonolith(tokens, focalIndex, input, seed);
    case "LEDGER":
      return buildLedger(tokens, focalIndex, input, seed);
    case "CONVEYOR":
      return buildConveyor(tokens, focalIndex, input, seed);
    case "SHAFT":
      return buildShaft(tokens, focalIndex, input, seed);
    case "ORBIT":
      return buildOrbit(tokens, focalIndex, input, seed);
    case "WINDOW_CUT":
      return buildWindowCut(tokens, focalIndex, input, seed);
    case "STREAM":
      return buildStream(tokens, focalIndex, input, seed);
    case "TYPEWRITER":
      return buildTypewriter(tokens, focalIndex, input, seed);
    case "ECHO":
      return buildEcho(tokens, focalIndex, input, seed);
    case "PILLARS":
      return buildPillars(tokens, focalIndex, input, seed);
    case "BANNERS":
      return buildBanners(tokens, focalIndex, input, seed);
    case "TILT":
      return buildTilt(tokens, focalIndex, input, seed);
    case "QUOTE":
    default:
      return buildQuote(tokens, focalIndex, input, seed);
  }
}

interface SplitToken {
  text: string;
  indexInLine: number;
}

type SegmenterConstructor = new (
  locales?: string | string[],
  options?: { granularity: "grapheme" },
) => { segment(input: string): Iterable<{ segment: string }> };

function graphemes(text: string): string[] {
  const holder = Intl as unknown as { Segmenter?: SegmenterConstructor };
  if (holder.Segmenter) {
    try {
      const segmenter = new holder.Segmenter(undefined, { granularity: "grapheme" });
      return [...segmenter.segment(text)].map((entry) => entry.segment);
    } catch {
      // Fall through to code-point splitting below.
    }
  }
  return Array.from(text);
}

function measureRendered(
  text: string,
  fontSize: number,
  role: TypographyRole,
  input: ShotBuildInput,
): number {
  return measureUnit(
    displayedText(text, role),
    fontSize,
    role,
    input.theme,
    input.measureText,
  ).width;
}

function splitTokenToWidth(
  token: SplitToken,
  fontSize: number,
  role: TypographyRole,
  maxWidth: number,
  input: ShotBuildInput,
): string[] {
  if (measureRendered(token.text, fontSize, role, input) <= maxWidth) {
    return [token.text];
  }
  const parts = graphemes(token.text);
  const chunks: string[] = [];
  let current = "";
  for (const part of parts) {
    const candidate = current + part;
    if (
      current.length > 0 &&
      measureRendered(candidate, fontSize, role, input) > maxWidth
    ) {
      chunks.push(current);
      current = part;
    } else {
      current = candidate;
    }
  }
  if (current.length > 0) {
    chunks.push(current);
  }
  return chunks.length > 0 ? chunks : [token.text];
}

function wrapTokens(
  tokens: SplitToken[],
  fontSize: number,
  maxWidth: number,
  role: TypographyRole,
  input: ShotBuildInput,
): SplitToken[][] {
  const gap = fontSize * 0.26;
  const rows: SplitToken[][] = [];
  let row: SplitToken[] = [];
  let rowWidth = 0;
  for (const token of tokens) {
    const parts = splitTokenToWidth(token, fontSize, role, maxWidth, input);
    for (const part of parts) {
      const width = measureRendered(part, fontSize, role, input);
      const nextWidth = row.length === 0 ? width : rowWidth + gap + width;
      if (row.length > 0 && nextWidth > maxWidth) {
        rows.push(row);
        row = [{ text: part, indexInLine: token.indexInLine }];
        rowWidth = width;
      } else {
        row.push({ text: part, indexInLine: token.indexInLine });
        rowWidth = nextWidth;
      }
    }
  }
  if (row.length > 0) {
    rows.push(row);
  }
  return rows;
}

interface BlockLayout {
  units: PlacedWord[];
  height: number;
}

function layoutBlock(
  tokens: SplitToken[],
  area: Rect,
  role: TypographyRole,
  fontSize: number,
  input: ShotBuildInput,
): BlockLayout | null {
  const gap = fontSize * 0.26;
  const lineHeight = fontSize * (role === "display" ? 1.14 : 1.2);
  const rows = wrapTokens(tokens, fontSize, area.width, role, input);
  if (rows.length === 0) {
    return null;
  }
  const height = rows.length * lineHeight;
  if (height > area.height + 0.5) {
    return null;
  }
  const units: PlacedWord[] = [];
  rows.forEach((row, rowIndex) => {
    const widths = row.map((token) =>
      measureRendered(token.text, fontSize, role, input),
    );
    const rowWidth =
      widths.reduce((sum, width) => sum + width, 0) +
      gap * Math.max(0, widths.length - 1);
    let cursor = area.x + (area.width - rowWidth) / 2;
    row.forEach((token, tokenIndex) => {
      const width = widths[tokenIndex];
      units.push(
        makeUnit(token.text, token.indexInLine, {
          role,
          x: cursor + width / 2,
          y: area.y + lineHeight / 2 + rowIndex * lineHeight,
          fontSize,
          align: "center",
          theme: input.theme,
          measureText: input.measureText,
        }),
      );
      cursor += width + gap;
    });
  });
  return { units, height };
}

function fitBlock(
  tokens: SplitToken[],
  area: Rect,
  role: TypographyRole,
  minSize: number,
  maxSize: number,
  input: ShotBuildInput,
): BlockLayout | null {
  let size = Math.max(minSize, maxSize);
  for (let attempt = 0; attempt < 36; attempt += 1) {
    const result = layoutBlock(tokens, area, role, size, input);
    if (result) {
      return result;
    }
    if (size <= minSize) {
      break;
    }
    size = Math.max(minSize, size * 0.9);
  }
  return layoutBlock(tokens, area, role, minSize, input);
}

function identityCameraPlan(): CameraPlan {
  return {
    behavior: "hold",
    target: { x: 0, y: 0, zoom: 1, rotate: 0 },
    driftX: 0,
    driftY: 0,
  };
}

function planFromUnits(
  input: ShotBuildInput,
  units: PlacedWord[],
  safe: Rect,
  policy: DisplayPolicy,
  fallback: boolean,
): ShotPlan {
  const viewport: Rect = {
    x: 0,
    y: 0,
    width: input.viewSize.width,
    height: input.viewSize.height,
  };
  const focalUnit =
    units[0] ??
    makeUnit("", 0, {
      role: "display",
      x: viewport.width / 2,
      y: viewport.height / 2,
      fontSize: DISPLAY_MIN,
      theme: input.theme,
      measureText: input.measureText,
    });
  const focalBounds = obbFromWord(focalUnit);
  const focalVisible = obbVisibleFraction(
    focalBounds,
    viewport.width,
    viewport.height,
  );
  const plan: ShotPlan = {
    id: "QUOTE",
    viewport: { width: viewport.width, height: viewport.height },
    units,
    focal: focalUnit,
    focalBounds,
    focalVisible,
    camera: identityCameraPlan(),
    backdrop: backdropFor(
      "QUOTE",
      input.viewSize,
      input.theme,
      1,
      focalUnit.x,
      focalUnit.y,
    ),
    safeRect: safe,
    focalPolicy: policy,
    valid: false,
    fallback,
    issues: [],
  };
  const issues = compositionIssueMessages(validateComposition(plan));
  return { ...plan, valid: issues.length === 0, issues };
}

function buildSingleLineFallback(
  input: ShotBuildInput,
  safe: Rect,
): ShotPlan {
  const view = input.viewSize;
  const text = input.line.text.trim() || " ";
  const role: TypographyRole = "display";
  const maxWidth = view.width * FOCAL_CONTAIN_MAX_WIDTH_RATIO;
  const maxHeight = safe.height;
  let size = Math.max(DISPLAY_MIN, Math.min(view.height * 0.6, 720));
  const makeFocal = (fontSize: number): PlacedWord =>
    makeUnit(text, 0, {
      role,
      x: view.width / 2,
      y: view.height / 2,
      fontSize,
      align: "center",
      theme: input.theme,
      measureText: input.measureText,
    });
  for (let attempt = 0; attempt < 64; attempt += 1) {
    const measured = measureUnit(
      displayedText(text, role),
      size,
      role,
      input.theme,
      input.measureText,
    );
    if (measured.width <= maxWidth && measured.height <= maxHeight) {
      break;
    }
    if (size <= 1) {
      size = 1;
      break;
    }
    size = Math.max(1, size * 0.82);
  }
  return planFromUnits(input, [makeFocal(size)], safe, "CONTAIN", true);
}

// Deterministic safe fallback. First tries a neutral contained stack
// (label + focal block + wrapped support block). If that cannot be made valid,
// the whole line becomes one strictly CONTAINED display unit, shrunk to fit
// the viewport without cropping any glyph.
export function buildSafeFallback(
  input: ShotBuildInput,
  seed: number,
): ShotPlan {
  const tokens = lineTokens(input);
  const view = input.viewSize;
  const safe = safeRect(view.width, view.height);
  const scale = typeScaleFor(view.width, view.height);

  if (tokens.length === 0) {
    const empty = planFromUnits(input, [], safe, "CONTAIN", true);
    return empty;
  }

  const focalIndex = chooseFocalIndex(tokens, seed);
  const focalToken = tokens[focalIndex];
  const otherTokens = tokens.filter((_, index) => index !== focalIndex);
  const label = makeLabel(input, safe);
  const labelHeight = Math.max(LABEL_MIN_SIZE, scale.label) * 1.2;
  const contentTop = safe.y + labelHeight + 10;
  const contentBottom = safe.y + safe.height - SUPPORT_SAFE_INSET;
  const contentHeight = Math.max(0, contentBottom - contentTop);

  for (const share of [0.42, 0.34, 0.26, 0.18]) {
    if (contentHeight < 40) {
      break;
    }
    const displayArea: Rect = {
      x: safe.x + SUPPORT_SAFE_INSET,
      y: contentTop,
      width: Math.max(1, safe.width - SUPPORT_SAFE_INSET * 2),
      height: Math.max(1, contentHeight * share),
    };
    const display = fitBlock(
      [focalToken],
      displayArea,
      "display",
      32,
      Math.min(scale.display * 0.5, displayArea.height * 0.55),
      input,
    );
    if (!display) {
      continue;
    }
    const supportTop = displayArea.y + display.height + 12;
    const supportArea: Rect = {
      x: safe.x + SUPPORT_SAFE_INSET,
      y: supportTop,
      width: Math.max(1, safe.width - SUPPORT_SAFE_INSET * 2),
      height: Math.max(0, contentBottom - supportTop),
    };
    const support =
      otherTokens.length > 0 && supportArea.height > SUPPORT_MIN
        ? fitBlock(
            otherTokens,
            supportArea,
            "support",
            SUPPORT_MIN,
            Math.min(scale.support, supportArea.height * 0.16),
            input,
          )
        : { units: [] as PlacedWord[], height: 0 };
    if (!support) {
      continue;
    }
    const units = [...display.units, ...support.units, label];
    const plan = planFromUnits(input, units, safe, "CONTAIN", true);
    if (plan.valid) {
      return plan;
    }
  }

  return buildSingleLineFallback(input, safe);
}

export function buildCompactFallback(
  input: ShotBuildInput,
  seed: number,
): ShotPlan {
  return buildSafeFallback(input, seed);
}

export function focalBoundsForPlan(plan: ShotPlan): Obb {
  return plan.focalBounds;
}

export function allUnitBounds(plan: ShotPlan): Rect {
  return unionObbBounds(plan.units.map(obbFromWord));
}

export function shotBackdropFor(
  id: ShotId,
  view: ShotBuildInput["viewSize"],
  theme: KineticTheme,
  seed: number,
): ShotBackdrop {
  const side = seed % 2 === 0 ? -1 : 1;
  return backdropFor(
    id,
    view,
    theme,
    side,
    view.width * (0.5 + side * 0.18),
    view.height * (id === "QUOTE" ? 0.4 : 0.5),
  );
}

export { FOCAL_MIN_VISIBLE, WINDOW_CUT_MIN_VISIBLE, hashString as hashShotSeed };
