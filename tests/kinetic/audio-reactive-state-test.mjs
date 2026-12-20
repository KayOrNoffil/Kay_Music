import assert from "node:assert/strict";
import { test } from "node:test";
import { AudioReactiveState } from "../../src/kinetic/audio-reactive-state.ts";

test("audio values are clamped to 0..1", () => {
  const state = new AudioReactiveState();
  const frame = {
    sequence: 1,
    timestampMs: 100,
    rms: 1.5,
    peak: -0.2,
    low: 2,
    mid: 0.5,
    high: NaN,
    source: "LIVE",
  };
  state.update(frame);
  const s = state.getState();
  assert.ok(s.low >= 0 && s.low <= 1);
  assert.ok(s.mid >= 0 && s.mid <= 1);
  assert.ok(s.high >= 0 && s.high <= 1);
  assert.ok(s.rms >= 0 && s.rms <= 1);
  assert.ok(s.peak >= 0 && s.peak <= 1);
});

test("zero frame yields silence", () => {
  const state = new AudioReactiveState();
  const frame = {
    sequence: 2,
    timestampMs: 200,
    rms: 0,
    peak: 0,
    low: 0,
    mid: 0,
    high: 0,
    source: "LIVE",
  };
  state.update(frame);
  const s = state.getState();
  assert.equal(s.low, 0);
  assert.equal(s.mid, 0);
  assert.equal(s.high, 0);
  assert.equal(s.rms, 0);
  assert.equal(s.peak, 0);
});

test("smoothing keeps values finite and bounded across updates", () => {
  const state = new AudioReactiveState();
  const loud = {
    sequence: 3,
    timestampMs: 300,
    rms: 1,
    peak: 1,
    low: 1,
    mid: 1,
    high: 1,
    source: "LIVE",
  };
  const quiet = {
    sequence: 4,
    timestampMs: 400,
    rms: 0,
    peak: 0,
    low: 0,
    mid: 0,
    high: 0,
    source: "LIVE",
  };

  state.update(loud);
  let s = state.getState();
  assert.ok(s.rms > 0 && s.rms <= 1);

  state.update(quiet);
  s = state.getState();
  assert.ok(s.rms >= 0 && s.rms <= 1);
  assert.ok(s.peak >= 0 && s.peak <= 1);

  state.update(loud);
  s = state.getState();
  assert.ok(s.rms >= 0 && s.rms <= 1);
  assert.ok(Number.isFinite(s.low));
  assert.ok(Number.isFinite(s.mid));
  assert.ok(Number.isFinite(s.high));
});

test("reset clears audio state", () => {
  const state = new AudioReactiveState();
  const frame = {
    sequence: 5,
    timestampMs: 500,
    rms: 0.8,
    peak: 0.9,
    low: 0.7,
    mid: 0.6,
    high: 0.5,
    source: "LIVE",
  };
  state.update(frame);
  state.reset();
  const s = state.getState();
  assert.equal(s.low, 0);
  assert.equal(s.mid, 0);
  assert.equal(s.high, 0);
  assert.equal(s.rms, 0);
  assert.equal(s.peak, 0);
});
