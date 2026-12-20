import assert from "node:assert/strict";
import { test } from "node:test";
import { SceneComposer } from "../../src/kinetic/scene-composer.ts";

const measureText = (text, fontSize) => ({
  width: text.length * fontSize * 0.58,
  height: fontSize * 1.18,
});

const viewSize = { width: 800, height: 600, dpr: 1 };

const theme = {
  accent: "#a78bfa",
  background: "#07050d",
  surface: "#0d0819",
  text: "#f5f3ff",
  mutedText: "#ddd6fe",
  glow: "rgba(167,139,250,0.30)",
};

const makeLine = (index, text, startMs) => {
  const words = text.split(/\s+/).filter(Boolean).map((t, i) => ({
    text: t,
    indexInLine: i,
    source: "synthetic",
    startMs: startMs !== undefined ? startMs + i * 500 : undefined,
    endMs: startMs !== undefined ? startMs + (i + 1) * 500 : undefined,
    durationMs: startMs !== undefined ? 500 : undefined,
  }));
  return {
    index,
    text,
    startMs: startMs !== undefined ? startMs : undefined,
    endMs: startMs !== undefined ? startMs + words.length * 500 : undefined,
    words,
  };
};

const baseTrack = {
  trackId: "test-artist|test-song",
  trackName: "Test Song",
  artistName: "Test Artist",
  albumName: "Test Album",
  durationMs: 120000,
  source: "LIVE",
  syncMode: "LINE_SYNC",
  hasRealWordSync: false,
  plain: "test line one\ntest line two",
  lines: [],
  activeLineIndex: 0,
  updatedAt: 0,
};

const composeInput = (overrides = {}) => {
  const track = overrides.track ?? baseTrack;
  const activeLine = overrides.activeLine !== undefined ? overrides.activeLine : makeLine(0, "hello world kinetic motion", 0);
  return {
    track,
    activeLine,
    previousLine: overrides.previousLine ?? null,
    nextLine: overrides.nextLine ?? null,
    viewSize: overrides.viewSize ?? viewSize,
    theme: overrides.theme ?? theme,
    measureText,
    reducedMotion: overrides.reducedMotion ?? false,
    strategy: overrides.strategy,
  };
};

const foregroundOf = (result) => result.layers.find((l) => l.kind === "foreground");

test("SceneComposer builds four KINETIC layers: atmosphere, depth, light, foreground", () => {
  const engine = new SceneComposer();
  const line = makeLine(0, "hello world", 0);
  const result = engine.compose(composeInput({ activeLine: line }));
  const kinds = result.layers.map((l) => l.kind);
  assert.equal(result.layers.length, 4);
  assert.ok(kinds.includes("atmosphere"));
  assert.ok(kinds.includes("depth"));
  assert.ok(kinds.includes("light"));
  assert.ok(kinds.includes("foreground"));

  const foreground = foregroundOf(result);
  assert.ok(foreground);
  assert.ok(foreground.words.length > 0);

  const roles = new Set(foreground.words.map((w) => w.role));
  assert.ok(roles.has("display") || roles.has("accent"));
  assert.ok(roles.size >= 2);
  for (const w of foreground.words) {
    assert.ok(w.opacity > 0);
    assert.ok(w.textWidth > 0);
    assert.ok(w.textHeight > 0);
  }
});

test("Legacy strategy aliases map to K2.4 shot ids", () => {
  const engine = new SceneComposer();
  const line = makeLine(0, "hello world", 0);
  const cases = [
    ["HERO", "MONOLITH"],
    ["FLOW", "CONVEYOR"],
    ["NEGATIVE_SPACE", "QUOTE"],
  ];
  for (const [strategy, expected] of cases) {
    const result = engine.compose(composeInput({ activeLine: line, strategy }));
    assert.equal(result.layoutId, expected);
    assert.equal(result.shotId, expected);
    assert.equal(result.layers.length, 4);
  }
});

test("SceneComposer is deterministic for same inputs", () => {
  const engine = new SceneComposer();
  const line = makeLine(0, "deterministic test", 0);
  const input = composeInput({ activeLine: line });
  const a = engine.compose(input);
  const b = engine.compose(input);
  assert.equal(a, b);
  assert.equal(a.layoutId, b.layoutId);
  assert.equal(a.layers.length, b.layers.length);
  for (let i = 0; i < a.layers.length; i += 1) {
    assert.equal(a.layers[i].kind, b.layers[i].kind);
    assert.equal(a.layers[i].zIndex, b.layers[i].zIndex);
    assert.equal(a.layers[i].opacity, b.layers[i].opacity);
    assert.equal(a.layers[i].cameraParallax, b.layers[i].cameraParallax);
    assert.equal(a.layers[i].words.length, b.layers[i].words.length);
  }
  const otherViewport = composeInput({ activeLine: line, viewSize: { width: 300, height: 200, dpr: 1 } });
  assert.notEqual(engine.compose(input), engine.compose(otherViewport));
});

test("SceneComposer does not include neighboring lines by default", () => {
  const engine = new SceneComposer();
  const prevLine = makeLine(-1, "previous line", -5000);
  const activeLine = makeLine(0, "active line here", 0);
  const nextLine = makeLine(1, "next line coming", 5000);
  const result = engine.compose(composeInput({
    activeLine,
    previousLine: prevLine,
    nextLine: nextLine,
  }));
  assert.equal(result.layers.find((l) => l.kind === "secondary"), undefined);
  const foreground = foregroundOf(result);
  assert.ok(foreground);
  assert.ok(foreground.words.length > 0);
  const texts = new Set(foreground.words.map((w) => w.word.text));
  assert.ok(!texts.has("previous"));
  assert.ok(!texts.has("next"));
  for (const w of foreground.words) {
    assert.ok(w.opacity > 0.5);
  }
});

test("SceneComposer PLAIN mode works without timestamps", () => {
  const engine = new SceneComposer();
  const line = makeLine(0, "plain text line", undefined);
  const result = engine.compose(composeInput({
    activeLine: line,
    track: { ...baseTrack, syncMode: "PLAIN" },
  }));
  assert.ok(result);
  const foreground = foregroundOf(result);
  assert.ok(foreground);
  assert.ok(foreground.words.length > 0);
});

test("SceneComposer EMPTY mode has no foreground words", () => {
  const engine = new SceneComposer();
  const result = engine.compose(composeInput({
    activeLine: null,
    track: { ...baseTrack, syncMode: "EMPTY", lines: [], activeLineIndex: null },
  }));
  assert.ok(result);
  const foreground = foregroundOf(result);
  assert.ok(!foreground || foreground.words.length === 0);
  assert.ok(result.layers.find((l) => l.kind === "atmosphere"));
  assert.ok(result.layers.find((l) => l.kind === "depth"));
  assert.ok(result.layers.find((l) => l.kind === "light"));
});

test("SceneComposer respects small viewport anchors", () => {
  const engine = new SceneComposer();
  const line = makeLine(0, "small viewport test", 0);
  const result = engine.compose(composeInput({
    activeLine: line,
    viewSize: { width: 300, height: 200, dpr: 1 },
  }));
  const foreground = foregroundOf(result);
  assert.ok(foreground);
  assert.ok(foreground.words.length > 0);
  for (const w of foreground.words) {
    assert.ok(w.x >= 0 && w.x <= 300);
    assert.ok(w.y >= 0 && w.y <= 200);
    assert.ok(w.fontSize > 0);
  }
});

test("SceneComposer does not fabricate word timestamps", () => {
  const engine = new SceneComposer();
  const line = makeLine(0, "no timestamps here", undefined);
  const result = engine.compose(composeInput({ activeLine: line }));
  const foreground = foregroundOf(result);
  assert.ok(foreground);
  for (const w of foreground.words) {
    assert.equal(w.word.startMs, undefined);
    assert.equal(w.word.endMs, undefined);
    assert.equal(w.word.source, "synthetic");
  }
});

test("SceneComposer layers are in correct z-order", () => {
  const engine = new SceneComposer();
  const line = makeLine(0, "test layer order", 0);
  const result = engine.compose(composeInput({ activeLine: line }));
  const zIndices = result.layers.map((l) => l.zIndex);
  for (let i = 1; i < zIndices.length; i += 1) {
    assert.ok(zIndices[i] >= zIndices[i - 1]);
  }
});

test("SceneComposer atmosphere has no words", () => {
  const engine = new SceneComposer();
  const line = makeLine(0, "test atmosphere", 0);
  const result = engine.compose(composeInput({ activeLine: line }));
  const atmosphere = result.layers.find((l) => l.kind === "atmosphere");
  assert.ok(atmosphere);
  assert.equal(atmosphere.words.length, 0);
  assert.ok(atmosphere.background);
});

test("SceneComposer cache returns same object for same input", () => {
  const engine = new SceneComposer();
  const line = makeLine(0, "cache test", 0);
  const input = composeInput({ activeLine: line });
  const a = engine.compose(input);
  const b = engine.compose(input);
  assert.equal(a, b);
});
