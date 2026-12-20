import test from "node:test";
import assert from "node:assert/strict";
import {
  isAudioFrame,
  isAudioStatus,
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
  loadId: 0,
  trackPath: null,
};

test("accepts the Rust AudioFrame contract for both sources", () => {
  assert.equal(isAudioFrame(validFrame), true);
  assert.equal(
    isAudioFrame({
      ...validFrame,
      source: "LIVE",
      loadId: 7,
      trackPath: "/music/a.flac",
    }),
    true,
  );
  assert.equal(isAudioFrame({ ...validFrame, source: "OTHER" }), false);
});

test("rejects LIVE frames without a positive load identity", () => {
  assert.equal(isAudioFrame({ ...validFrame, source: "LIVE" }), false);
  assert.equal(isAudioFrame({ ...validFrame, source: "LIVE", loadId: 0 }), false);
  assert.equal(isAudioFrame({ ...validFrame, source: "LIVE", loadId: -1 }), false);
  assert.equal(isAudioFrame({ ...validFrame, loadId: undefined }), false);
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

test("validates live and demo playback statuses", () => {
  assert.equal(
    isAudioStatus({
      running: true,
      source: "LIVE",
      targetFps: 30,
      emittedFrames: 12,
      error: null,
      positionMs: 400,
      durationMs: 10_000,
      volume: 0.5,
      loadId: 3,
      trackPath: "/music/a.flac",
    }),
    true,
  );
  assert.equal(
    isAudioStatus({
      running: false,
      source: "LIVE",
      targetFps: 30,
      emittedFrames: 0,
      error: "file not found",
      positionMs: null,
      durationMs: null,
      volume: null,
      loadId: 4,
      trackPath: "/music/missing.flac",
    }),
    true,
  );
  assert.equal(
    isAudioStatus({
      running: false,
      source: "DEMO",
      targetFps: 30,
      emittedFrames: 4,
      error: null,
    }),
    true,
  );
});

test("rejects malformed playback statuses", () => {
  const validLiveStatus = {
    running: true,
    source: "LIVE",
    targetFps: 30,
    emittedFrames: 12,
    error: null,
    positionMs: 400,
    durationMs: 10_000,
    volume: 0.5,
    loadId: 5,
    trackPath: "/music/a.flac",
  };
  assert.equal(isAudioStatus({ ...validLiveStatus, running: 1 }), false);
  assert.equal(isAudioStatus({ ...validLiveStatus, source: "OTHER" }), false);
  assert.equal(isAudioStatus({ ...validLiveStatus, loadId: undefined }), false);
  assert.equal(isAudioStatus({ ...validLiveStatus, loadId: 0 }), false);
  assert.equal(isAudioStatus({ ...validLiveStatus, loadId: -2 }), false);
  assert.equal(isAudioStatus({ ...validLiveStatus, trackPath: 42 }), false);
  assert.equal(isAudioStatus({ ...validLiveStatus, targetFps: 0 }), false);
  assert.equal(isAudioStatus({ ...validLiveStatus, emittedFrames: -1 }), false);
  assert.equal(isAudioStatus({ ...validLiveStatus, positionMs: -1 }), false);
  assert.equal(isAudioStatus({ ...validLiveStatus, durationMs: 1.5 }), false);
  assert.equal(isAudioStatus({ ...validLiveStatus, volume: 1.5 }), false);
  assert.equal(isAudioStatus(null), false);
});
