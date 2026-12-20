import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { KineticController } from "../../src/kinetic/kinetic-controller.ts";
import { KineticCanvasRenderer } from "../../src/kinetic/kinetic-canvas-renderer.ts";
import { buildLyricTimeline } from "../../src/lyrics/lyrics-timeline.ts";

const appSource = readFileSync(
  new URL("../../src/App.tsx", import.meta.url),
  "utf8",
);

const measureText = (text, fontSize) => ({
  width: text.length * fontSize * 0.58,
  height: fontSize * 1.18,
});

const DEMO_LINES = [
  "WE ARE MADE OF LIGHT AND NOISE",
  "EVERY BEAT A SMALL UNIVERSE",
  "HOLD THE MOMENT IN YOUR HANDS",
];

const viewSize = { width: 1440, height: 900, dpr: 1.5 };

const makeInput = (demoIndex) => ({
  source: "DEMO",
  timeline: buildLyricTimeline(undefined),
  activeIndex: demoIndex,
  plainText: "",
  state: "IDLE",
  trackName: "",
  artistName: "",
  albumName: "",
  durationMs: null,
  demoLines: DEMO_LINES,
  demoIndex,
});

const makeCtx = () => {
  const fillAlphas = [];
  const ctx = {
    fillAlphas,
    save() {},
    restore() {},
    translate() {},
    scale() {},
    rotate() {},
    fillStyle: null,
    font: null,
    textAlign: null,
    textBaseline: null,
    globalAlpha: 1,
    fillText(text) {
      fillAlphas.push(this.globalAlpha);
    },
    beginPath() {},
    arc() {},
    moveTo() {},
    lineTo() {},
    stroke() {},
    fill() {},
    clearRect() {},
    fillRect() {},
    setTransform() {},
    measureText: (text) => ({ width: text.length * 8 }),
    createLinearGradient: () => ({ addColorStop: () => {} }),
    createRadialGradient: () => ({ addColorStop: () => {} }),
  };
  return ctx;
};

const foregroundWordsDrawn = (state) => {
  const ctx = makeCtx();
  new KineticCanvasRenderer().render(ctx, state, viewSize.width, viewSize.height, 0);
  return ctx.fillAlphas;
};

test("App installs and clears the KINETIC per-frame tick callback", () => {
  assert.match(appSource, /visualizer\.setKineticTickCallback\(/);
  assert.match(
    appSource,
    /controller\.tick\(\s*nowMs\s*,\s*measureText\s*\)/,
  );
  assert.match(appSource, /setKineticTickCallback\(null\)/);
});

test("KINETIC scene stays visible across an active line change without a blank frame", () => {
  const renderer = new KineticCanvasRenderer();
  const controller = new KineticController();
  controller.setViewSize(viewSize);

  controller.updateTrack(makeInput(0));
  const initial = controller.getRenderState(measureText);
  assert.equal(initial.scene.transition.kind, "none");
  assert.equal(initial.scene.transition.progress, 1);
  assert.ok(initial.placedWords.length > 0);

  const initialCtx = makeCtx();
  renderer.render(initialCtx, initial, viewSize.width, viewSize.height, 0);
  assert.ok(initialCtx.fillAlphas.length > 0);
  assert.ok(initialCtx.fillAlphas.some((alpha) => alpha > 0));

  controller.updateTrack(makeInput(1));
  const withoutTick = controller.getRenderState(measureText);
  assert.equal(withoutTick.scene.transition.kind, "none");
  assert.equal(withoutTick.scene.transition.progress, 1);
  assert.ok(withoutTick.placedWords.length > 0);

  const withoutTickCtx = makeCtx();
  renderer.render(withoutTickCtx, withoutTick, viewSize.width, viewSize.height, 0);
  assert.ok(withoutTickCtx.fillAlphas.length > 0);
  assert.ok(withoutTickCtx.fillAlphas.some((alpha) => alpha > 0));

  controller.updatePlayback({ playing: true });
  controller.tick(1000, measureText);
  controller.updateTrack(makeInput(0));
  let now = 1000;
  let fixedState = controller.getRenderState(measureText);
  assert.notEqual(fixedState.scene.transition.kind, "none");
  assert.ok(fixedState.scene.transition.progress >= 0);
  assert.ok(fixedState.scene.transition.progress <= 1.0);

  for (let i = 0; i < 30; i += 1) {
    now += 100;
    fixedState = controller.tick(now, measureText);
  }
  assert.equal(fixedState.scene.transition.kind, "none");
  assert.equal(fixedState.scene.transition.progress, 1);

  const fixedCtx = makeCtx();
  renderer.render(fixedCtx, fixedState, viewSize.width, viewSize.height, 0);
  assert.ok(fixedCtx.fillAlphas.length > 0);
  assert.ok(fixedCtx.fillAlphas.some((alpha) => alpha > 0.5));
});
