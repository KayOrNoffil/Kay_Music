// K2.6b audio/motion stability behavior tests.
// These assert bounds and determinism from actual simulation, not source text.

import assert from "node:assert/strict";
import { test } from "node:test";
import { AudioReactiveState } from "../../src/kinetic/audio-reactive-state.ts";
import { CameraDirector } from "../../src/kinetic/camera-director.ts";
import { KineticController } from "../../src/kinetic/kinetic-controller.ts";
import { KineticCanvasRenderer } from "../../src/kinetic/kinetic-canvas-renderer.ts";
import { defaultCameraState } from "../../src/kinetic/camera.ts";
import { obbFromCenter } from "../../src/kinetic/geometry.ts";

// Keep in sync with camera-director.ts bounds (documented in the report).
const POSITION_MAX_SPEED = 180; // px/s
const POSITION_MAX_ACCEL = 900; // px/s^2
const ZOOM_MAX_SPEED = 0.45; // zoom units/s
const ZOOM_MAX_ACCEL = 1.8; // zoom units/s^2
const ROTATE_MAX_SPEED = 8; // deg/s
const ROTATE_MAX_ACCEL = 30; // deg/s^2

const VIEW = { width: 800, height: 600 };
const FOCAL = obbFromCenter(VIEW.width / 2, VIEW.height / 2, 80, 60, 0);

function frame(overrides = {}) {
  return {
    sequence: overrides.sequence ?? 1,
    timestampMs: 0,
    rms: 0,
    peak: 0,
    low: 0,
    mid: 0,
    high: 0,
    source: "LIVE",
    ...overrides,
  };
}

function audioState(energy = 0, transient = 0, stale = false) {
  return {
    low: 0,
    mid: 0,
    high: 0,
    rms: 0,
    peak: 0,
    energy,
    transient,
    updatedAt: 0,
    stale,
  };
}

function plan(target = {}, behavior = "pan") {
  return {
    behavior,
    target: { x: 0, y: 0, zoom: 1, rotate: 0, ...target },
    driftX: 0,
    driftY: 0,
  };
}

function makeDirector() {
  const director = new CameraDirector();
  director.setViewport(VIEW.width, VIEW.height);
  return director;
}

function runFrames(director, p, audio, frames, dt, playing = true) {
  let state = director.getState();
  for (let i = 0; i < frames; i += 1) {
    state = director.aim(p, FOCAL, audio, dt, playing);
  }
  return state;
}

// ---------------------------------------------------------------------------
// Deterministic audio response
// ---------------------------------------------------------------------------

test("audio response is deterministic for identical frame sequences", () => {
  const run = () => {
    const state = new AudioReactiveState();
    const out = [];
    for (let i = 0; i < 120; i += 1) {
      const t = i * 16;
      const loud = i % 17 === 0;
      state.update(
        frame({
          sequence: i,
          rms: loud ? 0.9 : 0.2,
          peak: loud ? 0.95 : 0.15,
          low: (i % 7) / 7,
          mid: (i % 5) / 5,
          high: (i % 3) / 3,
        }),
        t,
      );
      out.push(state.getState(t));
    }
    return out;
  };
  assert.deepEqual(run(), run());
});

test("slow energy envelope does not chase frame-to-frame noise", () => {
  const state = new AudioReactiveState();
  for (let i = 0; i < 240; i += 1) {
    const t = i * 16;
    const high = i % 2 === 0;
    state.update(
      frame({
        sequence: i,
        rms: high ? 1 : 0,
        low: high ? 1 : 0,
        mid: high ? 1 : 0,
        high: high ? 1 : 0,
      }),
      t,
    );
    if (i > 120) {
      const s = state.getState(t);
      assert.ok(
        s.energy >= 0.4 && s.energy <= 0.6,
        `energy=${s.energy} should stay near the alternating mean`,
      );
    }
  }
});

test("transient impulse is bounded and decays smoothly", () => {
  const state = new AudioReactiveState();
  state.update(frame({ sequence: 1, peak: 0 }), 0);
  state.update(frame({ sequence: 2, peak: 0.9 }), 20);
  const hit = state.getState(20);
  assert.ok(hit.transient > 0 && hit.transient <= 1, `transient=${hit.transient}`);

  let previous = hit.transient;
  for (let i = 0; i < 60; i += 1) {
    const t = 36 + i * 16;
    state.update(frame({ sequence: 3 + i, peak: 0 }), t);
    const s = state.getState(t);
    assert.ok(Number.isFinite(s.transient));
    assert.ok(s.transient <= previous + 1e-9, "transient must decay monotonically");
    previous = s.transient;
  }
  assert.ok(previous < 0.2, `transient should decay, got ${previous}`);
});

test("sustained loud audio does not retrigger impulses", () => {
  const state = new AudioReactiveState();
  state.update(frame({ sequence: 1, peak: 0 }), 0);
  state.update(frame({ sequence: 2, peak: 0.9 }), 20);
  assert.equal(state.getImpulseCount(), 1);

  for (let i = 0; i < 60; i += 1) {
    const t = 36 + i * 16;
    state.update(frame({ sequence: 3 + i, peak: 0.9 }), t);
  }
  assert.equal(state.getImpulseCount(), 1, "one onset only, no continuous retrigger");
  assert.ok(state.getState(36 + 59 * 16).transient < 0.1);
});

test("stale audio produces neutral response", () => {
  const state = new AudioReactiveState();
  state.update(frame({ sequence: 1, rms: 0.9, low: 0.9, peak: 0.9 }), 1000);
  const fresh = state.getState(1500);
  assert.equal(fresh.stale, false);
  assert.ok(fresh.energy > 0);

  const stale = state.getState(2101);
  assert.equal(stale.stale, true);
  assert.equal(stale.energy, 0);
  assert.equal(stale.transient, 0);
  assert.equal(state.isStale(2101), true);
});

test("missing audio yields a stable neutral state", () => {
  const state = new AudioReactiveState();
  const s = state.getState(12345);
  assert.equal(s.stale, true);
  assert.equal(s.energy, 0);
  assert.equal(s.transient, 0);
  assert.equal(s.rms, 0);
  assert.equal(s.peak, 0);
});

// ---------------------------------------------------------------------------
// Camera target stability, deadband and bounds
// ---------------------------------------------------------------------------

test("camera target holds under sub-deadband audio changes", () => {
  const director = makeDirector();
  const p = plan({ x: 40, y: -20, zoom: 1.03, rotate: 0.5 });
  runFrames(director, p, audioState(0), 240, 1 / 60);
  const settled = director.getState();

  runFrames(director, p, audioState(0.02), 120, 1 / 60);
  assert.deepEqual(director.getState(), settled, "0.02 energy is below the 0.04 deadband");
});

test("camera responds to meaningful energy with a bounded zoom", () => {
  const director = makeDirector();
  const p = plan({ zoom: 1 });
  runFrames(director, p, audioState(0), 240, 1 / 60);
  const base = director.getState();

  let state = base;
  let previousZoom = base.zoom;
  for (let i = 0; i < 240; i += 1) {
    state = director.aim(p, FOCAL, audioState(1), 1 / 60, true);
    const zoomStep = Math.abs(state.zoom - previousZoom);
    assert.ok(
      zoomStep <= ZOOM_MAX_SPEED / 60 + 1e-6,
      `zoom step ${zoomStep} exceeds velocity bound`,
    );
    previousZoom = state.zoom;
  }
  assert.ok(state.zoom > 1.01, `zoom=${state.zoom} should respond to energy`);
  assert.ok(state.zoom <= 1.0201, `zoom=${state.zoom} exceeds the 2% audio cap`);
});

test("camera velocity and acceleration stay within defined bounds", () => {
  const director = makeDirector();
  const p = plan({ x: 50, y: 25, zoom: 1.05, rotate: 1.5 });
  const dt = 1 / 60;
  let state = director.getState();
  let previous = state;
  let prevVx = 0;
  let prevVy = 0;
  let prevVz = 0;
  let prevVr = 0;

  for (let i = 0; i < 300; i += 1) {
    state = director.aim(p, FOCAL, audioState(0.5), dt, true);
    const vx = (state.x - previous.x) / dt;
    const vy = (state.y - previous.y) / dt;
    const vz = (state.zoom - previous.zoom) / dt;
    const vr = (state.rotate - previous.rotate) / dt;

    assert.ok(Math.abs(vx) <= POSITION_MAX_SPEED + 1e-6, `vx=${vx}`);
    assert.ok(Math.abs(vy) <= POSITION_MAX_SPEED + 1e-6, `vy=${vy}`);
    assert.ok(Math.abs(vz) <= ZOOM_MAX_SPEED + 1e-6, `vz=${vz}`);
    assert.ok(Math.abs(vr) <= ROTATE_MAX_SPEED + 1e-6, `vr=${vr}`);

    assert.ok(Math.abs(vx - prevVx) <= POSITION_MAX_ACCEL * dt + 1e-3, "ax bound");
    assert.ok(Math.abs(vy - prevVy) <= POSITION_MAX_ACCEL * dt + 1e-3, "ay bound");
    assert.ok(Math.abs(vz - prevVz) <= ZOOM_MAX_ACCEL * dt + 1e-6, "az bound");
    assert.ok(Math.abs(vr - prevVr) <= ROTATE_MAX_ACCEL * dt + 1e-6, "ar bound");

    prevVx = vx;
    prevVy = vy;
    prevVz = vz;
    prevVr = vr;
    previous = state;
  }
});

test("sustained audio settles and does not drift", () => {
  const director = makeDirector();
  const p = plan({ x: 30, y: 10, zoom: 1.02, rotate: 0.6 });
  runFrames(director, p, audioState(0.6), 300, 1 / 60);
  const settled = director.getState();
  runFrames(director, p, audioState(0.6), 300, 1 / 60);
  assert.deepEqual(director.getState(), settled);
});

test("camera is deterministic for identical input sequences", () => {
  const run = () => {
    const director = makeDirector();
    let state = director.getState();
    for (let i = 0; i < 120; i += 1) {
      const energy = i < 30 ? 0 : i < 60 ? 0.8 : 0.1;
      const p = plan({
        x: (i % 20) - 10,
        y: Math.sin(i) * 5,
        zoom: 1 + (i % 3) * 0.005,
      });
      state = director.aim(p, FOCAL, audioState(energy), 1 / 60, true);
    }
    return state;
  };
  assert.deepEqual(run(), run());
});

test("frame rate does not change the settled camera pose", () => {
  const p = plan({ x: 40, y: 20, zoom: 1.04, rotate: 0.8 });
  const fast = makeDirector();
  const slow = makeDirector();
  runFrames(fast, p, audioState(0.5), 90, 1 / 30);
  runFrames(slow, p, audioState(0.5), 360, 1 / 120);

  const a = fast.getState();
  const b = slow.getState();
  assert.ok(Math.abs(a.x - b.x) <= 1, `x ${a.x} vs ${b.x}`);
  assert.ok(Math.abs(a.y - b.y) <= 1, `y ${a.y} vs ${b.y}`);
  assert.ok(Math.abs(a.zoom - b.zoom) <= 0.002, `zoom ${a.zoom} vs ${b.zoom}`);
  assert.ok(Math.abs(a.rotate - b.rotate) <= 0.05, `rotate ${a.rotate} vs ${b.rotate}`);
});

test("pause freezes the camera and resume does not jump", () => {
  const director = makeDirector();
  const p = plan({ x: 40, y: 20, zoom: 1.03, rotate: 0.5 });
  let state = runFrames(director, p, audioState(0.4), 120, 1 / 60);
  const frozen = director.getState();

  for (let i = 0; i < 30; i += 1) {
    state = director.aim(p, FOCAL, audioState(0.9), 1 / 60, false);
  }
  assert.deepEqual(state, frozen, "paused camera must not move");

  director.reanchor();
  const resumed = director.aim(p, FOCAL, audioState(0.9), 1 / 60, true);
  const delta = Math.hypot(resumed.x - frozen.x, resumed.y - frozen.y);
  assert.ok(delta <= POSITION_MAX_SPEED / 60 + 1e-6, `resume delta=${delta}`);
});

test("reanchor keeps the camera pose (seek safe)", () => {
  const director = makeDirector();
  const p = plan({ x: 40, y: 20, zoom: 1.03, rotate: 0.5 });
  runFrames(director, p, audioState(0.4), 60, 1 / 60);
  const before = director.getState();
  director.reanchor();
  assert.deepEqual(director.getState(), before);
});

test("stale audio cannot bias the camera", () => {
  const director = makeDirector();
  const p = plan({ x: 20, zoom: 1.01 });
  runFrames(director, p, audioState(0), 240, 1 / 60);
  const silent = director.getState();
  runFrames(director, p, audioState(1, 1, true), 240, 1 / 60);
  assert.deepEqual(director.getState(), silent);
});

test("reduced motion disables audio-driven camera movement", () => {
  const director = makeDirector();
  director.setReducedMotion(true);
  const p = plan({ x: 60, zoom: 1.05, rotate: 1 });
  const state = director.aim(p, FOCAL, audioState(1, 1), 1 / 60, true);
  assert.deepEqual(state, defaultCameraState());
  assert.deepEqual(director.getState(), defaultCameraState());
});

// ---------------------------------------------------------------------------
// Renderer single ownership
// ---------------------------------------------------------------------------

function makeWord(text, role, overrides = {}) {
  return {
    word: { text, indexInLine: 0, source: "synthetic" },
    x: 400,
    y: 300,
    fontSize: 40,
    rotate: role === "echo" ? 2 : 0,
    scale: 1,
    opacity: 1,
    zIndex: 1,
    role,
    ...overrides,
  };
}

const RECIPE = {
  variant: "MONOLITH",
  lightX: 0.5,
  lightY: 0.42,
  lightRadius: 0.72,
  depth: 0.8,
  tint: "#a78bfa",
};

function makeScene(words) {
  return {
    layers: [
      { kind: "atmosphere", zIndex: 0, opacity: 1, words: [], cameraParallax: 0, background: "#07050d" },
      { kind: "depth", zIndex: 1, opacity: 1, words: [], cameraParallax: 0.18, recipe: RECIPE },
      { kind: "light", zIndex: 2, opacity: 0.55, words: [], cameraParallax: 0.12, recipe: RECIPE },
      { kind: "foreground", zIndex: 3, opacity: 1, words, cameraParallax: 1 },
    ],
    camera: { x: 0, y: 0, zoom: 1, rotate: 0 },
    background: "#07050d",
    layoutId: "TEST",
    shotId: "MONOLITH",
    transition: { kind: "none", progress: 1, durationMs: 0 },
    changedAt: 0,
  };
}

function makeState({ audio, elapsedMs = 0, reducedMotion = false, words }) {
  return {
    track: {
      trackId: "t",
      trackName: "T",
      artistName: "A",
      albumName: "",
      source: "LIVE",
      syncMode: "LINE_SYNC",
      hasRealWordSync: false,
      plain: "",
      lines: [],
      activeLineIndex: 0,
      updatedAt: 0,
    },
    playback: { source: "LIVE", playing: false, positionMs: 0 },
    audio,
    activeLine: { index: 0, text: "test", words: [] },
    placedWords: words,
    layoutId: "TEST",
    changedAt: 0,
    camera: { x: 0, y: 0, zoom: 1, rotate: 0 },
    motionClock: {
      nowMs: elapsedMs,
      deltaSec: 0,
      playing: false,
      animationMs: elapsedMs,
      reducedMotion,
    },
    motionPreset: null,
    scene: makeScene(words),
    previousScene: null,
  };
}

function recordingContext() {
  const record = { translates: [], scales: [], rotates: [], arcs: [], fillAlphas: [] };
  return {
    record,
    save() {},
    restore() {},
    translate(x, y) {
      record.translates.push([x, y]);
    },
    scale(x, y) {
      record.scales.push([x, y]);
    },
    rotate(r) {
      record.rotates.push(r);
    },
    arc(x, y, r) {
      record.arcs.push([x, y, r]);
    },
    fill() {
      record.fillAlphas.push(this.globalAlpha);
    },
    fillText() {},
    beginPath() {},
    moveTo() {},
    lineTo() {},
    stroke() {},
    strokeText() {},
    fillRect() {},
    clearRect() {},
    setTransform() {},
    measureText: (text) => ({ width: text.length * 8 }),
    createLinearGradient: () => ({ addColorStop: () => {} }),
    createRadialGradient: () => ({ addColorStop: () => {} }),
    fillStyle: null,
    strokeStyle: null,
    lineWidth: 1,
    font: null,
    textAlign: null,
    textBaseline: null,
    globalAlpha: 1,
    globalCompositeOperation: "source-over",
  };
}

function renderWords(words, audio, elapsedMs, reducedMotion = false) {
  const renderer = new KineticCanvasRenderer();
  const ctx = recordingContext();
  const state = makeState({ audio, elapsedMs, reducedMotion, words });
  renderer.render(ctx, state, VIEW.width, VIEW.height, elapsedMs);
  return ctx.record;
}

test("typography transforms do not react to audio or elapsed time", () => {
  const words = [
    makeWord("FOCAL", "display"),
    makeWord("ECHO", "echo", { y: 360, fontSize: 18 }),
    makeWord("support", "support", { y: 330, fontSize: 20 }),
  ];
  const silent = renderWords(words, audioState(0, 0), 0);
  const loud = renderWords(words, audioState(1, 1), 90000);

  assert.deepEqual(loud.translates, silent.translates);
  assert.deepEqual(loud.scales, silent.scales);
  assert.deepEqual(loud.rotates, silent.rotates);
});

test("backdrop light still responds to the slow energy envelope", () => {
  const words = [makeWord("FOCAL", "display")];
  const silent = renderWords(words, audioState(0, 0), 0);
  const loud = renderWords(words, audioState(1, 0.5), 0);
  assert.notDeepEqual(loud.arcs, silent.arcs, "light radius should react to energy");
  assert.notDeepEqual(loud.fillAlphas, silent.fillAlphas);
});

test("reduced motion freezes the backdrop regardless of audio", () => {
  const words = [makeWord("FOCAL", "display")];
  const silent = renderWords(words, audioState(0, 0), 1000, true);
  const loud = renderWords(words, audioState(1, 1), 90000, true);
  assert.deepEqual(loud.arcs, silent.arcs);
  assert.deepEqual(loud.fillAlphas, silent.fillAlphas);
});

// ---------------------------------------------------------------------------
// Controller lifecycle safety
// ---------------------------------------------------------------------------

const measureText = (text, fontSize) => ({
  width: text.length * fontSize * 0.58,
  height: fontSize * 1.18,
});

const timeline = {
  kind: "timed",
  lines: [
    { text: "line one", startTime: 0, endTime: 5 },
    { text: "line two", startTime: 5, endTime: 10 },
  ],
  plain: "line one\nline two",
  hasWordSync: false,
};

function makeInput(overrides = {}) {
  return {
    source: "LIVE",
    timeline,
    activeIndex: 0,
    plainText: "line one\nline two",
    state: "FOUND",
    trackName: "Test Song",
    artistName: "Test Artist",
    albumName: "Test Album",
    durationMs: 10000,
    ...overrides,
  };
}

function loudFrame(sequence) {
  return frame({ sequence, rms: 0.9, peak: 0.95, low: 0.9, mid: 0.9, high: 0.9 });
}

test("controller pause freezes the camera and resume keeps continuity", () => {
  const controller = new KineticController();
  controller.setViewSize({ width: 800, height: 600, dpr: 1 });
  controller.updateTrack(makeInput());
  controller.updatePlayback({ playing: true });
  let now = 1000;
  let state = controller.tick(now, measureText);
  for (let i = 0; i < 180; i += 1) {
    now += 16;
    state = controller.tick(now, measureText);
  }

  controller.updatePlayback({ playing: false });
  let paused = controller.tick(now + 16, measureText);
  for (let i = 0; i < 20; i += 1) {
    now += 16;
    paused = controller.tick(now, measureText);
  }
  const frozen = state.camera;
  assert.deepEqual(paused.camera, frozen);

  controller.updatePlayback({ playing: true });
  now += 16;
  const resumed = controller.tick(now, measureText);
  const delta = Math.hypot(resumed.camera.x - frozen.x, resumed.camera.y - frozen.y);
  assert.ok(delta <= POSITION_MAX_SPEED * 0.016 + 1e-6, `resume delta=${delta}`);
});

test("controller seek keeps the camera pose and does not spike audio response", () => {
  const controller = new KineticController();
  controller.setViewSize({ width: 800, height: 600, dpr: 1 });
  controller.updateTrack(makeInput());
  controller.updatePlayback({ playing: true });
  let now = 1000;
  for (let i = 0; i < 120; i += 1) {
    now += 16;
    controller.tick(now, measureText);
  }
  const before = controller.getRenderState(measureText);
  controller.seek(5000);
  const after = controller.getRenderState(measureText);
  assert.deepEqual(after.camera, before.camera);
  assert.equal(after.audio.transient, 0);
});

test("controller track change resets audio response safely", () => {
  const controller = new KineticController();
  controller.setViewSize({ width: 800, height: 600, dpr: 1 });
  controller.updateTrack(makeInput());
  for (let i = 0; i < 12; i += 1) {
    controller.updateAudio(loudFrame(i + 1));
  }
  controller.updateTrack(makeInput({ trackName: "Second Song" }));
  const state = controller.getRenderState(measureText);
  assert.equal(state.audio.energy, 0);
  assert.equal(state.audio.stale, true);
});

test("controller reduced motion keeps the camera at identity with loud audio", () => {
  const controller = new KineticController();
  controller.setViewSize({ width: 800, height: 600, dpr: 1 });
  controller.setReducedMotion(true);
  controller.updateTrack(makeInput());
  for (let i = 0; i < 12; i += 1) {
    controller.updateAudio(loudFrame(i + 1));
  }
  controller.updatePlayback({ playing: true });
  let now = 1000;
  let state = controller.tick(now, measureText);
  for (let i = 0; i < 60; i += 1) {
    now += 16;
    state = controller.tick(now, measureText);
  }
  assert.deepEqual(state.camera, defaultCameraState());
});
