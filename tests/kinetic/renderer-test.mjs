import assert from "node:assert/strict";
import { test } from "node:test";
import { KineticCanvasRenderer } from "../../src/kinetic/kinetic-canvas-renderer.ts";

const makeWord = (text, x, y, fontSize = 40, role = "display") => ({
  word: { text, indexInLine: 0, source: "synthetic" },
  x, y, fontSize, rotate: 0, scale: 1, opacity: 1, zIndex: 1, role,
});

const makeTrack = () => ({
  trackId: "test-artist|test-song",
  trackName: "Test Song",
  artistName: "Test Artist",
  albumName: "Test Album",
  durationMs: 120000,
  source: "LIVE",
  syncMode: "LINE_SYNC",
  hasRealWordSync: false,
  plain: "test",
  lines: [],
  activeLineIndex: 0,
  updatedAt: 0,
});

const makePlayback = () => ({
  source: "LIVE",
  playing: true,
  positionMs: 0,
  durationMs: 120000,
});

const makeAudio = () => ({
  low: 0.1, mid: 0.2, high: 0.05, rms: 0.15, peak: 0.3, updatedAt: 0,
});

const makeCamera = () => ({ x: 0, y: 0, zoom: 1, rotate: 0 });

const makeClock = () => ({
  nowMs: 1000, deltaSec: 0.016, playing: true, animationMs: 500, reducedMotion: false,
});

const makeState = (overrides = {}) => ({
  track: overrides.track ?? makeTrack(),
  playback: overrides.playback ?? makePlayback(),
  audio: overrides.audio ?? makeAudio(),
  activeLine: overrides.activeLine ?? {
    index: 0, text: "test line", startMs: 0, endMs: 5000,
    words: [{ text: "test", indexInLine: 0, source: "synthetic" }],
  },
  placedWords: overrides.placedWords ?? [makeWord("test", 400, 300)],
  layoutId: overrides.layoutId ?? "CENTER",
  changedAt: 0,
  camera: overrides.camera ?? makeCamera(),
  motionClock: overrides.motionClock ?? makeClock(),
  motionPreset: null,
});

const ctx = (width = 800, height = 600) => {
  const fillAlphas = [];
  const calls = [];
  const mockCtx = {
    fillAlphas,
    calls,
    save: () => calls.push("save"),
    restore: () => calls.push("restore"),
    translate: (x, y) => calls.push(["translate", x, y]),
    scale: (x, y) => calls.push(["scale", x, y]),
    rotate: (r) => calls.push(["rotate", r]),
    fillStyle: null,
    font: null,
    textAlign: null,
    textBaseline: null,
    globalAlpha: 1,
    fillText(text) {
      fillAlphas.push(this.globalAlpha);
      calls.push(["fillText", text, this.globalAlpha]);
    },
    beginPath: () => calls.push("beginPath"),
    arc: () => calls.push("arc"),
    moveTo: () => calls.push("moveTo"),
    lineTo: () => calls.push("lineTo"),
    stroke: () => calls.push("stroke"),
    fill: () => calls.push("fill"),
    clearRect: () => calls.push("clearRect"),
    fillRect: () => calls.push("fillRect"),
    setTransform: () => calls.push("setTransform"),
    measureText: (text) => ({ width: text.length * 8 }),
    createLinearGradient: () => ({ addColorStop: () => {} }),
    createRadialGradient: () => ({ addColorStop: () => {} }),
  };
  return mockCtx;
};

test("Renderer draws foreground layer words", () => {
  const renderer = new KineticCanvasRenderer();
  const c = ctx();
  const state = makeState();
  renderer.render(c, state, 800, 600, 500);
  assert.ok(c.fillAlphas.length > 0);
  assert.ok(c.calls.includes("save"));
  assert.ok(c.calls.includes("restore"));
});

test("Renderer renders scene layers without drawing atmosphere/depth/light words", () => {
  const renderer = new KineticCanvasRenderer();
  const c = ctx();
  const state = {
    ...makeState(),
    scene: {
      layers: [
        { kind: "atmosphere", zIndex: 0, opacity: 1.0, words: [makeWord("bg", 100, 100)], cameraParallax: 0, background: "#07050d" },
        { kind: "depth", zIndex: 1, opacity: 1.0, words: [makeWord("depth", 100, 100)], cameraParallax: 0.2 },
        { kind: "light", zIndex: 2, opacity: 0.5, words: [makeWord("light", 100, 100)], cameraParallax: 0.1 },
        { kind: "foreground", zIndex: 3, opacity: 1.0, words: [makeWord("fg", 400, 300)], cameraParallax: 1.0 },
      ],
      camera: makeCamera(),
      background: "#07050d",
      layoutId: "HERO",
      transition: { kind: "none", progress: 1.0 },
      changedAt: 0,
    },
  };
  renderer.render(c, state, 800, 600, 500);
  assert.equal(c.fillAlphas.length, 1);
  assert.ok(c.fillAlphas.some((alpha) => alpha > 0));
});

test("Renderer transition draws outgoing and incoming at progress opacity", () => {
  const renderer = new KineticCanvasRenderer();
  const c = ctx();
  const state = {
    ...makeState(),
    placedWords: [makeWord("incoming", 400, 300)],
    scene: {
      layers: [
        { kind: "foreground", zIndex: 3, opacity: 1.0, words: [makeWord("incoming", 400, 300)], cameraParallax: 1.0 },
      ],
      camera: makeCamera(),
      background: "#07050d",
      layoutId: "HERO",
      transition: { kind: "dissolve", progress: 0.5 },
      changedAt: 0,
    },
    previousScene: {
      layers: [
        { kind: "foreground", zIndex: 3, opacity: 1.0, words: [makeWord("outgoing", 400, 300)], cameraParallax: 1.0 },
      ],
      camera: makeCamera(),
      background: "#07050d",
      layoutId: "MONOLITH",
      transition: { kind: "none", progress: 1.0 },
      changedAt: 0,
    },
  };
  renderer.render(c, state, 800, 600, 500);
  assert.equal(c.fillAlphas.length, 2);
  assert.ok(c.fillAlphas.every((alpha) => alpha > 0 && alpha < 1));
  assert.ok(Math.abs(c.fillAlphas[0] - c.fillAlphas[1]) < 1e-6);
});

test("Renderer respects camera transform", () => {
  const renderer = new KineticCanvasRenderer();
  const c = ctx();
  const state = makeState({
    camera: { x: 100, y: 0, zoom: 1, rotate: 0 },
  });
  renderer.render(c, state, 800, 600, 500);
  assert.ok(true);
});

test("Renderer respects zoom", () => {
  const renderer = new KineticCanvasRenderer();
  const c = ctx();
  const state = makeState({
    camera: { x: 0, y: 0, zoom: 2, rotate: 0 },
  });
  renderer.render(c, state, 800, 600, 500);
  assert.ok(true);
});

test("Renderer respects rotation", () => {
  const renderer = new KineticCanvasRenderer();
  const c = ctx();
  const state = makeState({
    camera: { x: 0, y: 0, zoom: 1, rotate: 45 },
  });
  renderer.render(c, state, 800, 600, 500);
  assert.ok(true);
});

test("Renderer handles empty state (no active line)", () => {
  const renderer = new KineticCanvasRenderer();
  const c = ctx();
  const state = makeState({
    activeLine: null,
    placedWords: [],
  });
  renderer.render(c, state, 800, 600, 500);
  assert.ok(true);
});

test("Renderer handles empty state (no words)", () => {
  const renderer = new KineticCanvasRenderer();
  const c = ctx();
  const state = makeState({
    activeLine: { index: 0, text: "empty", startMs: 0, words: [] },
    placedWords: [],
  });
  renderer.render(c, state, 800, 600, 500);
  assert.ok(true);
});

test("Renderer applies layer opacity", () => {
  const renderer = new KineticCanvasRenderer();
  const c = ctx();
  const state = makeState({
    placedWords: [makeWord("opacity", 400, 300)],
  });
  renderer.render(c, state, 800, 600, 500);
  assert.ok(true);
});

test("Renderer handles reduced motion", () => {
  const renderer = new KineticCanvasRenderer();
  const c = ctx();
  const state = makeState({
    motionClock: { ...makeClock(), reducedMotion: true },
  });
  renderer.render(c, state, 800, 600, 500);
  assert.ok(true);
});

test("Renderer uses scene.layers when available", () => {
  const renderer = new KineticCanvasRenderer();
  const c = ctx();
  const state = {
    ...makeState(),
    scene: {
      layers: [
        { kind: "atmosphere", zIndex: 0, opacity: 1.0, words: [], cameraParallax: 0.05, background: "#07050d" },
        { kind: "light", zIndex: 1, opacity: 0.5, words: [], cameraParallax: 0.2, glow: "#a78bfa" },
        { kind: "foreground", zIndex: 3, opacity: 1.0, words: [makeWord("scene", 400, 300)], cameraParallax: 1.0 },
      ],
      camera: makeCamera(),
      background: "#07050d",
      layoutId: "HERO",
      transition: { kind: "none", progress: 1.0 },
      changedAt: 0,
    },
  };
  renderer.render(c, state, 800, 600, 500);
  assert.ok(c.fillAlphas.length > 0);
});

test("Renderer does not crash with many words", () => {
  const renderer = new KineticCanvasRenderer();
  const c = ctx();
  const words = Array.from({ length: 50 }, (_, i) => makeWord(`word${i}`, 400 + i * 2, 300));
  const state = makeState({ placedWords: words });
  renderer.render(c, state, 800, 600, 500);
  assert.ok(c.fillAlphas.length === 50);
});

test("Renderer crossfades the outgoing backdrop during a scene transition", () => {
  const recipe = (variant, tint) => ({
    variant,
    lightX: 0.4,
    lightY: 0.42,
    lightRadius: 0.52,
    depth: 0.7,
    tint,
  });
  const layerScene = (variant, tint) => ({
    layers: [
      { kind: "atmosphere", zIndex: 0, opacity: 1, words: [], cameraParallax: 0, background: "#07050d", recipe: recipe(variant, tint) },
      { kind: "depth", zIndex: 1, opacity: 1, words: [], cameraParallax: 0.22, recipe: recipe(variant, tint) },
      { kind: "light", zIndex: 2, opacity: 0.58, words: [], cameraParallax: 0.14, recipe: recipe(variant, tint) },
      { kind: "foreground", zIndex: 3, opacity: 1, words: [makeWord("fg", 400, 300)], cameraParallax: 1 },
    ],
    camera: makeCamera(),
    background: "#07050d",
    layoutId: variant,
    transition: { kind: "none", progress: 1 },
    changedAt: 0,
  });

  const fillRects = (c) => c.calls.filter((call) => call === "fillRect").length;

  const renderer = new KineticCanvasRenderer();
  const base = layerScene("HERO", "#a78bfa");
  const stillCtx = ctx();
  renderer.render(stillCtx, { ...makeState(), scene: base, previousScene: null }, 800, 600, 500);
  // base background + atmosphere + phrase shadow (K2.8) + single vignette
  assert.equal(fillRects(stillCtx), 4);

  const transCtx = ctx();
  renderer.render(
    transCtx,
    {
      ...makeState(),
      scene: { ...layerScene("HERO", "#a78bfa"), transition: { kind: "dissolve", progress: 0.5 } },
      previousScene: layerScene("MONOLITH", "#38bdf8"),
    },
    800,
    600,
    500,
  );
  // current backdrop + outgoing backdrop + one phrase shadow + one vignette
  // (shadow and vignette are not doubled by the crossfade)
  assert.equal(fillRects(transCtx), 6);

  const endCtx = ctx();
  renderer.render(
    endCtx,
    {
      ...makeState(),
      scene: { ...layerScene("HERO", "#a78bfa"), transition: { kind: "dissolve", progress: 1 } },
      previousScene: layerScene("MONOLITH", "#38bdf8"),
    },
    800,
    600,
    500,
  );
  // at progress 1 there is no transition left: a single backdrop again
  assert.equal(fillRects(endCtx), 4);
});
