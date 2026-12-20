import test from "node:test";
import assert from "node:assert/strict";
import {
  FrameRateMeter,
  RenderLoop,
  VISUAL_MODES,
  chooseRenderer,
  clampUnit,
  isVisualMode,
  nextVisualMode,
  smoothValue,
} from "../src/visual-engine-core.ts";

test("visual modes are valid and cycle in order", () => {
  assert.deepEqual([...VISUAL_MODES], ["player", "lyrics", "kinetic"]);
  assert.equal(isVisualMode("player"), true);
  assert.equal(isVisualMode("kinetic"), true);
  assert.equal(isVisualMode("unknown"), false);
  assert.equal(nextVisualMode("player"), "lyrics");
  assert.equal(nextVisualMode("lyrics"), "kinetic");
  assert.equal(nextVisualMode("kinetic"), "player");
});

test("Canvas 2D remains the renderer even when WebGL2 is available", () => {
  assert.equal(chooseRenderer(false), "canvas2d");
  assert.equal(chooseRenderer(true), "canvas2d");
});

test("unit clamping rejects non-finite values", () => {
  assert.equal(clampUnit(-1), 0);
  assert.equal(clampUnit(0.4), 0.4);
  assert.equal(clampUnit(2), 1);
  assert.equal(clampUnit(Number.NaN), 0);
  assert.equal(clampUnit(Number.POSITIVE_INFINITY), 0);
});

test("smoothing converges without NaN or overshoot", () => {
  let value = 0;
  for (let index = 0; index < 120; index += 1) {
    value = smoothValue(value, 0.8, 1 / 60, 0.1);
  }
  assert.ok(Number.isFinite(value));
  assert.ok(value > 0.7);
  assert.ok(value <= 0.8);
  assert.equal(smoothValue(0.4, Number.NaN, 0.016, 0.1), 0.4);
});

test("render loop stops and cannot create duplicate loops", () => {
  const callbacks = new Map();
  let nextId = 1;
  const scheduler = {
    request(callback) {
      const id = nextId;
      nextId += 1;
      callbacks.set(id, (time) => {
        callbacks.delete(id);
        callback(time);
      });
      return id;
    },
    cancel(id) {
      callbacks.delete(id);
    },
  };

  const loop = new RenderLoop(scheduler);
  let frames = 0;

  assert.equal(loop.start(() => {
    frames += 1;
  }), true);
  assert.equal(loop.start(() => {
    frames += 100;
  }), false);
  assert.equal(loop.isRunning, true);

  const firstTick = [...callbacks.values()][0];
  firstTick(16);
  assert.equal(frames, 1);
  assert.equal(callbacks.size, 1);

  loop.stop();
  assert.equal(loop.isRunning, false);
  assert.equal(callbacks.size, 0);
});

test("fps meter updates on a bounded window", () => {
  const meter = new FrameRateMeter();
  assert.equal(meter.tick(1000), null);

  for (let index = 1; index <= 30; index += 1) {
    meter.tick(1000 + (index * 1000) / 60);
  }

  assert.equal(meter.fps, 60);
  assert.equal(meter.tick(Number.NaN), null);
});
