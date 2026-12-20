import assert from "node:assert/strict";
import { test } from "node:test";
import { ShotDirector } from "../../src/kinetic/shot-director.ts";
import {
  shotBuildInputFor,
  SHOT_IDS,
} from "../../src/kinetic/shot-director.ts";
import { buildShot, validateShotPlan } from "../../src/kinetic/shot-library.ts";
import { DEFAULT_KINETIC_THEME } from "../../src/kinetic/kinetic-types.ts";

const measureText = (text, fontSize) => ({
  width: text.length * fontSize * 0.58,
  height: fontSize * 1.18,
});

const DEMO_LINES = [
  "WE ARE MADE OF LIGHT AND NOISE",
  "EVERY BEAT A SMALL UNIVERSE",
  "HOLD THE MOMENT IN YOUR HANDS",
  "LET THE VIOLET FILL THE ROOM",
  "SIGNAL RISING THROUGH THE STATIC",
  "THIS IS ONLY A DEMO SONG",
];

const viewports = [
  { width: 1440, height: 814, dpr: 1 },
  { width: 1920, height: 1080, dpr: 1 },
  { width: 390, height: 844, dpr: 1 },
];

const energies = [0, 0.17, 0.5, 0.8];

const baseLine = (index, text) => ({
  index,
  text,
  words: text.split(/\s+/).map((t, i) => ({ text: t, indexInLine: i, source: "synthetic" })),
});

test("ShotDirector selects valid collision-safe plans across demo corpus", () => {
  const director = new ShotDirector();
  const seen = new Set();
  let selectedCount = 0;

  for (const view of viewports) {
    let previous = null;
    for (let i = 0; i < DEMO_LINES.length; i += 1) {
      const line = baseLine(i, DEMO_LINES[i]);
      const energy = energies[i % energies.length];
      const input = {
        ...shotBuildInputFor(line, view, measureText, "KAY / KINETIC", DEFAULT_KINETIC_THEME, false),
        trackId: "demo-artist|demo-song",
        energy,
        previousShot: previous,
      };
      const plan = director.direct(input);
      assert.ok(plan.valid, `invalid plan for ${DEMO_LINES[i]} at ${view.width}x${view.height}: ${plan.issues.join(", ")}`);
      assert.equal(validateShotPlan(plan).length, 0);
      assert.ok(plan.focalVisible >= 0.52, `focal too small for ${plan.id}`);
      seen.add(plan.id);
      selectedCount += 1;
      previous = plan.id;
    }
  }

  assert.ok(selectedCount > 0);
  assert.ok(seen.size >= 4, `expected at least four distinct shots, got ${[...seen].join(", ")}`);
});

test("ShotDirector is deterministic for identical inputs", () => {
  const director = new ShotDirector();
  const view = viewports[0];
  const line = baseLine(0, DEMO_LINES[0]);
  const input = {
    ...shotBuildInputFor(line, view, measureText, "KAY / KINETIC", DEFAULT_KINETIC_THEME, false),
    trackId: "demo-artist|demo-song",
    energy: 0.5,
    previousShot: null,
  };
  const a = director.direct(input);
  const b = director.direct(input);
  assert.equal(a.id, b.id);
  assert.equal(a.fallback, b.fallback);
  assert.equal(a.units.length, b.units.length);
  for (let i = 0; i < a.units.length; i += 1) {
    assert.equal(a.units[i].word.text, b.units[i].word.text);
    assert.equal(a.units[i].x, b.units[i].x);
    assert.equal(a.units[i].y, b.units[i].y);
    assert.equal(a.units[i].fontSize, b.units[i].fontSize);
  }
});

test("ShotDirector does not repeat the previous shot immediately", () => {
  const director = new ShotDirector();
  const view = viewports[0];
  let previous = null;
  for (let i = 0; i < DEMO_LINES.length; i += 1) {
    const line = baseLine(i, DEMO_LINES[i]);
    const input = {
      ...shotBuildInputFor(line, view, measureText, "KAY / KINETIC", DEFAULT_KINETIC_THEME, false),
      trackId: "demo-artist|demo-song",
      energy: 0.5,
      previousShot: previous,
    };
    const plan = director.direct(input);
    assert.ok(plan.valid);
    if (previous !== null) {
      assert.notEqual(plan.id, previous, `repeated shot ${plan.id}`);
    }
    previous = plan.id;
  }
});

test("all buildShot plans that claim valid pass validateShotPlan", () => {
  const view = viewports[0];
  for (const id of SHOT_IDS) {
    for (const text of DEMO_LINES.slice(0, 3)) {
      const line = baseLine(0, text);
      const input = {
        ...shotBuildInputFor(line, view, measureText, "KAY / KINETIC", DEFAULT_KINETIC_THEME, false),
        trackId: "demo-artist|demo-song",
        energy: 0.3,
        previousShot: null,
      };
      const plan = buildShot(id, input, 12345);
      if (plan.valid) {
        assert.equal(validateShotPlan(plan).length, 0, `${id} valid but validation failed: ${validateShotPlan(plan).join(", ")}`);
      }
    }
  }
});
