// D3 — Appearance settings model, accent presets and color utilities.
// Pure logic (no DOM, no React) so defaults, validation, presets and token
// derivation are testable without a browser.

export const APPEARANCE_SCHEMA_VERSION = 1 as const;

export type ThemeName = "dark" | "light";
export type DensityName = "comfortable" | "compact";

export type AccentPresetId =
  | "kay-purple"
  | "blue"
  | "teal"
  | "green"
  | "amber"
  | "rose";

export interface AccentPreset {
  id: AccentPresetId;
  label: string;
  color: string;
  /** Deep tone used for gradient ends (dark theme baseline). */
  deep: string;
}

export const ACCENT_PRESETS: readonly AccentPreset[] = [
  { id: "kay-purple", label: "Фиолетовый KAY", color: "#A78BFA", deep: "#6D28D9" },
  { id: "blue", label: "Синий", color: "#60A5FA", deep: "#1D4ED8" },
  { id: "teal", label: "Бирюзовый", color: "#2DD4BF", deep: "#0F766E" },
  { id: "green", label: "Зелёный", color: "#4ADE80", deep: "#15803D" },
  { id: "amber", label: "Янтарный", color: "#FBBF24", deep: "#B45309" },
  { id: "rose", label: "Розовый", color: "#FB7185", deep: "#BE123C" },
];

export type AccentSetting =
  | { type: "preset"; preset: AccentPresetId }
  | { type: "custom"; color: string };

export interface AppearanceSettings {
  schemaVersion: typeof APPEARANCE_SCHEMA_VERSION;
  theme: ThemeName;
  accent: AccentSetting;
  density: DensityName;
}

export function createDefaultAppearance(): AppearanceSettings {
  return {
    schemaVersion: APPEARANCE_SCHEMA_VERSION,
    theme: "dark",
    accent: { type: "preset", preset: "kay-purple" },
    density: "comfortable",
  };
}

export const DEFAULT_APPEARANCE: AppearanceSettings = createDefaultAppearance();

export function isAccentPresetId(value: unknown): value is AccentPresetId {
  return (
    typeof value === "string" &&
    ACCENT_PRESETS.some((preset) => preset.id === value)
  );
}

export function getAccentPreset(id: AccentPresetId): AccentPreset {
  return (
    ACCENT_PRESETS.find((preset) => preset.id === id) ?? ACCENT_PRESETS[0]
  );
}

/** Normalize a #RGB or #RRGGBB input to uppercase #RRGGBB, else null. */
export function normalizeAccentHex(input: unknown): string | null {
  if (typeof input !== "string") {
    return null;
  }
  const raw = input.trim();
  const match = /^#?([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/.exec(raw);
  if (!match) {
    return null;
  }
  const digits = match[1].toUpperCase();
  if (digits.length === 3) {
    return (
      "#" +
      digits
        .split("")
        .map((char) => char + char)
        .join("")
    );
  }
  return "#" + digits;
}

export function isValidAccentHex(input: unknown): boolean {
  return normalizeAccentHex(input) !== null;
}

export function resolveAccentColor(settings: AppearanceSettings): string {
  if (settings.accent.type === "custom") {
    return normalizeAccentHex(settings.accent.color) ?? "#A78BFA";
  }
  return getAccentPreset(settings.accent.preset).color;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Validate an unknown persisted document and return safe settings.
 * Schema mismatch or broken accent/theme/density values fall back to defaults.
 */
export function sanitizeAppearance(input: unknown): AppearanceSettings {
  if (!isRecord(input) || input.schemaVersion !== APPEARANCE_SCHEMA_VERSION) {
    return createDefaultAppearance();
  }

  const theme: ThemeName =
    input.theme === "light" ? "light" : "dark";
  const density: DensityName =
    input.density === "compact" ? "compact" : "comfortable";

  let accent: AccentSetting = { type: "preset", preset: "kay-purple" };
  if (isRecord(input.accent)) {
    if (
      input.accent.type === "preset" &&
      isAccentPresetId(input.accent.preset)
    ) {
      accent = { type: "preset", preset: input.accent.preset };
    } else if (input.accent.type === "custom") {
      const normalized = normalizeAccentHex(input.accent.color);
      if (normalized) {
        accent = { type: "custom", color: normalized };
      }
    }
  }

  return {
    schemaVersion: APPEARANCE_SCHEMA_VERSION,
    theme,
    density,
    accent,
  };
}

// ---------- Color utilities + accent token derivation ----------

export interface RgbColor {
  r: number;
  g: number;
  b: number;
}

export function hexToRgb(hex: string): RgbColor | null {
  const normalized = normalizeAccentHex(hex);
  if (!normalized) {
    return null;
  }
  const value = normalized.slice(1);
  return {
    r: parseInt(value.slice(0, 2), 16),
    g: parseInt(value.slice(2, 4), 16),
    b: parseInt(value.slice(4, 6), 16),
  };
}

export function rgbToHex({ r, g, b }: RgbColor): string {
  const toHex = (channel: number): string =>
    Math.min(255, Math.max(0, Math.round(channel)))
      .toString(16)
      .padStart(2, "0")
      .toUpperCase();
  return `#${toHex(r)}${toHex(g)}${toHex(b)}`;
}

export function mixHex(colorA: string, colorB: string, amount: number): string {
  const a = hexToRgb(colorA);
  const b = hexToRgb(colorB);
  if (!a || !b) {
    return normalizeAccentHex(colorA) ?? "#A78BFA";
  }
  const t = Math.min(1, Math.max(0, amount));
  return rgbToHex({
    r: a.r + (b.r - a.r) * t,
    g: a.g + (b.g - a.g) * t,
    b: a.b + (b.b - a.b) * t,
  });
}

function rgbaHex(hex: string, alpha: number): string {
  const rgb = hexToRgb(hex);
  if (!rgb) {
    return `rgba(167, 139, 250, ${alpha})`;
  }
  return `rgba(${rgb.r}, ${rgb.g}, ${rgb.b}, ${alpha})`;
}

export function relativeLuminance(hex: string): number {
  const rgb = hexToRgb(hex);
  if (!rgb) {
    return 0;
  }
  const channel = (value: number): number => {
    const s = value / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  };
  return (
    0.2126 * channel(rgb.r) +
    0.7152 * channel(rgb.g) +
    0.0722 * channel(rgb.b)
  );
}

export function contrastRatio(colorA: string, colorB: string): number {
  const lumA = relativeLuminance(colorA);
  const lumB = relativeLuminance(colorB);
  const lighter = Math.max(lumA, lumB);
  const darker = Math.min(lumA, lumB);
  return (lighter + 0.05) / (darker + 0.05);
}

/** Pick a readable foreground on top of the accent fill. */
export function pickAccentForeground(accentHex: string): string {
  const dark = "#0B0714";
  const light = "#FFFFFF";
  return contrastRatio(accentHex, dark) >= contrastRatio(accentHex, light)
    ? dark
    : light;
}

/** Darken a hex color until it reaches the requested contrast on a background. */
export function ensureContrast(
  colorHex: string,
  backgroundHex: string,
  targetRatio = 4.5,
): string {
  let current = normalizeAccentHex(colorHex) ?? "#A78BFA";
  for (let step = 0; step <= 20; step += 1) {
    if (contrastRatio(current, backgroundHex) >= targetRatio) {
      return current;
    }
    current = mixHex(current, "#000000", 0.06);
  }
  return current;
}

export type AccentTokenMap = { [name: string]: string };

/**
 * Derive all CSS accent variables for a color in the given theme.
 * Dark defaults match the D2 KAY palette for the purple preset; light theme
 * uses darker "strong" text tones so accent text stays readable on light
 * surfaces, and stronger translucent tints for subtle surfaces.
 */
export function deriveAccentTokens(
  colorHex: string,
  theme: ThemeName,
  presetDeep?: string,
): AccentTokenMap {
  const base = normalizeAccentHex(colorHex) ?? "#A78BFA";
  const isLight = theme === "light";

  const strongDark = mixHex(base, "#FFFFFF", 0.33);
  const strongLight = ensureContrast(base, "#FFFFFF", 5.0);

  const strong = isLight ? strongLight : strongDark;
  const hover = isLight
    ? ensureContrast(mixHex(strongLight, "#000000", 0.08), "#FFFFFF", 5.0)
    : strongDark;
  const deep = isLight
    ? (presetDeep ?? mixHex(strongLight, "#000000", 0.18))
    : (presetDeep ?? mixHex(base, "#000000", 0.35));

  return {
    "--color-accent": base,
    "--color-accent-hover": hover,
    "--color-accent-strong": strong,
    "--color-accent-deep": deep,
    "--color-accent-contrast": pickAccentForeground(base),
    "--color-accent-subtle": rgbaHex(base, isLight ? 0.12 : 0.08),
    "--color-accent-soft": rgbaHex(base, isLight ? 0.18 : 0.12),
    "--color-accent-muted": rgbaHex(base, isLight ? 0.24 : 0.14),
    "--color-accent-active": rgbaHex(base, isLight ? 0.32 : 0.2),
    "--color-accent-border": rgbaHex(base, isLight ? 0.55 : 0.28),
    "--color-accent-fill-1": rgbaHex(base, isLight ? 0.28 : 0.32),
    "--color-accent-fill-2": rgbaHex(deep, isLight ? 0.24 : 0.3),
    "--color-accent-glow": rgbaHex(base, isLight ? 0.3 : 0.55),
    "--color-accent-shadow": rgbaHex(base, isLight ? 0.18 : 0.26),
    "--color-accent-placeholder": rgbaHex(base, isLight ? 0.45 : 0.3),
    "--color-now-playing": isLight
      ? rgbaHex(strongLight, 0.95)
      : rgbaHex(base, 0.9),
  };
}
