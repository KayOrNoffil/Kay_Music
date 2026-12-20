// KAY-native typography roles for KINETIC K2.4.
// Roles are deliberately few and use the existing font stack. No font files,
// network requests, or new dependencies are introduced.

import type {
  KineticTheme,
  TypographyRole,
} from "./kinetic-types.ts";

export const DISPLAY_FONT_FAMILY =
  "Inter, Helvetica Neue, sans-serif";
export const LABEL_FONT_FAMILY =
  "ui-monospace, SFMono-Regular, Menlo, monospace";

export interface TypeStyle {
  role: TypographyRole;
  family: string;
  weight: number;
  fill: string | null;
  stroke: string | null;
  strokeWidthEm: number;
  opacity: number;
  letterSpacingEm: number;
  uppercase: boolean;
}

export interface TypeScale {
  display: number;
  support: number;
  label: number;
  whisper: number;
  echo: number;
}

/**
 * Typographic scale for one composition.
 *
 * K2.8.1 — rebalanced. The focal word used to take 62% of the frame height,
 * which made the rest of the phrase nearly unreadable: a viewer saw a giant
 * word and guessed at the sentence. The scale is now adapted to how many words
 * the phrase actually has, so the whole phrase can be read while the focal word
 * still dominates:
 *
 * - focal: 0.47 of the frame height for a 3 word phrase, easing to 0.39 for 12+
 *   words (a fixed factor cannot serve both), capped at 520px;
 * - support: K2.8.2 raised the supporting roles by ~40% (after a GUI review
 *   showed they were still too small); K2.8.4 raises the dense-phrase floor
 *   further (taper endpoint 0.0468 → 0.060) because real lyric lines are
 *   8-13 words long and the old taper erased the gain exactly there — verified
 *   in the K2.8.4 research sweep, where WINDOW_CUT/ECHO needed their layouts
 *   redistributed to carry the larger size;
 * - the display role is untouched by K2.8.2: the focal word keeps exactly the
 *   size, weight and animation it had, and it stays dominant by a wide margin
 *   (focal / support ≈ 6-9x, never a subtitle block).
 */
export function typeScaleFor(
  viewportWidth: number,
  viewportHeight: number,
  wordCount = 4,
): TypeScale {
  const unit = Math.min(viewportWidth, viewportHeight);
  const words = Number.isFinite(wordCount)
    ? Math.min(16, Math.max(1, Math.round(wordCount)))
    : 4;
  const density = Math.min(1, Math.max(0, (words - 3) / 9));
  const density2 = Math.min(1, Math.max(0, (words - 6) / 6));
  const focusRatio = 0.47 - 0.08 * density;
  return {
    display: Math.min(520, Math.max(110, viewportHeight * focusRatio)),
    // K2.8.2: supporting lyric text +40% (0.048 -> 0.0672 of the short axis) and
    // its floor 18 -> 25px, because a GUI review showed the words around the
    // focal one were still too small to read. `density2` holds that size for
    // phrases up to six words, then tapers back to the K2.8.1 value by twelve
    // words: the densest stacked layouts (SHAFT, ECHO, WINDOW_CUT, LEDGER) sit
    // on their vertical budget, and their support text was already the largest.
    // The display role above is untouched by K2.8.2.
    support: Math.max(25, Math.min(64, unit * (0.0672 - 0.0072 * density2))),
    label: Math.max(12, Math.min(18, unit * 0.02)),
    whisper: Math.max(20, Math.min(42, unit * 0.0476)),
    echo: Math.min(400, Math.max(84, viewportHeight * 0.36)),
  };
}

export function resolveTypeStyle(
  role: TypographyRole,
  theme: KineticTheme,
): TypeStyle {
  switch (role) {
    case "display":
      return {
        role,
        family: DISPLAY_FONT_FAMILY,
        weight: 900,
        fill: theme.text,
        stroke: null,
        strokeWidthEm: 0,
        opacity: 1,
        letterSpacingEm: -0.025,
        uppercase: true,
      };
    case "accent":
      return {
        role,
        family: DISPLAY_FONT_FAMILY,
        weight: 900,
        fill: theme.accentText ?? theme.accent,
        stroke: null,
        strokeWidthEm: 0,
        opacity: 1,
        letterSpacingEm: -0.02,
        uppercase: true,
      };
    case "support":
      return {
        role,
        family: DISPLAY_FONT_FAMILY,
        weight: 600,
        fill: theme.mutedText,
        stroke: null,
        strokeWidthEm: 0,
        opacity: 0.9,
        letterSpacingEm: 0.006,
        uppercase: false,
      };
    case "whisper":
      return {
        role,
        family: DISPLAY_FONT_FAMILY,
        weight: 500,
        fill: theme.mutedText,
        stroke: null,
        strokeWidthEm: 0,
        opacity: 0.58,
        letterSpacingEm: 0.16,
        uppercase: true,
      };
    case "label":
      return {
        role,
        family: LABEL_FONT_FAMILY,
        weight: 600,
        fill: theme.accentText ?? theme.accent,
        stroke: null,
        strokeWidthEm: 0,
        opacity: 0.72,
        letterSpacingEm: 0.14,
        uppercase: true,
      };
    case "echo":
      return {
        role,
        family: DISPLAY_FONT_FAMILY,
        weight: 800,
        fill: null,
        stroke: theme.text,
        strokeWidthEm: 0.018,
        opacity: 0.24,
        letterSpacingEm: -0.01,
        uppercase: true,
      };
    default:
      return resolveTypeStyle("support", theme);
  }
}

export function rolePriority(role: TypographyRole): number {
  switch (role) {
    case "display":
      return 100;
    case "accent":
      return 95;
    case "support":
      return 60;
    case "label":
      return 50;
    case "whisper":
      return 30;
    case "echo":
      return 10;
    default:
      return 0;
  }
}

export function roleZIndex(role: TypographyRole): number {
  return rolePriority(role);
}
