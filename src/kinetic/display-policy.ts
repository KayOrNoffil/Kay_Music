// Display policy for KINETIC K2.5b.
// Every essential lyric composition uses strict CONTAIN: essential words must
// never leave the viewport, never be cropped, and never use BLEED. BLEED is
// retained only as a reserved type for decorative (non-essential) elements; no
// KAY shot assigns it to lyric content. Intentional clipping is therefore
// typed, never a silent acceptance of an invalid layout.

import type { TypographyRole } from "./kinetic-types.ts";

export type DisplayPolicy = "CONTAIN" | "BLEED";

// A CONTAIN focal keeps at least 90% of its footprint inside the safe viewport
// and never exceeds 94% of the viewport width.
export const FOCAL_CONTAIN_MIN_VISIBLE = 0.9;
export const FOCAL_CONTAIN_MAX_WIDTH_RATIO = 0.94;

// Reserved for decorative non-essential elements only. Essential lyric content
// must never use BLEED.
export const FOCAL_BLEED_MIN_VISIBLE = 0.58;
export const FOCAL_BLEED_MAX_WIDTH_RATIO = 1.7;

// Readability floors. Focal type may not shrink below DISPLAY_MIN_SIZE during
// fitting; if it cannot fit, another composition (or the safe fallback) wins.
export const DISPLAY_MIN_SIZE = 48;
export const SUPPORT_MIN_SIZE = 13;
export const LABEL_MIN_SIZE = 12;

// Keep a small inset for support units so reveal offsets and audio modulation
// cannot push them across the safe boundary.
export const SUPPORT_SAFE_INSET = 4;

// All essential lyric shots use strict CONTAIN. No shot opts into BLEED.
export function focalPolicyForShot(_shot: string): DisplayPolicy {
  return "CONTAIN";
}

export function isOptionalRole(role: TypographyRole | undefined): boolean {
  return role === "echo" || role === "label";
}

export function isSupportRole(role: TypographyRole | undefined): boolean {
  return role === "support" || role === "whisper" || role === "label";
}

export function isFocalRole(role: TypographyRole | undefined): boolean {
  return role === "display" || role === "accent";
}

export function minimumFontForRole(role: TypographyRole | undefined): number {
  if (role === "label") return LABEL_MIN_SIZE;
  if (role === "support" || role === "whisper") return SUPPORT_MIN_SIZE;
  if (role === "echo") return SUPPORT_MIN_SIZE;
  return DISPLAY_MIN_SIZE;
}

export function maxFocalWidthFor(
  policy: DisplayPolicy,
  viewportWidth: number,
): number {
  const ratio =
    policy === "BLEED"
      ? FOCAL_BLEED_MAX_WIDTH_RATIO
      : FOCAL_CONTAIN_MAX_WIDTH_RATIO;
  return Math.max(1, viewportWidth) * ratio;
}

export function focalMinVisibleFor(policy: DisplayPolicy): number {
  return policy === "BLEED" ? FOCAL_BLEED_MIN_VISIBLE : FOCAL_CONTAIN_MIN_VISIBLE;
}
