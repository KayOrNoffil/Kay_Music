// KINETIC V2.0 Creative settings: option catalog, sanitizer, isolation and
// persistence. The catalog is compared with the reference iframe source so a
// control cannot claim to support a theme/layout the engine rejects.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import {
  KINETIC_V2_CAMERAS,
  KINETIC_V2_LAYOUTS,
  KINETIC_V2_TRANSITIONS,
  createDefaultKineticV2Settings,
  sanitizeKineticV2Settings,
} from "../../src/kinetic-v2/kinetic-v2-options.ts";
import {
  createDefaultCreativeSettings,
  sanitizeCreativeSettings,
} from "../../src/ui/creative/creative-settings.ts";
import {
  loadCreativeSettings,
  saveCreativeSettings,
} from "../../src/ui/creative/creative-storage.ts";

const engineSource = readFileSync(
  new URL("../../src/kinetic-v2/reference-engine.html", import.meta.url),
  "utf8",
);

function memoryStorage() {
  const map = new Map();
  return {
    getItem: (key) => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => map.set(key, String(value)),
  };
}

function engineCompositionKeys() {
  const start = engineSource.indexOf("const COMPS={");
  const end = engineSource.indexOf("};", start);
  assert.ok(start >= 0 && end > start, "COMPS block must exist");
  const body = engineSource.slice(start, end);
  return Array.from(body.matchAll(/([a-z0-9]+):comp[A-Z]/g), (match) => match[1]);
}

function engineThemeKeys() {
  const start = engineSource.indexOf("const THEMES={");
  const end = engineSource.indexOf("\n};", start);
  assert.ok(start >= 0 && end > start, "THEMES block must exist");
  const body = engineSource.slice(start, end);
  return Array.from(body.matchAll(/^  ([a-z]+):\{/gm), (match) => match[1]);
}

test("V2 defaults match the options previously hardcoded in the stage", () => {
  assert.deepEqual(createDefaultKineticV2Settings(), {
    transition: "mixed",
    layout: "auto",
    camera: "auto",
    chaos: 0.35,
    react: 0.65,
    carry: true,
    reduceMotion: false,
    winterEnabled: false,
    winterSnowfall: 0.6,
    winterAccumulation: 0.6,
    winterCameraSensitivity: 0.6,
    winterTreeVisible: true,
    winterLighting: 0.5,
  });
});

test("V2 option catalog matches engine keys and rejects the glitch theme", () => {
  const compositions = engineCompositionKeys();
  const themes = engineThemeKeys();

  assert.equal(compositions.length, 38);
  assert.equal(KINETIC_V2_LAYOUTS.length, 40, "auto + classic + 38 compositions");
  assert.deepEqual([...KINETIC_V2_LAYOUTS.slice(2)], compositions);

  assert.equal(themes.length, 23, "22 usable fixed transitions + glitch");
  assert.ok(themes.includes("glitch"));
  assert.equal(KINETIC_V2_TRANSITIONS[0], "mixed");
  assert.equal(KINETIC_V2_TRANSITIONS.length, 23, "mixed + 22 usable transitions");
  assert.deepEqual(
    [...KINETIC_V2_TRANSITIONS.slice(1)],
    themes.filter((theme) => theme !== "glitch"),
  );
  assert.equal(KINETIC_V2_TRANSITIONS.includes("glitch"), false);
  assert.match(engineSource, /if\(THEMES\[S\.theme\]&&S\.theme!=='glitch'\)/);

  assert.deepEqual(KINETIC_V2_CAMERAS, [
    "auto",
    "follow",
    "stream",
    "tiktok",
    "subtle",
    "off",
  ]);
  assert.match(engineSource, /S\.camMode='auto'/);
  assert.match(engineSource, /S\.camMode!=='off'/);
  assert.match(engineSource, /S\.camMode!=='auto'/);
  assert.match(engineSource, /'stream':'follow'/);
  assert.match(engineSource, /S\.camMode==='tiktok'/);
  assert.match(engineSource, /S\.camMode==='subtle'/);
});

test("V2 configure actually consumes every options our panel exposes", () => {
  for (const option of [
    "transition",
    "layout",
    "camera",
    "chaos",
    "react",
    "carry",
    "reduceMotion",
    "accent",
    "winterEnabled",
    "winterSnowfall",
    "winterAccumulation",
    "winterCameraSensitivity",
    "winterTreeVisible",
    "winterLighting",
  ]) {
    assert.match(
      engineSource,
      new RegExp(`\\bo\\.${option}\\b`),
      `configure must read ${option}`,
    );
  }
});

test("V2 winter options are opt-in, clamped and independently persistent", () => {
  const off = createDefaultKineticV2Settings();
  assert.equal(off.winterEnabled, false);

  const set = sanitizeKineticV2Settings({
    winterEnabled: true,
    winterSnowfall: 9,
    winterAccumulation: -4,
    winterCameraSensitivity: "high",
    winterTreeVisible: false,
    winterLighting: Number.NaN,
  });
  assert.equal(set.winterEnabled, true);
  assert.equal(set.winterSnowfall, 1);
  assert.equal(set.winterAccumulation, 0);
  assert.equal(set.winterCameraSensitivity, 0.6);
  assert.equal(set.winterTreeVisible, false);
  assert.equal(set.winterLighting, 0.5);

  const badEnabled = sanitizeKineticV2Settings({
    winterEnabled: "yes",
    winterTreeVisible: "no",
  });
  assert.equal(badEnabled.winterEnabled, false);
  assert.equal(badEnabled.winterTreeVisible, true);
});

test("V2 sanitizer clamps numbers and rejects unknown or glitch values", () => {
  assert.deepEqual(
    sanitizeKineticV2Settings({ transition: "glitch", layout: "nope" }),
    {
      ...createDefaultKineticV2Settings(),
      transition: "mixed",
      layout: "auto",
    },
  );
  const clamped = sanitizeKineticV2Settings({
    transition: "slam",
    layout: "grid",
    camera: "tiktok",
    chaos: 9,
    react: -3,
    carry: "yes",
    reduceMotion: 1,
  });
  assert.equal(clamped.transition, "slam");
  assert.equal(clamped.layout, "grid");
  assert.equal(clamped.camera, "tiktok");
  assert.equal(clamped.chaos, 1);
  assert.equal(clamped.react, 0);
  assert.equal(clamped.carry, true);
  assert.equal(clamped.reduceMotion, false);
  assert.equal(sanitizeKineticV2Settings(null).transition, "mixed");
  assert.equal(sanitizeKineticV2Settings({ chaos: Number.NaN }).chaos, 0.35);
});

test("V1 and V2 settings survive engine switches without cross-contamination", () => {
  const base = createDefaultCreativeSettings();
  const both = sanitizeCreativeSettings({
    ...base,
    atmosphere: 1.45,
    wordGlow: 1.7,
    reduceMotion: true,
    scenePin: "QUOTE",
    kineticEngine: "v2",
    kineticV2: {
      transition: "slam",
      layout: "grid",
      camera: "tiktok",
      chaos: 0.9,
      react: 1.8,
      carry: false,
      reduceMotion: false,
    },
  });
  assert.equal(both.reduceMotion, true);
  assert.equal(both.kineticV2.reduceMotion, false);
  assert.equal(both.atmosphere, 1.45);
  assert.equal(both.kineticV2.chaos, 0.9);

  const switchedToV1 = sanitizeCreativeSettings({
    ...both,
    kineticEngine: "v1",
    atmosphere: 1.1,
    kineticV2: { ...both.kineticV2, camera: "subtle" },
  });
  assert.equal(switchedToV1.atmosphere, 1.1);
  assert.equal(switchedToV1.wordGlow, 1.7);
  assert.equal(switchedToV1.scenePin, "QUOTE");
  assert.equal(switchedToV1.kineticV2.transition, "slam");
  assert.equal(switchedToV1.kineticV2.camera, "subtle");
  assert.equal(switchedToV1.kineticV2.chaos, 0.9);
  assert.equal(switchedToV1.kineticV2.reduceMotion, false);

  const switchedBackToV2 = sanitizeCreativeSettings({
    ...switchedToV1,
    kineticEngine: "v2",
  });
  assert.equal(switchedBackToV2.atmosphere, 1.1);
  assert.equal(switchedBackToV2.reduceMotion, true);
  assert.deepEqual(switchedBackToV2.kineticV2, switchedToV1.kineticV2);
});

test("V2 settings persist and older documents migrate their motion value once", () => {
  const storage = memoryStorage();
  const next = sanitizeCreativeSettings({
    ...createDefaultCreativeSettings(),
    kineticEngine: "v2",
    atmosphere: 1.2,
    kineticV2: {
      transition: "iris",
      layout: "ring",
      camera: "follow",
      chaos: 0.15,
      react: 1.25,
      carry: false,
      reduceMotion: true,
    },
  });
  assert.equal(saveCreativeSettings(next, storage), true);
  const loaded = loadCreativeSettings(storage);
  assert.deepEqual(loaded.kineticV2, next.kineticV2);
  assert.equal(loaded.atmosphere, 1.2);
  assert.equal(loaded.kineticEngine, "v2");

  // Before V2 had a separate field it inherited the V1 value. A document with
  // no kineticV2 keeps that effective motion behavior after upgrade.
  const { kineticV2: _missing, ...oldDocument } = createDefaultCreativeSettings();
  const migrated = sanitizeCreativeSettings({
    ...oldDocument,
    reduceMotion: true,
  });
  assert.equal(migrated.reduceMotion, true);
  assert.equal(migrated.kineticV2.reduceMotion, true);
  assert.equal(migrated.kineticV2.transition, "mixed");

  const migratedOff = sanitizeCreativeSettings({
    ...oldDocument,
    reduceMotion: false,
  });
  assert.equal(migratedOff.kineticV2.reduceMotion, false);

  // Once an explicit V2 document exists, V1 changes no longer affect it.
  const explicit = sanitizeCreativeSettings({
    ...oldDocument,
    reduceMotion: true,
    kineticV2: { ...createDefaultKineticV2Settings(), reduceMotion: false },
  });
  assert.equal(explicit.reduceMotion, true);
  assert.equal(explicit.kineticV2.reduceMotion, false);
});
