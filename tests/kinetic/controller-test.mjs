import assert from "node:assert/strict";
import { test } from "node:test";
import { KineticController } from "../../src/kinetic/kinetic-controller.ts";

const measureText = (text, fontSize) => ({
  width: text.length * fontSize * 0.58,
  height: fontSize * 1.18,
});

const viewSize = { width: 800, height: 600, dpr: 1 };

const baseTimeline = {
  kind: "timed",
  lines: [
    { text: "line one", startTime: 0, endTime: 5 },
    { text: "line two", startTime: 5, endTime: 10 },
    { text: "line three", startTime: 10, endTime: 15 },
  ],
  plain: "line one\nline two\nline three",
  hasWordSync: false,
};

const makeInput = (overrides = {}) => ({
  source: overrides.source ?? "LIVE",
  timeline: overrides.timeline ?? baseTimeline,
  activeIndex: overrides.activeIndex ?? 0,
  plainText: overrides.plainText ?? "line one\nline two\nline three",
  state: overrides.state ?? "FOUND",
  trackName: overrides.trackName ?? "Test Song",
  artistName: overrides.artistName ?? "Test Artist",
  albumName: overrides.albumName ?? "Test Album",
  durationMs: overrides.durationMs ?? 15000,
});

test("Controller tick advances animation time", () => {
  const controller = new KineticController();
  controller.updateTrack(makeInput({ source: "LIVE", activeIndex: 0 }));
  controller.updatePlayback({ playing: true });
  controller.tick(1000, measureText);
  const state1 = controller.tick(1100, measureText);
  assert.ok(state1.motionClock.animationMs > 0);
});

test("Controller paused freezes animation time", () => {
  const controller = new KineticController();
  controller.updateTrack(makeInput({ source: "LIVE", activeIndex: 0 }));
  controller.updatePlayback({ playing: true });
  controller.tick(1000, measureText);
  controller.tick(1100, measureText);
  const beforePause = controller.tick(1200, measureText).motionClock.animationMs;
  assert.ok(beforePause > 0);
  controller.updatePlayback({ playing: false });
  const paused = controller.tick(1300, measureText).motionClock.animationMs;
  const stillPaused = controller.tick(1400, measureText).motionClock.animationMs;
  assert.equal(paused, beforePause);
  assert.equal(stillPaused, beforePause);
});

test("Controller resume continues without jump", () => {
  const controller = new KineticController();
  controller.updateTrack(makeInput({ source: "LIVE", activeIndex: 0 }));
  controller.updatePlayback({ playing: true });
  controller.tick(1000, measureText);
  controller.tick(1100, measureText);
  const beforePause = controller.tick(1200, measureText).motionClock.animationMs;
  controller.updatePlayback({ playing: false });
  const paused = controller.tick(1300, measureText).motionClock.animationMs;
  assert.equal(paused, beforePause);
  controller.updatePlayback({ playing: true });
  const firstResume = controller.tick(1400, measureText).motionClock.animationMs;
  assert.equal(firstResume, paused);
  const afterResume = controller.tick(1500, measureText).motionClock.animationMs;
  assert.ok(afterResume > paused);
  assert.ok(afterResume - paused <= 100);
});

test("Controller explicit short seek re-anchors clock", () => {
  const controller = new KineticController();
  controller.updateTrack(makeInput({ source: "LIVE", activeIndex: 0 }));
  controller.updatePlayback({ playing: true });
  controller.tick(1000, measureText);
  controller.tick(1100, measureText);
  assert.notEqual(controller.tick(1200, measureText).motionClock.animationMs, 0);
  controller.seek(5000);
  const state = controller.getRenderState(measureText);
  assert.equal(state.motionClock.animationMs, 0);
});

test("Controller long seek re-anchors clock via updatePlayback", () => {
  const controller = new KineticController();
  controller.updateTrack(makeInput({ source: "LIVE", activeIndex: 0 }));
  controller.updatePlayback({ playing: true });
  controller.tick(1000, measureText);
  controller.tick(1100, measureText);
  assert.ok(controller.tick(1200, measureText).motionClock.animationMs > 0);
  controller.updatePlayback({ positionMs: 5000 });
  const state = controller.getRenderState(measureText);
  assert.equal(state.motionClock.animationMs, 0);
});

test("Controller track change resets state", () => {
  const controller = new KineticController();
  controller.updateTrack(makeInput({ source: "LIVE", activeIndex: 0 }));
  controller.updatePlayback({ playing: true });
  controller.tick(1000, measureText);
  controller.tick(1100, measureText);
  assert.ok(controller.tick(1200, measureText).motionClock.animationMs > 0);
  controller.updateTrack(makeInput({ trackName: "Second Song", activeIndex: 0 }));
  const state = controller.getRenderState(measureText);
  assert.equal(state.track.trackName, "Second Song");
  assert.equal(state.track.activeLineIndex, 0);
  assert.equal(state.motionClock.animationMs, 0);
  assert.ok(state.scene);
  assert.ok(state.scene.layers.find((l) => l.kind === "foreground"));
  assert.deepEqual(state.camera, { x: 0, y: 0, zoom: 1, rotate: 0 });
});

test("Controller same track active line does not reset clock or camera", () => {
  const controller = new KineticController();
  controller.updateTrack(makeInput({ source: "LIVE", activeIndex: 0 }));
  controller.updatePlayback({ playing: true });
  controller.tick(1000, measureText);
  controller.tick(1100, measureText);
  const before = controller.tick(1200, measureText);
  assert.ok(before.motionClock.animationMs > 0);
  controller.updateTrack(makeInput({ source: "LIVE", activeIndex: 1 }));
  const immediate = controller.getRenderState(measureText);
  assert.deepEqual(immediate.camera, before.camera);
  assert.equal(immediate.track.activeLineIndex, 1);
});

test("Controller does not double tick per frame", () => {
  const controller = new KineticController();
  controller.updateTrack(makeInput({ source: "LIVE", activeIndex: 0 }));
  controller.updatePlayback({ playing: true });
  controller.tick(1000, measureText);
  const state1 = controller.tick(1100, measureText);
  assert.ok(state1.motionClock.animationMs > 0);
  const state3 = controller.tick(1100, measureText);
  assert.equal(state3.motionClock.animationMs, state1.motionClock.animationMs);
});

test("Controller LIVE/DEMO isolation", () => {
  const liveController = new KineticController();
  liveController.updateTrack(makeInput({ source: "LIVE", activeIndex: 0 }));
  assert.equal(liveController.tick(1000, measureText).track.source, "LIVE");

  const demoController = new KineticController();
  demoController.updateTrack(makeInput({ source: "DEMO", activeIndex: 0 }));
  assert.equal(demoController.tick(1000, measureText).track.source, "DEMO");
});

test("Controller scene updates after lyric changes", () => {
  const controller = new KineticController();
  controller.updateTrack(makeInput({ source: "LIVE", activeIndex: 0 }));
  const state1 = controller.tick(1000, measureText);
  assert.equal(state1.track.activeLineIndex, 0);
  controller.updateTrack(makeInput({ source: "LIVE", activeIndex: 1 }));
  const state2 = controller.tick(1100, measureText);
  assert.equal(state2.track.activeLineIndex, 1);
});

test("Controller stale scene removed after track change", () => {
  const controller = new KineticController();
  controller.updateTrack(makeInput({ source: "LIVE", activeIndex: 0 }));
  const state1 = controller.tick(1000, measureText);
  assert.ok(state1.scene);
  assert.ok(state1.scene.layers.find((l) => l.kind === "foreground"));
  controller.updateTrack(makeInput({ source: "LIVE", activeIndex: 0, timeline: { kind: "empty", lines: [], plain: "", hasWordSync: false } }));
  const state2 = controller.tick(1100, measureText);
  const foreground = state2.scene.layers.find((l) => l.kind === "foreground");
  assert.ok(!foreground || foreground.words.length === 0);
});

test("Controller seek while playing", () => {
  const controller = new KineticController();
  controller.updateTrack(makeInput({ source: "LIVE", activeIndex: 0 }));
  controller.updatePlayback({ playing: true });
  controller.tick(1000, measureText);
  controller.tick(1100, measureText);
  assert.notEqual(controller.tick(1200, measureText).motionClock.animationMs, 0);
  controller.seek(5000);
  const state = controller.getRenderState(measureText);
  assert.equal(state.motionClock.animationMs, 0);
});

test("Controller seek while paused", () => {
  const controller = new KineticController();
  controller.updateTrack(makeInput({ source: "LIVE", activeIndex: 0 }));
  controller.updatePlayback({ playing: true });
  controller.tick(1000, measureText);
  controller.seek(3000);
  const state = controller.getRenderState(measureText);
  assert.equal(state.motionClock.animationMs, 0);
});

test("Controller scene transition starts on line change and completes", () => {
  const controller = new KineticController();
  controller.updateTrack(makeInput({ source: "LIVE", activeIndex: 0 }));
  controller.updatePlayback({ playing: true });
  controller.tick(1000, measureText);
  const state1 = controller.tick(1100, measureText);
  assert.equal(state1.scene.transition.kind, "none");
  assert.equal(state1.scene.transition.progress, 1.0);
  controller.updateTrack(makeInput({ source: "LIVE", activeIndex: 1 }));
  const state2 = controller.tick(1200, measureText);
  assert.notEqual(state2.scene.transition.kind, "none");
  assert.ok(state2.scene.transition.progress > 0);
  assert.ok(state2.scene.transition.progress <= 1.0);
  let now = 1200;
  let current = state2;
  for (let i = 0; i < 30; i += 1) {
    now += 100;
    current = controller.tick(now, measureText);
  }
  assert.equal(current.scene.transition.kind, "none");
  assert.equal(current.scene.transition.progress, 1);
});

test("Controller camera is continuous across active line changes", () => {
  const controller = new KineticController();
  controller.updateTrack(makeInput({ source: "LIVE", activeIndex: 0 }));
  controller.updatePlayback({ playing: true });
  let now = 1000;
  let current = controller.tick(now, measureText);
  for (let i = 0; i < 30; i += 1) {
    now += 100;
    current = controller.tick(now, measureText);
  }
  const beforeCamera = current.camera;
  controller.updateTrack(makeInput({ source: "LIVE", activeIndex: 1 }));
  const immediate = controller.getRenderState(measureText);
  assert.deepEqual(immediate.camera, beforeCamera);
  const afterTick = controller.tick(now + 100, measureText);
  assert.ok(Number.isFinite(afterTick.camera.x));
  assert.ok(Number.isFinite(afterTick.camera.y));
  assert.ok(Number.isFinite(afterTick.camera.zoom));
  assert.ok(Number.isFinite(afterTick.camera.rotate));
});

test("Controller reduced motion disables transitions and camera motion", () => {
  const controller = new KineticController();
  controller.setReducedMotion(true);
  controller.updateTrack(makeInput({ source: "LIVE", activeIndex: 0 }));
  controller.updatePlayback({ playing: true });
  const state = controller.tick(1000, measureText);
  assert.equal(state.motionClock.reducedMotion, true);
  assert.equal(state.scene.transition.kind, "none");
  assert.equal(state.scene.transition.progress, 1);
  assert.deepEqual(state.camera, { x: 0, y: 0, zoom: 1, rotate: 0 });
  controller.updateTrack(makeInput({ source: "LIVE", activeIndex: 1 }));
  const next = controller.tick(1100, measureText);
  assert.equal(next.scene.transition.kind, "none");
  assert.deepEqual(next.camera, { x: 0, y: 0, zoom: 1, rotate: 0 });
});
