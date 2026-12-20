// D8 — KINETIC scene pin / cycle controls (additive controller API).

import assert from "node:assert/strict";
import { test } from "node:test";

import { KineticController } from "../../src/kinetic/kinetic-controller.ts";
import { SHOT_IDS } from "../../src/kinetic/shot-types.ts";

const measureText = (text, fontSize) => ({
  width: text.length * fontSize * 0.58,
  height: fontSize * 1.18,
});

const timedTrack = {
  source: "LIVE",
  timeline: {
    kind: "timed",
    lines: [
      { text: "WE ARE MADE OF LIGHT", startTime: 0, endTime: 5 },
      { text: "HOLD THE MOMENT", startTime: 5, endTime: 10 },
    ],
    plain: "WE ARE MADE OF LIGHT\nHOLD THE MOMENT",
    hasWordSync: false,
  },
  activeIndex: 0,
  plainText: "WE ARE MADE OF LIGHT\nHOLD THE MOMENT",
  state: "FOUND",
  trackName: "Scene Test",
  artistName: "KAY",
  albumName: "Test Album",
};

function makeController() {
  const controller = new KineticController();
  controller.setViewSize({ width: 1200, height: 800, dpr: 1 });
  controller.updateTrack(timedTrack);
  controller.updatePlayback({ source: "LIVE", playing: true });
  return controller;
}

test("1. setScenePin forces an existing scene and clears with null", () => {
  const controller = makeController();
  const auto = controller.getRenderState(measureText);
  assert.ok(SHOT_IDS.includes(auto.motionPreset), "auto picks an authored scene");
  assert.equal(controller.getScenePin(), null);

  controller.setScenePin("QUOTE");
  assert.equal(controller.getScenePin(), "QUOTE");
  const pinned = controller.getRenderState(measureText);
  assert.equal(pinned.scene?.shotId, "QUOTE");
  assert.equal(pinned.layoutId, "QUOTE");
  assert.equal(pinned.motionPreset, "QUOTE");
  assert.equal(controller.getActiveScene(), "QUOTE");

  controller.setScenePin("MONOLITH");
  const next = controller.getRenderState(measureText);
  assert.equal(next.scene?.shotId, "MONOLITH");

  controller.setScenePin(null);
  assert.equal(controller.getScenePin(), null);
  const back = controller.getRenderState(measureText);
  assert.ok(SHOT_IDS.includes(back.motionPreset));
  assert.notEqual(back.scene?.shotId, "EMPTY");
});

test("2. unknown scene ids normalize safely to automatic mode", () => {
  const controller = makeController();
  controller.setScenePin("NOT_A_SHOT");
  assert.equal(controller.getScenePin(), null);
  const state = controller.getRenderState(measureText);
  assert.ok(SHOT_IDS.includes(state.motionPreset));
});

test("3. cycleScene visits every authored scene and wraps", () => {
  const controller = makeController();
  controller.setViewSize({ width: 1200, height: 800, dpr: 1 });
  controller.setScenePin(SHOT_IDS[0]);
  const seen = [SHOT_IDS[0]];
  for (let i = 1; i < SHOT_IDS.length; i += 1) {
    const id = controller.cycleScene(1);
    seen.push(id);
    assert.equal(controller.getScenePin(), id);
    assert.equal(controller.getRenderState(measureText).scene?.shotId, id);
  }
  assert.deepEqual(seen, [...SHOT_IDS]);
  // Wrap-around and reverse direction remain inside the authored list.
  assert.equal(controller.cycleScene(1), SHOT_IDS[0]);
  assert.equal(controller.cycleScene(-1), SHOT_IDS[SHOT_IDS.length - 1]);
});

test("4. scene pin survives a theme change and track/line updates", () => {
  const controller = makeController();
  controller.setScenePin("LEDGER");
  const before = controller.getRenderState(measureText);
  assert.equal(before.scene?.shotId, "LEDGER");

  controller.setTheme({ accent: "#2DD4BF", accentText: "#2DD4BF" });
  const themed = controller.getRenderState(measureText);
  assert.equal(themed.scene?.shotId, "LEDGER");
  assert.equal(themed.scene?.backdrop?.tint, "#2DD4BF");

  controller.updateTrack({
    ...timedTrack,
    activeIndex: 1,
    trackName: "Another Track",
    timeline: {
      kind: "timed",
      lines: [{ text: "ANOTHER LINE", startTime: 0, endTime: 5 }],
      plain: "ANOTHER LINE",
      hasWordSync: false,
    },
    plainText: "ANOTHER LINE",
  });
  const after = controller.getRenderState(measureText);
  assert.equal(controller.getScenePin(), "LEDGER");
  assert.equal(after.scene?.shotId, "LEDGER");
  assert.equal(after.layoutId, "LEDGER");
});

test("5. reduced motion keeps a pinned scene stable and camera settled", () => {
  const controller = makeController();
  controller.setReducedMotion(true);
  controller.setScenePin("BANNERS");
  const first = controller.getRenderState(measureText);
  controller.tick(1000, measureText);
  const second = controller.getRenderState(measureText);
  assert.equal(first.scene?.shotId, "BANNERS");
  assert.equal(second.scene?.shotId, "BANNERS");
  assert.equal(first.motionClock.reducedMotion, true);
  assert.equal(second.motionClock.reducedMotion, true);
  assert.equal(first.camera.x, 0);
  assert.equal(first.camera.zoom, 1);
  assert.equal(second.camera.x, 0);
});
