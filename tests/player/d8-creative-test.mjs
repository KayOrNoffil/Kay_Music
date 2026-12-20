// D8 — Creative Mode settings, presets, palette resolution and DOM tokens.

import assert from "node:assert/strict";
import { test } from "node:test";

import {
  CREATIVE_OVERRIDE_VARS,
  CREATIVE_PRESETS,
  DEFAULT_CREATIVE_SETTINGS,
  applyCreativeToDocument,
  createDefaultCreativeSettings,
  resolveCreativePrimary,
  resolveCreativeVisuals,
  sanitizeCreativeSettings,
  selectCreativePreset,
} from "../../src/ui/creative/creative-settings.ts";
import {
  loadCreativeSettings,
  saveCreativeSettings,
} from "../../src/ui/creative/creative-storage.ts";
import {
  deriveFallbackAlbumPalette,
  extractPaletteFromImageData,
  loadAlbumPaletteFromUrl,
} from "../../src/ui/creative/album-palette.ts";
import {
  SCENE_CATALOG,
  sceneCatalogEntry,
  sceneIdsCovered,
} from "../../src/kinetic/scene-catalog.ts";
import { SHOT_IDS } from "../../src/kinetic/shot-types.ts";
import { createDefaultAppearance } from "../../src/ui/appearance.ts";

function memoryStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    getItem: (key) => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => map.set(key, String(value)),
    dump: () => Object.fromEntries(map.entries()),
  };
}

function mockDocument() {
  const props = new Map();
  const dataset = {};
  return {
    documentElement: {
      dataset,
      style: {
        setProperty: (name, value) => props.set(name, value),
        removeProperty: (name) => props.delete(name),
      },
    },
    props,
    dataset,
  };
}

test("1. default Creative settings are safe and separate from appearance", () => {
  const defaults = createDefaultCreativeSettings();
  assert.equal(defaults.schemaVersion, 1);
  assert.equal(defaults.mode, "everyday");
  assert.equal(defaults.lastEverydayView, "player");
  assert.equal(defaults.preset, "kay-original");
  assert.equal(defaults.palette, "preset");
  assert.equal(defaults.scenePin, null);
  assert.equal(defaults.workspaceCollapsed, false);
  assert.equal(defaults.reduceMotion, false);
  assert.equal(defaults.atmosphere, 1);
  assert.equal(defaults.wordGlow, 1);
  assert.equal("theme" in defaults, false);
  assert.equal("accent" in defaults, false);
});

test("2. sanitize rejects broken schema and clamps invalid values", () => {
  assert.deepEqual(
    sanitizeCreativeSettings(null),
    createDefaultCreativeSettings(),
  );
  assert.deepEqual(
    sanitizeCreativeSettings({ schemaVersion: 99, mode: "creative" }),
    createDefaultCreativeSettings(),
  );
  const sanitized = sanitizeCreativeSettings({
    schemaVersion: 1,
    mode: "nope",
    lastEverydayView: "kinetic",
    preset: "unknown",
    palette: "auto",
    manualColor: "not-a-color",
    pinnedColor: "abc",
    atmosphere: 99,
    wordGlow: -5,
    reduceMotion: "yes",
    scenePin: "NOT_A_SCENE",
    workspaceCollapsed: "yes",
  });
  assert.equal(sanitized.mode, "everyday");
  assert.equal(sanitized.lastEverydayView, "player");
  assert.equal(sanitized.preset, "kay-original");
  assert.equal(sanitized.palette, "preset");
  assert.equal(sanitized.manualColor, "#A78BFA");
  assert.equal(sanitized.pinnedColor, "#AABBCC");
  assert.equal(sanitized.atmosphere, 1.6);
  assert.equal(sanitized.wordGlow, 0);
  assert.equal(sanitized.reduceMotion, false);
  assert.equal(sanitized.scenePin, null);
  assert.equal(sanitized.workspaceCollapsed, false);
});

test("3. Creative storage round-trips and survives corrupt data", () => {
  const storage = memoryStorage();
  const next = sanitizeCreativeSettings({
    ...DEFAULT_CREATIVE_SETTINGS,
    mode: "creative",
    lastEverydayView: "library",
    preset: "aurora",
    palette: "manual",
    manualColor: "#12abef",
    atmosphere: 1.25,
    wordGlow: 1.4,
    reduceMotion: true,
    scenePin: "QUOTE",
    workspaceCollapsed: true,
  });
  assert.equal(saveCreativeSettings(next, storage), true);
  const loaded = loadCreativeSettings(storage);
  assert.equal(loaded.mode, "creative");
  assert.equal(loaded.lastEverydayView, "library");
  assert.equal(loaded.preset, "aurora");
  assert.equal(loaded.palette, "manual");
  assert.equal(loaded.manualColor, "#12ABEF");
  assert.equal(loaded.atmosphere, 1.25);
  assert.equal(loaded.wordGlow, 1.4);
  assert.equal(loaded.reduceMotion, true);
  assert.equal(loaded.scenePin, "QUOTE");
  assert.equal(loaded.workspaceCollapsed, true);

  const broken = memoryStorage({ kay_creative_v1: "{broken" });
  assert.deepEqual(
    loadCreativeSettings(broken),
    createDefaultCreativeSettings(),
  );
  assert.equal(saveCreativeSettings(next, null), false);
});

test("4. every preset resolves a distinct visual identity", () => {
  const ids = CREATIVE_PRESETS.map((preset) => preset.id);
  assert.deepEqual(ids, [
    "kay-original",
    "midnight",
    "aurora",
    "minimal",
    "album-colors",
  ]);
  const albumSample = {
    primary: "#FF7A18",
    secondary: "#18B6FF",
    source: "artwork",
  };
  const visuals = CREATIVE_PRESETS.map((preset) =>
    resolveCreativeVisuals(
      {
        ...DEFAULT_CREATIVE_SETTINGS,
        preset: preset.id,
        palette: preset.id === "album-colors" ? "album" : "preset",
      },
      "dark",
      albumSample,
    ),
  );
  assert.equal(new Set(visuals.map((v) => v.primary)).size, 5);
  // Fixed presets override the canvas background; KAY Original follows themes.
  assert.equal(
    visuals[0].cssVars["--visual-bg-top"],
    undefined,
    "KAY Original uses the app theme backdrop",
  );
  assert.ok(visuals[1].cssVars["--visual-bg-top"]);
  assert.ok(visuals[2].cssVars["--visual-bg-top"]);
  assert.notEqual(
    visuals[1].cssVars["--visual-kinetic-background"],
    visuals[2].cssVars["--visual-kinetic-background"],
  );
  assert.ok(
    Number(visuals[2].cssVars["--visual-kinetic-word-glow-scale"]) >
      Number(visuals[3].cssVars["--visual-kinetic-word-glow-scale"]),
    "Aurora glow is stronger than Minimal",
  );
  assert.ok(
    Number(visuals[1].cssVars["--visual-kinetic-light-core-alpha"]) <
      Number(visuals[2].cssVars["--visual-kinetic-light-core-alpha"]),
  );
  // Light everyday theme with fixed dark presets still produces light text.
  const lightMidnight = resolveCreativeVisuals(
    { ...DEFAULT_CREATIVE_SETTINGS, preset: "midnight" },
    "light",
    null,
  );
  assert.equal(lightMidnight.darkCanvas, true);
  assert.equal(lightMidnight.cssVars["--visual-kinetic-text"], "#EEF4FF");
  assert.ok(lightMidnight.cssVars["--color-accent-strong"]);
});

test("5. palette resolution covers preset, manual, pinned and album fallback", () => {
  const base = { ...DEFAULT_CREATIVE_SETTINGS, preset: "kay-original" };
  const preset = resolveCreativePrimary(base, "dark", null);
  assert.equal(preset.primary, "#A78BFA");
  assert.equal(preset.source, "preset");

  const manual = resolveCreativePrimary(
    { ...base, palette: "manual", manualColor: "#123456" },
    "dark",
    null,
  );
  assert.equal(manual.primary, "#123456");
  assert.equal(manual.source, "manual");

  const pinned = resolveCreativePrimary(
    { ...base, palette: "manual", manualColor: "#123456", pinnedColor: "#ABCDEF" },
    "dark",
    { primary: "#FF0000", secondary: "#00FF00", source: "artwork" },
  );
  assert.equal(pinned.primary, "#ABCDEF");
  assert.equal(pinned.source, "pinned");

  const album = resolveCreativePrimary(
    { ...base, palette: "album" },
    "dark",
    { primary: "#FF5500", secondary: "#00AAFF", source: "artwork" },
  );
  assert.equal(album.primary, "#FF5500");
  assert.equal(album.source, "album");

  const fallback = resolveCreativePrimary(
    { ...base, palette: "album" },
    "dark",
    { primary: "#FF5500", secondary: "#00AAFF", source: "fallback" },
  );
  assert.equal(fallback.source, "fallback");

  // No album palette at all still returns a valid fallback/preset color.
  const noPalette = resolveCreativePrimary({ ...base, palette: "album" }, "dark", null);
  assert.match(noPalette.primary, /^#[0-9A-F]{6}$/);
  assert.equal(noPalette.source, "fallback");
});

test("6. selecting a preset updates palette mode without clobbering manual", () => {
  const base = { ...DEFAULT_CREATIVE_SETTINGS, palette: "album" };
  const midnight = selectCreativePreset(base, "midnight");
  assert.equal(midnight.preset, "midnight");
  assert.equal(midnight.palette, "preset");

  const album = selectCreativePreset(midnight, "album-colors");
  assert.equal(album.palette, "album");

  const manual = selectCreativePreset(
    { ...base, palette: "manual", manualColor: "#112233" },
    "aurora",
  );
  assert.equal(manual.palette, "manual");
  assert.equal(manual.manualColor, "#112233");
});

test("7. album palette extraction is deterministic and has safe fallbacks", () => {
  const a = deriveFallbackAlbumPalette("Graduation|Kanye West|Stronger");
  const b = deriveFallbackAlbumPalette("Graduation|Kanye West|Stronger");
  const c = deriveFallbackAlbumPalette("Other Album|Artist|Track");
  assert.deepEqual(a, b);
  assert.notEqual(a.primary, c.primary);
  assert.match(a.primary, /^#[0-9A-F]{6}$/);
  assert.equal(a.source, "fallback");
  assert.equal(deriveFallbackAlbumPalette("").source, "fallback");

  // Solid red-ish 2x2 image with opaque pixels.
  const pixels = new Uint8ClampedArray(16);
  for (let i = 0; i < 4; i += 1) {
    pixels[i * 4] = 230;
    pixels[i * 4 + 1] = 30;
    pixels[i * 4 + 2] = 40;
    pixels[i * 4 + 3] = 255;
  }
  const extracted = extractPaletteFromImageData({ data: pixels, width: 2, height: 2 });
  assert.ok(extracted);
  assert.equal(extracted.source, "artwork");
  assert.match(extracted.primary, /^#[0-9A-F]{6}$/);
  assert.match(extracted.secondary, /^#[0-9A-F]{6}$/);
  assert.equal(
    extractPaletteFromImageData({ data: new Uint8ClampedArray(16), width: 2, height: 2 }),
    null,
    "fully transparent image returns null",
  );
  assert.equal(extractPaletteFromImageData({ data: [], width: 0, height: 0 }), null);

  // Without a DOM/URL the async loader resolves to the fallback.
  return loadAlbumPaletteFromUrl(null, "seed").then((palette) => {
    assert.deepEqual(palette, deriveFallbackAlbumPalette("seed"));
  });
});

test("8. applyCreativeToDocument sets tokens, dock vars and clears on exit", () => {
  const appearance = createDefaultAppearance();
  const doc = mockDocument();
  const settings = {
    ...DEFAULT_CREATIVE_SETTINGS,
    preset: "midnight",
    palette: "manual",
    manualColor: "#33CCFF",
  };
  const visuals = applyCreativeToDocument(settings, true, appearance, null, doc);
  assert.ok(visuals);
  assert.equal(doc.dataset.creativePreset, "midnight");
  assert.equal(doc.dataset.creativePalette, "manual");
  assert.equal(doc.dataset.creativeColor, "#33CCFF");
  assert.equal(doc.props.get("--color-accent"), "#33CCFF");
  assert.equal(doc.props.get("--visual-kinetic-background"), "#030711");
  assert.ok(doc.props.get("--creative-dock-bg"));
  assert.ok(doc.props.get("--creative-panel-bg"));
  for (const name of CREATIVE_OVERRIDE_VARS) {
    if (name.startsWith("--color-accent")) {
      assert.ok(doc.props.has(name), `${name} must be applied`);
    }
  }

  const cleared = applyCreativeToDocument(settings, false, appearance, null, doc);
  assert.equal(cleared, null);
  assert.equal(doc.dataset.creativePreset, undefined);
  assert.equal(doc.dataset.creativePalette, undefined);
  assert.equal(doc.dataset.creativeSource, undefined);
  // Appearance tokens are restored and all creative-only overrides removed.
  assert.equal(doc.props.has("--visual-kinetic-background"), false);
  assert.equal(doc.props.has("--creative-panel-bg"), false);
  assert.equal(doc.props.get("--color-accent"), "#A78BFA");
  assert.equal(doc.props.get("--visual-bg-top"), undefined);
});

test("9. scene catalog covers every authored KINETIC scene", () => {
  assert.equal(sceneIdsCovered(), true);
  assert.equal(SCENE_CATALOG.length, SHOT_IDS.length);
  assert.deepEqual(SCENE_CATALOG.map((entry) => entry.id), [...SHOT_IDS]);
  const names = new Set(SCENE_CATALOG.map((entry) => entry.name));
  assert.equal(names.size, SHOT_IDS.length);
  for (const id of SHOT_IDS) {
    const entry = sceneCatalogEntry(id);
    assert.equal(entry.id, id);
    assert.ok(entry.name.length > 0);
    assert.ok(entry.description.length > 10);
  }
});
