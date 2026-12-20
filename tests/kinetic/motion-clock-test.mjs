import assert from "node:assert/strict";
import { test } from "node:test";
import { MotionClock } from "../../src/kinetic/motion-clock.ts";

test("motion clock ticks deterministically", () => {
  const clock = new MotionClock();
  const s1 = clock.tick(1000);
  const s2 = clock.tick(1100);
  assert.equal(s1.nowMs, 1000);
  assert.equal(s2.nowMs, 1100);
  assert.equal(s1.deltaSec, 0.1);
  assert.equal(s2.deltaSec, 0.1);
  assert.equal(s1.playing, false);
  assert.equal(s1.animationMs, 0);
});

test("motion clock advances animation time only while playing", () => {
  const clock = new MotionClock();
  clock.tick(1000);
  assert.equal(clock.getState().animationMs, 0);

  clock.setPlaying(true);
  clock.tick(1100); // 100 ms elapsed
  assert.equal(clock.getState().animationMs, 100);

  clock.tick(1200); // another 100 ms
  assert.equal(clock.getState().animationMs, 200);
});

test("pause freezes animation progression", () => {
  const clock = new MotionClock();
  clock.setPlaying(true);
  clock.tick(1000);
  clock.tick(1100);
  const beforePause = clock.getState().animationMs;

  clock.setPlaying(false);
  clock.tick(2000); // large jump while paused
  assert.equal(clock.getState().animationMs, beforePause);
  assert.equal(clock.getState().playing, false);
});

test("resume does not cause a time jump", () => {
  const clock = new MotionClock();
  clock.setPlaying(true);
  clock.tick(1000);
  clock.tick(1100);
  const beforePause = clock.getState().animationMs;

  clock.setPlaying(false);
  clock.tick(1500);
  clock.setPlaying(true);
  clock.tick(1600);
  // animationMs should continue from beforePause, not jump by the paused interval
  assert.equal(clock.getState().animationMs, beforePause + 100);
});

test("seek resets and re-anchors the clock", () => {
  const clock = new MotionClock();
  clock.setPlaying(true);
  clock.tick(1000);
  clock.tick(1100);
  assert.notEqual(clock.getState().animationMs, 0);

  clock.reset(5000);
  const state = clock.getState();
  assert.equal(state.nowMs, 5000);
  assert.equal(state.deltaSec, 0);
  assert.equal(state.animationMs, 0);
  assert.equal(state.playing, true);
});

test("track reset clears animation time", () => {
  const clock = new MotionClock();
  clock.setPlaying(true);
  clock.tick(1000);
  clock.tick(1100);
  assert.notEqual(clock.getState().animationMs, 0);

  clock.reset();
  assert.equal(clock.getState().animationMs, 0);
  assert.equal(clock.getState().deltaSec, 0);
});

test("invalid timestamps do not advance the clock", () => {
  const clock = new MotionClock();
  clock.tick(1000);
  const before = clock.getState();

  clock.tick(NaN);
  assert.equal(clock.getState().nowMs, before.nowMs);
  assert.equal(clock.getState().deltaSec, 0);

  clock.tick(-100);
  assert.equal(clock.getState().nowMs, before.nowMs);
  assert.equal(clock.getState().deltaSec, 0);

  clock.tick(Infinity);
  assert.equal(clock.getState().nowMs, before.nowMs);
  assert.equal(clock.getState().deltaSec, 0);
});

test("large frame delta is clamped after tab suspension", () => {
  const clock = new MotionClock();
  clock.setPlaying(true);
  // Consume the initial constructor delta so the next tick starts from a
  // known anchor.
  clock.tick(100);
  const before = clock.getState().animationMs;
  // Simulate tab suspension: 50 seconds elapse in one frame.
  clock.tick(50100);
  const after = clock.getState();
  assert.equal(after.deltaSec, 0.1); // clamped to MAX_DELTA_SEC
  // animationMs advances only by the clamped delta, never the raw jump.
  assert.equal(after.animationMs, before + 100);
});

test("reduced motion produces a stable predictable clock state", () => {
  const clock = new MotionClock();
  clock.setReducedMotion(true);
  clock.setPlaying(true);
  clock.tick(1000);
  clock.tick(1100);
  assert.equal(clock.getState().animationMs, 0);
  assert.equal(clock.getState().reducedMotion, true);
  // Stable across repeated ticks with no playing jump
  clock.tick(1200);
  assert.equal(clock.getState().animationMs, 0);
});

test("clock does not depend on audio frame sequence", () => {
  const clock = new MotionClock();
  clock.tick(1000);
  clock.tick(1100);
  assert.equal(clock.getState().animationMs, 0); // not playing
  assert.equal(clock.getState().deltaSec, 0.1);
});
