// D3.2 — Adapter from the CSS theme tokens to the Canvas / KINETIC renderers.
// themes.css remains the single source of truth: this module only reads the
// semantic/visual custom properties for the active [data-theme] and accent and
// maps them to the typed palettes consumed by KayVisualizer and KINETIC.

import {
  DEFAULT_KINETIC_THEME,
  type KineticTheme,
} from "../kinetic/kinetic-types.ts";

export interface CanvasTheme {
  bgTop: string;
  bgMid: string;
  bgBottom: string;
  glow1: string;
  glow2: string;
  glow3: string;
  vignetteMid: string;
  vignetteEdge: string;
  particle: string;
  gridPrimary: string;
  gridSecondary: string;
  ring: string;
  core: string;
  coreRing: string;
  wave: string;
  lyricsGridPrimary: string;
  lyricsGridSecondary: string;
  lyricsArc: string;
  lyricsStatusIdle: string;
  lyricsStatusSearching: string;
  lyricsStatusFound: string;
  lyricsStatusNotFound: string;
  lyricsStatusInstrumental: string;
  lyricsStatusOffline: string;
  lyricsStatusError: string;
}

export interface VisualTheme {
  canvas: CanvasTheme;
  kinetic: KineticTheme;
}

/** Fallback palette used only when no CSS environment is available (tests/SSR). */
export const DEFAULT_CANVAS_THEME: CanvasTheme = {
  bgTop: "#07050d",
  bgMid: "#0d0819",
  bgBottom: "#040308",
  glow1: "rgba(167, 139, 250, 0.3)",
  glow2: "rgba(139, 92, 246, 0.16)",
  glow3: "rgba(56, 189, 248, 0.06)",
  vignetteMid: "rgba(0, 0, 0, 0.08)",
  vignetteEdge: "rgba(0, 0, 0, 0.72)",
  particle: "rgba(216, 204, 255, 0.8)",
  gridPrimary: "rgba(125, 211, 252, 0.9)",
  gridSecondary: "rgba(196, 181, 253, 0.9)",
  ring: "rgba(216, 204, 255, 0.8)",
  core: "rgba(20, 12, 38, 0.92)",
  coreRing: "rgba(237, 233, 254, 0.8)",
  wave: "rgba(216, 204, 255, 0.85)",
  lyricsGridPrimary: "rgba(125, 211, 252, 0.7)",
  lyricsGridSecondary: "rgba(196, 181, 253, 0.7)",
  lyricsArc: "rgba(216, 204, 255, 0.8)",
  lyricsStatusIdle: "rgba(240, 171, 252, 0.8)",
  lyricsStatusSearching: "rgba(251, 191, 36, 0.82)",
  lyricsStatusFound: "rgba(134, 239, 172, 0.82)",
  lyricsStatusNotFound: "rgba(248, 113, 113, 0.82)",
  lyricsStatusInstrumental: "rgba(251, 146, 60, 0.82)",
  lyricsStatusOffline: "rgba(148, 163, 184, 0.72)",
  lyricsStatusError: "rgba(248, 113, 113, 0.9)",
};

const CANVAS_VARS: Record<keyof CanvasTheme, string> = {
  bgTop: "--visual-bg-top",
  bgMid: "--visual-bg-mid",
  bgBottom: "--visual-bg-bottom",
  glow1: "--visual-glow-1",
  glow2: "--visual-glow-2",
  glow3: "--visual-glow-3",
  vignetteMid: "--visual-vignette-mid",
  vignetteEdge: "--visual-vignette-edge",
  particle: "--visual-particle",
  gridPrimary: "--visual-grid-primary",
  gridSecondary: "--visual-grid-secondary",
  ring: "--visual-ring",
  core: "--visual-core",
  coreRing: "--visual-core-ring",
  wave: "--visual-wave",
  lyricsGridPrimary: "--visual-lyrics-grid-primary",
  lyricsGridSecondary: "--visual-lyrics-grid-secondary",
  lyricsArc: "--visual-lyrics-arc",
  lyricsStatusIdle: "--visual-lyrics-status-idle",
  lyricsStatusSearching: "--visual-lyrics-status-searching",
  lyricsStatusFound: "--visual-lyrics-status-found",
  lyricsStatusNotFound: "--visual-lyrics-status-not-found",
  lyricsStatusInstrumental: "--visual-lyrics-status-instrumental",
  lyricsStatusOffline: "--visual-lyrics-status-offline",
  lyricsStatusError: "--visual-lyrics-status-error",
};

function readResolved(
  name: string,
  readVar: (name: string) => string,
  seen: Set<string> = new Set(),
): string {
  if (seen.has(name)) {
    return "";
  }
  seen.add(name);
  const raw = (readVar(name) ?? "").trim();
  if (!raw) {
    return "";
  }
  const match = /^var\(\s*(--[a-zA-Z0-9-]+)\s*(?:,\s*([\s\S]+))?\)$/.exec(raw);
  if (!match) {
    return raw;
  }
  const resolved = readResolved(match[1], readVar, seen);
  if (resolved) {
    return resolved;
  }
  return (match[2] ?? "").trim();
}

function readNumber(
  name: string,
  fallback: number,
  readVar: (name: string) => string,
): number {
  const raw = readResolved(name, readVar);
  const parsed = Number.parseFloat(raw);
  return Number.isFinite(parsed) ? parsed : fallback;
}

/** Pure adapter: build typed palettes from any CSS-variable reader. */
export function buildVisualTheme(
  readVar: (name: string) => string,
): VisualTheme {
  const pick = (name: string, fallback: string): string => {
    const value = readResolved(name, readVar);
    return value || fallback;
  };

  const canvas = {} as CanvasTheme;
  for (const [field, cssVar] of Object.entries(CANVAS_VARS) as [
    keyof CanvasTheme,
    string,
  ][]) {
    canvas[field] = pick(cssVar, DEFAULT_CANVAS_THEME[field]);
  }

  const kinetic: KineticTheme = {
    accent: pick("--visual-kinetic-tint", DEFAULT_KINETIC_THEME.accent),
    accentText: pick(
      "--visual-kinetic-accent-text",
      pick("--visual-kinetic-tint", DEFAULT_KINETIC_THEME.accent),
    ),
    background: pick(
      "--visual-kinetic-background",
      DEFAULT_KINETIC_THEME.background,
    ),
    surface: pick("--visual-kinetic-surface", DEFAULT_KINETIC_THEME.surface),
    backgroundBottom: pick(
      "--visual-kinetic-background-bottom",
      DEFAULT_KINETIC_THEME.backgroundBottom ?? "#040308",
    ),
    text: pick("--visual-kinetic-text", DEFAULT_KINETIC_THEME.text),
    mutedText: pick(
      "--visual-kinetic-muted-text",
      DEFAULT_KINETIC_THEME.mutedText,
    ),
    glow: pick("--visual-kinetic-glow", DEFAULT_KINETIC_THEME.glow),
    vignetteMid: pick(
      "--visual-kinetic-vignette-mid",
      DEFAULT_KINETIC_THEME.vignetteMid ?? "rgba(0,0,0,0.12)",
    ),
    vignetteEdge: pick(
      "--visual-kinetic-vignette-edge",
      DEFAULT_KINETIC_THEME.vignetteEdge ?? "rgba(0,0,0,0.68)",
    ),
    phraseShadowCore: pick(
      "--visual-kinetic-phrase-shadow-core",
      DEFAULT_KINETIC_THEME.phraseShadowCore ?? "rgba(0,0,0,0.30)",
    ),
    phraseShadowMid: pick(
      "--visual-kinetic-phrase-shadow-mid",
      DEFAULT_KINETIC_THEME.phraseShadowMid ?? "rgba(0,0,0,0.12)",
    ),
    lightComposite: pick(
      "--visual-kinetic-light-composite",
      DEFAULT_KINETIC_THEME.lightComposite ?? "screen",
    ),
    glowComposite: pick(
      "--visual-kinetic-glow-composite",
      DEFAULT_KINETIC_THEME.glowComposite ?? "screen",
    ),
    lightCoreAlpha: readNumber(
      "--visual-kinetic-light-core-alpha",
      DEFAULT_KINETIC_THEME.lightCoreAlpha ?? 0.26,
      readVar,
    ),
    lightMidAlpha: readNumber(
      "--visual-kinetic-light-mid-alpha",
      DEFAULT_KINETIC_THEME.lightMidAlpha ?? 0.11,
      readVar,
    ),
    wordGlowScale: readNumber(
      "--visual-kinetic-word-glow-scale",
      DEFAULT_KINETIC_THEME.wordGlowScale ?? 1,
      readVar,
    ),
  };

  return { canvas, kinetic };
}

export interface VisualThemeDocumentLike {
  documentElement: unknown;
}

/** Read the active theme tokens from the DOM (after applyAppearanceToDocument). */
export function readVisualThemeFromDocument(
  doc: VisualThemeDocumentLike | null =
    typeof document !== "undefined"
      ? (document as unknown as VisualThemeDocumentLike)
      : null,
): VisualTheme {
  if (!doc || typeof getComputedStyle !== "function") {
    return buildVisualTheme(() => "");
  }
  const style = getComputedStyle(doc.documentElement as Element);
  return buildVisualTheme((name) => style.getPropertyValue(name));
}
