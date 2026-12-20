import test from "node:test";
import assert from "node:assert/strict";
import {
  isAudioFrame,
  isDemoStatus,
  isFiniteUnit,
} from "../src/audio-contract.ts";

const validFrame = {
  sequence: 12,
  timestampMs: 400,
  rms: 0.31,
  peak: 0.58,
  low: 0.22,
  mid: 0.44,
  high: 0.18,
  source: "DEMO",
};

test("accepts the Rust AudioFrame contract", () => {
  assert.equal(isAudioFrame(validFrame), true);
});

test("rejects NaN and Infinity in every unit field", () => {
  for (const field of ["rms", "peak", "low", "mid", "high"]) {
    assert.equal(isAudioFrame({ ...validFrame, [field]: Number.NaN }), false);
    assert.equal(
      isAudioFrame({ ...validFrame, [field]: Number.POSITIVE_INFINITY }),
      false,
    );
  }
});

test("rejects out-of-range and malformed frames", () => {
  assert.equal(isAudioFrame({ ...validFrame, rms: -0.01 }), false);
  assert.equal(isAudioFrame({ ...validFrame, peak: 1.01 }), false);
  assert.equal(isAudioFrame({ ...validFrame, source: "LIVE" }), false);
  assert.equal(isAudioFrame({ ...validFrame, sequence: -1 }), false);
  assert.equal(isAudioFrame({ ...validFrame, timestampMs: 1.5 }), false);
  assert.equal(isAudioFrame(null), false);
  assert.equal(isAudioFrame("frame"), false);
});

test("validates unit values and demo status", () => {
  assert.equal(isFiniteUnit(0), true);
  assert.equal(isFiniteUnit(1), true);
  assert.equal(isFiniteUnit(Number.NaN), false);
  assert.equal(isFiniteUnit(Number.NEGATIVE_INFINITY), false);
  assert.equal(isFiniteUnit(1.2), false);

  assert.equal(
    isDemoStatus({
      running: true,
      source: "DEMO",
      targetFps: 30,
      emittedFrames: 90,
      error: null,
    }),
    true,
  );
  assert.equal(
    isDemoStatus({
      running: false,
      source: "LIVE",
      targetFps: 30,
      emittedFrames: 90,
      error: null,
    }),
    false,
  );
});
