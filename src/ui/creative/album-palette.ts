// D8 — Album color extraction for the Album Colors palette.
// Artwork sampling is best-effort: some WebViews taint canvases when pixels
// come from the asset protocol, so a deterministic fallback derived from the
// album/track seed always exists and never throws.

export type AlbumPaletteSource = "artwork" | "fallback";

export interface AlbumPalette {
  primary: string;
  secondary: string;
  source: AlbumPaletteSource;
}

const FALLBACK_PRIMARY = "#A78BFA";
const FALLBACK_SECONDARY = "#38BDF8";

function hashSeed(seed: string): number {
  let hash = 2166136261;
  for (let index = 0; index < seed.length; index += 1) {
    hash = Math.imul(hash ^ seed.charCodeAt(index), 16777619);
  }
  return hash >>> 0;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function hslToHex(h: number, s: number, l: number): string {
  const hue = ((h % 360) + 360) % 360;
  const sat = clamp(s, 0, 1);
  const light = clamp(l, 0, 1);
  const c = (1 - Math.abs(2 * light - 1)) * sat;
  const x = c * (1 - Math.abs(((hue / 60) % 2) - 1));
  const m = light - c / 2;
  let r = 0;
  let g = 0;
  let b = 0;
  if (hue < 60) {
    r = c;
    g = x;
  } else if (hue < 120) {
    r = x;
    g = c;
  } else if (hue < 180) {
    g = c;
    b = x;
  } else if (hue < 240) {
    g = x;
    b = c;
  } else if (hue < 300) {
    r = x;
    b = c;
  } else {
    r = c;
    b = x;
  }
  const toHex = (value: number): string =>
    Math.round((value + m) * 255)
      .toString(16)
      .padStart(2, "0")
      .toUpperCase();
  return `#${toHex(r)}${toHex(g)}${toHex(b)}`;
}

function rgbToHsl(r: number, g: number, b: number): {
  h: number;
  s: number;
  l: number;
} {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const l = (max + min) / 2;
  const delta = max - min;
  if (delta === 0) {
    return { h: 0, s: 0, l };
  }
  const s = delta / (1 - Math.abs(2 * l - 1));
  let h = 0;
  if (max === rn) {
    h = ((gn - bn) / delta) % 6;
  } else if (max === gn) {
    h = (bn - rn) / delta + 2;
  } else {
    h = (rn - gn) / delta + 4;
  }
  h *= 60;
  if (h < 0) {
    h += 360;
  }
  return { h, s, l };
}

/** Deterministic safe palette fallback for any album/track seed. */
export function deriveFallbackAlbumPalette(seed: string): AlbumPalette {
  const normalized = (seed ?? "").trim().toLowerCase();
  if (!normalized) {
    return {
      primary: FALLBACK_PRIMARY,
      secondary: FALLBACK_SECONDARY,
      source: "fallback",
    };
  }
  const hash = hashSeed(normalized);
  const hue = hash % 360;
  const saturation = 0.52 + ((hash >>> 8) % 24) / 100;
  const lightness = 0.56 + ((hash >>> 16) % 14) / 100;
  const secondaryHue = (hue + 42 + ((hash >>> 24) % 40)) % 360;
  return {
    primary: hslToHex(hue, saturation, lightness),
    secondary: hslToHex(secondaryHue, saturation * 0.9, 0.6),
    source: "fallback",
  };
}

export interface RgbaImageLike {
  data: ArrayLike<number>;
  width: number;
  height: number;
}

interface ColorBucket {
  weight: number;
  r: number;
  g: number;
  b: number;
  hue: number;
  sat: number;
  light: number;
}

/**
 * Pure dominant-palette extraction from RGBA pixels. Returns null when the
 * image does not contain enough usable pixels (fully transparent/broken).
 */
export function extractPaletteFromImageData(
  image: RgbaImageLike,
): AlbumPalette | null {
  const { data, width, height } = image;
  if (
    !Number.isFinite(width) ||
    !Number.isFinite(height) ||
    width <= 0 ||
    height <= 0 ||
    data.length < width * height * 4
  ) {
    return null;
  }
  const buckets = new Map<string, ColorBucket>();
  const step = Math.max(1, Math.floor((width * height) / 4096));
  let totalWeight = 0;

  for (let pixel = 0; pixel < width * height; pixel += step) {
    const offset = pixel * 4;
    const r = data[offset];
    const g = data[offset + 1];
    const b = data[offset + 2];
    const a = data[offset + 3];
    if (a < 128) {
      continue;
    }
    const { h, s, l } = rgbToHsl(r, g, b);
    if (l < 0.04 || l > 0.96) {
      continue;
    }
    const hueBucket = s < 0.12 ? "neutral" : String(Math.floor(h / 30) % 12);
    // Prefer saturated mid-tone pixels, but neutral artwork still contributes.
    const weight = (0.15 + s * 1.4) * (1 - Math.abs(l - 0.55) * 1.25);
    if (weight <= 0) {
      continue;
    }
    totalWeight += weight;
    const existing = buckets.get(hueBucket);
    if (existing) {
      existing.weight += weight;
      existing.r += r * weight;
      existing.g += g * weight;
      existing.b += b * weight;
      existing.hue += h * weight;
      existing.sat += s * weight;
      existing.light += l * weight;
    } else {
      buckets.set(hueBucket, {
        weight,
        r: r * weight,
        g: g * weight,
        b: b * weight,
        hue: h * weight,
        sat: s * weight,
        light: l * weight,
      });
    }
  }

  if (totalWeight <= 0 || buckets.size === 0) {
    return null;
  }

  const sorted = Array.from(buckets.values()).sort(
    (a, b) => b.weight - a.weight,
  );
  const summarize = (
    bucket: ColorBucket,
    minSat: number,
    lightRange: [number, number],
  ): { hex: string; hue: number } => {
    const r = bucket.r / bucket.weight;
    const g = bucket.g / bucket.weight;
    const b = bucket.b / bucket.weight;
    const hsl = rgbToHsl(r, g, b);
    const sat = hsl.s < minSat ? minSat : Math.min(0.92, Math.max(hsl.s, minSat));
    const light = clamp(
      hsl.l,
      lightRange[0],
      lightRange[1],
    );
    return { hex: hslToHex(hsl.h, sat, light), hue: hsl.h };
  };

  const primarySummary = summarize(sorted[0], 0.42, [0.5, 0.68]);
  let secondaryHex: string;
  if (sorted.length > 1) {
    secondaryHex = summarize(sorted[1], 0.34, [0.5, 0.7]).hex;
  } else {
    secondaryHex = hslToHex(primarySummary.hue + 48, 0.55, 0.6);
  }

  return {
    primary: primarySummary.hex,
    secondary: secondaryHex,
    source: "artwork",
  };
}

/** Best-effort artwork sampling; always resolves with a fallback palette. */
export function loadAlbumPaletteFromUrl(
  url: string | null | undefined,
  seed: string,
  timeoutMs = 2500,
): Promise<AlbumPalette> {
  const fallback = deriveFallbackAlbumPalette(seed);
  if (!url || typeof window === "undefined" || typeof Image === "undefined") {
    return Promise.resolve(fallback);
  }
  return new Promise<AlbumPalette>((resolve) => {
    let settled = false;
    const timer = setTimeout(() => finish(fallback), Math.max(200, timeoutMs));
    const finish = (palette: AlbumPalette): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(palette);
    };
    try {
      const img = new Image();
      img.decoding = "async";
      // Data/blob URLs are same-origin; setting crossOrigin can make Chromium
      // reject them. Remote asset URLs still request CORS so pixel reads work
      // when the protocol allows it (otherwise the catch below falls back).
      if (!url.startsWith("data:") && !url.startsWith("blob:")) {
        img.crossOrigin = "anonymous";
      }
      img.onload = () => {
        try {
          const canvas = document.createElement("canvas");
          const size = 48;
          canvas.width = size;
          canvas.height = size;
          const ctx = canvas.getContext("2d", { willReadFrequently: true });
          if (!ctx) {
            finish(fallback);
            return;
          }
          ctx.drawImage(img, 0, 0, size, size);
          const imageData = ctx.getImageData(0, 0, size, size);
          const extracted = extractPaletteFromImageData({
            data: imageData.data,
            width: imageData.width,
            height: imageData.height,
          });
          finish(extracted ?? fallback);
        } catch {
          // Asset protocol / cross-origin canvas can be tainted: fall back.
          finish(fallback);
        }
      };
      img.onerror = () => finish(fallback);
      img.src = url;
    } catch {
      finish(fallback);
    }
  });
}
