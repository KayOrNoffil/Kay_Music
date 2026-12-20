import assert from "node:assert/strict";
import { test } from "node:test";
import { CameraDirector } from "../../src/kinetic/camera-director.ts";
import { defaultCameraState } from "../../src/kinetic/camera.ts";
import { obbFromCenter } from "../../src/kinetic/geometry.ts";

const view = { width: 800, height: 600 };
const focal = obbFromCenter(view.width / 2, view.height / 2, 40, 40, 0);
const audio = { low: 0, mid: 0, high: 0, rms: 0, peak: 0, updatedAt: 0 };

test("camera director starts at identity", () => {
  const director = new CameraDirector();
  assert.deepEqual(director.getState(), defaultCameraState());
});

test("camera director moves toward a non-default target while playing", () => {
  const director = new CameraDirector();
  director.setViewport(view.width, view.height);
  const plan = {
    behavior: "settle",
    target: { x: 60, y: 0, zoom: 1.2, rotate: 0 },
    driftX: 0,
    driftY: 0,
  };
  const state = director.aim(plan, focal, audio, 1, true);
  assert.ok(state.x > 0, `camera should move toward target, got x=${state.x}`);
  assert.ok(state.zoom > 1, `camera should zoom toward target, got zoom=${state.zoom}`);
  assert.ok(!(state.x === 0 && state.y === 0 && state.zoom === 1 && state.rotate === 0));
});

test("camera director returns identity when paused", () => {
  const director = new CameraDirector();
  director.setViewport(view.width, view.height);
  const plan = {
    behavior: "settle",
    target: { x: 60, y: 0, zoom: 1.2, rotate: 0 },
    driftX: 0,
    driftY: 0,
  };
  const playing = director.aim(plan, focal, audio, 1, true);
  assert.ok(playing.x > 0);
  const paused = director.aim(plan, focal, audio, 1, false);
  assert.deepEqual(paused, playing);
});

test("camera director returns identity under reduced motion", () => {
  const director = new CameraDirector();
  director.setViewport(view.width, view.height);
  director.setReducedMotion(true);
  const plan = {
    behavior: "settle",
    target: { x: 60, y: 0, zoom: 1.2, rotate: 0 },
    driftX: 0,
    driftY: 0,
  };
  const state = director.aim(plan, focal, audio, 1, true);
  assert.deepEqual(state, defaultCameraState());
  assert.deepEqual(director.getState(), defaultCameraState());
});

test("camera director setViewport clamps current and target", () => {
  const director = new CameraDirector();
  director.setViewport(view.width, view.height);
  const plan = {
    behavior: "settle",
    target: { x: 10000, y: 10000, zoom: 10, rotate: 1000 },
    driftX: 0,
    driftY: 0,
  };
  const state = director.aim(plan, focal, audio, 1, true);
  assert.ok(state.zoom <= 1.07);
  assert.ok(Math.abs(state.rotate) <= 2.5);
});

test("entering a HOLD shot travels with bounded speed instead of snapping", () => {
  const director = new CameraDirector();
  director.setViewport(view.width, view.height);
  const pan = {
    behavior: "pan",
    target: { x: 20, y: 10, zoom: 1.03, rotate: 0.5 },
    driftX: 0,
    driftY: 0,
  };
  for (let i = 0; i < 180; i += 1) {
    director.aim(pan, focal, audio, 1 / 60, true);
  }
  const before = director.getState();
  const hold = {
    behavior: "hold",
    target: { x: -20, y: -10, zoom: 1.05, rotate: -0.5 },
    driftX: 0,
    driftY: 0,
  };
  const first = director.aim(hold, focal, audio, 1 / 60, true);
  const step = Math.hypot(first.x - before.x, first.y - before.y);
  // One 60 fps frame must never exceed the position speed cap (180 px/s = 3 px).
  assert.ok(step <= 3 + 1e-6, `hold must not snap, got ${step}px in one frame`);

  let prev = first;
  let maxStep = 0;
  for (let i = 0; i < 300; i += 1) {
    const state = director.aim(hold, focal, audio, 1 / 60, true);
    maxStep = Math.max(maxStep, Math.hypot(state.x - prev.x, state.y - prev.y));
    prev = state;
  }
  assert.ok(maxStep <= 3 + 1e-6, `hold motion must stay bounded, got ${maxStep}px`);
  assert.ok(Math.abs(prev.x - -20) < 0.25, `camera should reach hold x, got ${prev.x}`);
  assert.ok(Math.abs(prev.y - -10) < 0.25, `camera should reach hold y, got ${prev.y}`);

  const still = director.aim(hold, focal, audio, 1 / 60, true);
  assert.deepEqual(still, prev, "a settled HOLD must stay perfectly still");
});

test("HOLD still snaps when not playing (pause freezes at the held pose)", () => {
  const director = new CameraDirector();
  director.setViewport(view.width, view.height);
  const hold = {
    behavior: "hold",
    target: { x: 30, y: 10, zoom: 1.02, rotate: 0 },
    driftX: 0,
    driftY: 0,
  };
  const state = director.aim(hold, focal, audio, 1 / 60, false);
  assert.ok(Math.abs(state.x - 30) < 0.25);
  assert.ok(Math.abs(state.y - 10) < 0.25);
});
