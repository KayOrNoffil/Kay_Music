// D3 — Theme engine: single source of truth for DOM attributes + CSS tokens.
// React state owns the settings; this module synchronizes the DOM in one place.

import {
  deriveAccentTokens,
  getAccentPreset,
  resolveAccentColor,
  type AppearanceSettings,
} from "./appearance.ts";

export const THEME_COLOR_META: Record<"dark" | "light", string> = {
  dark: "#07050D",
  light: "#F3F1F7",
};

export interface AppearanceRootStyle {
  setProperty(name: string, value: string): void;
  colorScheme?: string;
}

export interface AppearanceDocumentLike {
  documentElement: {
    dataset: Record<string, string | undefined>;
    style: AppearanceRootStyle;
  };
  querySelector?(selector: string): {
    setAttribute(name: string, value: string): void;
  } | null;
}

/** Apply appearance settings to document attributes, color-scheme and accent CSS vars. */
export function applyAppearanceToDocument(
  settings: AppearanceSettings,
  doc: AppearanceDocumentLike | null = typeof document !== "undefined"
    ? (document as unknown as AppearanceDocumentLike)
    : null,
): void {
  if (!doc) {
    return;
  }
  const root = doc.documentElement;
  root.dataset.theme = settings.theme;
  root.dataset.density = settings.density;

  let presetDeep: string | undefined;
  if (settings.accent.type === "preset") {
    root.dataset.accentPreset = settings.accent.preset;
    root.dataset.accentType = "preset";
    presetDeep = getAccentPreset(settings.accent.preset).deep;
  } else {
    delete root.dataset.accentPreset;
    root.dataset.accentType = "custom";
  }

  const tokens = deriveAccentTokens(resolveAccentColor(settings), settings.theme, presetDeep);
  for (const [name, value] of Object.entries(tokens)) {
    root.style.setProperty(name, value);
  }

  root.style.colorScheme = settings.theme;

  const meta = doc.querySelector?.('meta[name="theme-color"]');
  meta?.setAttribute("content", THEME_COLOR_META[settings.theme]);
}
