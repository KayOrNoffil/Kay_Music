// Authoritative KINETIC composition validator for K2.5a.
// This is the single acceptance path for shot plans and safe fallbacks.
// It checks finite geometry, display-policy containment, support containment,
// unintended overlaps, camera-transformed bounds, and the typography budget.
// Intentional overlaps must be typed through a shared non-empty overlapGroup.

import type { PlacedWord, TypographyRole } from "./kinetic-types.ts";
import type { ShotPlan } from "./shot-types.ts";
import {
  FOCAL_BLEED_MIN_VISIBLE,
  FOCAL_CONTAIN_MAX_WIDTH_RATIO,
  FOCAL_CONTAIN_MIN_VISIBLE,
} from "./display-policy.ts";
import {
  applyCameraToObb,
  obbBounds,
  obbFromWord,
  obbInsideRect,
  obbIntersects,
  obbVisibleFraction,
  obbVisibleFractionInRect,
} from "./geometry.ts";

export type CompositionIssueCode =
  | "invalid_viewport"
  | "empty_composition"
  | "non_finite_geometry"
  | "invalid_dimension"
  | "invalid_scale"
  | "invalid_rotation"
  | "invalid_opacity"
  | "invalid_overlap_metadata"
  | "focal_width"
  | "focal_visibility"
  | "focal_missing"
  | "support_outside_safe"
  | "unit_outside_safe"
  | "unintended_overlap"
  | "invalid_camera"
  | "camera_focal"
  | "camera_support"
  | "typography_budget"
  | "dominant_group"
  | "empty_text";

export interface CompositionIssue {
  code: CompositionIssueCode;
  message: string;
  unitText?: string;
}

const SUPPORT_ROLES: ReadonlySet<TypographyRole> = new Set([
  "support",
  "whisper",
  "label",
]);
const OPTIONAL_ROLES: ReadonlySet<TypographyRole> = new Set(["label", "echo"]);
const FOCAL_ROLES: ReadonlySet<TypographyRole> = new Set(["display", "accent"]);
const EPSILON = 0.5;
const MAX_LYRIC_UNITS = 8;
const MAX_ROLE_GROUPS = 3;

function finite(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function issue(
  code: CompositionIssueCode,
  message: string,
  unitText?: string,
): CompositionIssue {
  return unitText === undefined ? { code, message } : { code, message, unitText };
}

function overlapsIntentionally(a: PlacedWord, b: PlacedWord): boolean {
  return (
    typeof a.overlapGroup === "string" &&
    a.overlapGroup.length > 0 &&
    a.overlapGroup === b.overlapGroup
  );
}

function validateUnitGeometry(unit: PlacedWord): CompositionIssue[] {
  const issues: CompositionIssue[] = [];
  const label = unit.word?.text ?? "";
  if (
    !finite(unit.x) ||
    !finite(unit.y) ||
    !finite(unit.fontSize) ||
    !finite(unit.rotate) ||
    !finite(unit.scale) ||
    !finite(unit.opacity)
  ) {
    issues.push(issue("non_finite_geometry", `non-finite geometry for ${label}`, label));
    return issues;
  }
  if (typeof unit.textWidth === "number" && !Number.isFinite(unit.textWidth)) {
    issues.push(issue("non_finite_geometry", `non-finite width for ${label}`, label));
  }
  if (typeof unit.textHeight === "number" && !Number.isFinite(unit.textHeight)) {
    issues.push(issue("non_finite_geometry", `non-finite height for ${label}`, label));
  }
  if (unit.fontSize <= 0) {
    issues.push(issue("invalid_dimension", `non-positive font size for ${label}`, label));
  }
  if (unit.scale <= 0 || unit.scale > 4) {
    issues.push(issue("invalid_scale", `invalid scale for ${label}`, label));
  }
  if (Math.abs(unit.rotate) > 45) {
    issues.push(issue("invalid_rotation", `invalid rotation for ${label}`, label));
  }
  if (unit.opacity < -1e-6 || unit.opacity > 1 + 1e-6) {
    issues.push(issue("invalid_opacity", `invalid opacity for ${label}`, label));
  }
  if (unit.intentionalOverlap && !unit.overlapGroup) {
    issues.push(
      issue(
        "invalid_overlap_metadata",
        `intentional overlap for ${label} has no overlapGroup`,
        label,
      ),
    );
  }
  if (!OPTIONAL_ROLES.has(unit.role ?? "support") && label.trim().length === 0) {
    issues.push(issue("empty_text", "essential unit has empty text", label));
  }
  const box = obbFromWord(unit);
  const bounds = obbBounds(box);
  if (
    !finite(box.cx) ||
    !finite(box.cy) ||
    !finite(box.halfWidth) ||
    !finite(box.halfHeight) ||
    box.halfWidth <= 0 ||
    box.halfHeight <= 0 ||
    !finite(bounds.x) ||
    !finite(bounds.y) ||
    !finite(bounds.width) ||
    !finite(bounds.height)
  ) {
    issues.push(
      issue("invalid_dimension", `non-positive or non-finite bounds for ${label}`, label),
    );
  }
  return issues;
}

export function validateComposition(plan: ShotPlan): CompositionIssue[] {
  const issues: CompositionIssue[] = [];
  const viewportWidth = plan.viewport?.width;
  const viewportHeight = plan.viewport?.height;
  if (
    !finite(viewportWidth) ||
    !finite(viewportHeight) ||
    viewportWidth <= 0 ||
    viewportHeight <= 0
  ) {
    return [issue("invalid_viewport", "invalid viewport")];
  }
  if (
    !finite(plan.safeRect?.x) ||
    !finite(plan.safeRect?.y) ||
    !finite(plan.safeRect?.width) ||
    !finite(plan.safeRect?.height) ||
    plan.safeRect.width <= 0 ||
    plan.safeRect.height <= 0
  ) {
    issues.push(issue("invalid_viewport", "invalid safe rectangle"));
  }

  const units = plan.units ?? [];
  if (units.length === 0) {
    issues.push(issue("empty_composition", "composition has no lyric units"));
    return issues;
  }

  const focalUnit = units[0];
  if (!focalUnit || !FOCAL_ROLES.has(focalUnit.role ?? "display")) {
    issues.push(issue("focal_missing", "composition has no display/accent focal unit"));
  }
  if (focalUnit && plan.focal) {
    const planned = obbFromWord(plan.focal);
    const actual = obbFromWord(focalUnit);
    if (
      Math.abs(planned.cx - actual.cx) > 1e-6 ||
      Math.abs(planned.cy - actual.cy) > 1e-6 ||
      Math.abs(planned.halfWidth - actual.halfWidth) > 1e-6 ||
      Math.abs(planned.halfHeight - actual.halfHeight) > 1e-6
    ) {
      issues.push(
        issue("focal_missing", "plan focal does not match first composition unit"),
      );
    }
  }

  for (const unit of units) {
    issues.push(...validateUnitGeometry(unit));
  }

  if (focalUnit && FOCAL_ROLES.has(focalUnit.role ?? "display")) {
    const focalBox = obbFromWord(focalUnit);
    const focalWidth = obbBounds(focalBox).width;
    if (plan.focalPolicy === "CONTAIN") {
      const maxWidth = viewportWidth * FOCAL_CONTAIN_MAX_WIDTH_RATIO;
      if (focalWidth > maxWidth + EPSILON) {
        issues.push(
          issue(
            "focal_width",
            `focal wider than ${Math.round(FOCAL_CONTAIN_MAX_WIDTH_RATIO * 100)}% under CONTAIN`,
            focalUnit.word.text,
          ),
        );
      }
      const visible = obbVisibleFractionInRect(focalBox, plan.safeRect);
      if (visible < FOCAL_CONTAIN_MIN_VISIBLE - 1e-6) {
        issues.push(
          issue(
            "focal_visibility",
            `focal visible fraction ${visible.toFixed(3)} below CONTAIN minimum`,
            focalUnit.word.text,
          ),
        );
      }
    } else {
      const visible = obbVisibleFraction(focalBox, viewportWidth, viewportHeight);
      if (visible < FOCAL_BLEED_MIN_VISIBLE - 1e-6) {
        issues.push(
          issue(
            "focal_visibility",
            `focal visible fraction ${visible.toFixed(3)} below BLEED minimum`,
            focalUnit.word.text,
          ),
        );
      }
    }
  }

  for (let index = 0; index < units.length; index += 1) {
    const unit = units[index];
    const role = unit.role ?? "support";
    const isFocal = index === 0;
    const box = obbFromWord(unit);
    if (!isFocal && SUPPORT_ROLES.has(role)) {
      if (!obbInsideRect(box, plan.safeRect, EPSILON)) {
        issues.push(
          issue("support_outside_safe", `support outside safe area: ${unit.word.text}`, unit.word.text),
        );
      }
    } else if (!isFocal && role !== "echo") {
      const contained =
        plan.focalPolicy === "CONTAIN"
          ? obbInsideRect(box, plan.safeRect, EPSILON)
          : obbInsideRect(box, {
              x: 0,
              y: 0,
              width: viewportWidth,
              height: viewportHeight,
            }, EPSILON);
      if (!contained) {
        issues.push(
          issue("unit_outside_safe", `unit outside safe area: ${unit.word.text}`, unit.word.text),
        );
      }
    }
  }

  for (let index = 0; index < units.length; index += 1) {
    for (let other = index + 1; other < units.length; other += 1) {
      const a = units[index];
      const b = units[other];
      if (overlapsIntentionally(a, b)) continue;
      if (obbIntersects(obbFromWord(a), obbFromWord(b), 0.25)) {
        issues.push(
          issue(
            "unintended_overlap",
            `unintended overlap: ${a.word.text} / ${b.word.text}`,
          ),
        );
      }
    }
  }

  const camera = plan.camera;
  if (
    !camera ||
    !camera.target ||
    !finite(camera.target.x) ||
    !finite(camera.target.y) ||
    !finite(camera.target.zoom) ||
    !finite(camera.target.rotate) ||
    camera.target.zoom < 0.9 ||
    camera.target.zoom > 1.1 ||
    Math.abs(camera.target.rotate) > 3 ||
    Math.abs(camera.target.x) > viewportWidth * 0.1 + EPSILON ||
    Math.abs(camera.target.y) > viewportHeight * 0.1 + EPSILON
  ) {
    issues.push(issue("invalid_camera", "invalid camera plan target"));
  } else if (focalUnit) {
    const transformedFocal = applyCameraToObb(
      obbFromWord(focalUnit),
      camera.target,
      viewportWidth,
      viewportHeight,
      1,
    );
    if (plan.focalPolicy === "CONTAIN") {
      // K2.8 camera contract: the camera may use the safe-rect headroom, so the
      // focal must stay fully visible inside the VIEWPORT rather than inside the
      // safe rect (which would forbid any pan or zoom by construction).
      const visible = obbVisibleFractionInRect(transformedFocal, {
        x: 0,
        y: 0,
        width: viewportWidth,
        height: viewportHeight,
      });
      if (visible < 0.995 - 1e-6) {
        issues.push(
          issue("camera_focal", "camera pushes focal below CONTAIN visibility"),
        );
      }
    } else {
      const visible = obbVisibleFraction(
        transformedFocal,
        viewportWidth,
        viewportHeight,
      );
      if (visible < FOCAL_BLEED_MIN_VISIBLE - 1e-6) {
        issues.push(
          issue("camera_focal", "camera pushes focal below BLEED visibility"),
        );
      }
    }
    for (const unit of units.slice(1)) {
      const role = unit.role ?? "support";
      if (!SUPPORT_ROLES.has(role)) continue;
      const transformed = applyCameraToObb(
        obbFromWord(unit),
        camera.target,
        viewportWidth,
        viewportHeight,
        1,
      );
      // Essential words must never be clipped: containment is checked against
      // the viewport, which is the real invariant once the camera is allowed to
      // use the safe-rect headroom.
      if (
        !obbInsideRect(
          transformed,
          { x: 0, y: 0, width: viewportWidth, height: viewportHeight },
          EPSILON,
        )
      ) {
        issues.push(
          issue(
            "camera_support",
            `camera pushes support outside safe area: ${unit.word.text}`,
            unit.word.text,
          ),
        );
      }
    }
  }

  const lyricUnits = units.filter((unit) => unit.role !== "label");
  const roles = new Set(lyricUnits.map((unit) => unit.role ?? "support"));
  if (roles.size > MAX_ROLE_GROUPS) {
    issues.push(issue("typography_budget", "more than three visual role groups"));
  }
  const distinctTokens = new Set(
    lyricUnits
      .map((unit) => unit.word.indexInLine)
      .filter((index) => index >= 0),
  );
  if (distinctTokens.size <= MAX_LYRIC_UNITS && lyricUnits.length > MAX_LYRIC_UNITS) {
    issues.push(
      issue(
        "typography_budget",
        `more than ${MAX_LYRIC_UNITS} visible lyric tokens`,
      ),
    );
  }
  const dominant = units.filter((unit) => FOCAL_ROLES.has(unit.role ?? "display"));
  const dominantTokens = new Set(dominant.map((unit) => unit.word.indexInLine));
  if (dominantTokens.size > 1) {
    issues.push(issue("dominant_group", "more than one dominant focal group"));
  }

  return issues;
}

export function compositionIssueMessages(issues: CompositionIssue[]): string[] {
  return issues.map((item) => item.message);
}
