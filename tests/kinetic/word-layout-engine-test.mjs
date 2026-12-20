import assert from "node:assert/strict";
import { test } from "node:test";
import { WordLayoutEngine } from "../../src/kinetic/word-layout-engine.ts";

const FONT_FAMILY = "Inter, Helvetica Neue, sans-serif";
const measureText = (text, fontSize) => {
  const width = text.length * fontSize * 0.58;
  const height = fontSize * 1.18;
  return { width, height };
};

const viewSize = { width: 800, height: 600, dpr: 1 };

const makeLine = (index, text) => {
  const words = text.split(/\s+/).filter(Boolean).map((t, i) => ({
      text: t,
      indexInLine: i,
      source: "synthetic",
  }));
  return { index, text, startMs: index * 5000, endMs: (index + 1) * 5000, words };
};

const layoutIds = new Set([
  "CENTER",
  "STACK",
  "FLOW",
  "HERO",
  "DIAGONAL",
  "COLUMN",
]);

test("layout is deterministic for the same line and canvas size", () => {
  const engine = new WordLayoutEngine();
  const line = makeLine(0, "hello world kinetic motion");
  const a = engine.layout({
    line,
    layoutId: null,
    viewSize,
    measureText,
    reducedMotion: false,
  });
  const b = engine.layout({
    line,
    layoutId: null,
    viewSize,
    measureText,
    reducedMotion: false,
  });

  assert.equal(a.layoutId, b.layoutId);
  assert.equal(a.words.length, b.words.length);
  for (let i = 0; i < a.words.length; i += 1) {
    assert.equal(a.words[i].word.text, b.words[i].word.text);
    assert.equal(a.words[i].x, b.words[i].x);
    assert.equal(a.words[i].y, b.words[i].y);
    assert.equal(a.words[i].fontSize, b.words[i].fontSize);
  }
  assert.ok(layoutIds.has(a.layoutId));
});

test("layout adapts to canvas resize", () => {
  const engine = new WordLayoutEngine();
  const line = makeLine(0, "resize me");
  const small = engine.layout({
    line,
    layoutId: null,
    viewSize: { width: 300, height: 200, dpr: 1 },
    measureText,
    reducedMotion: false,
  });
  const large = engine.layout({
    line,
    layoutId: null,
    viewSize: { width: 1200, height: 900, dpr: 1 },
    measureText,
    reducedMotion: false,
  });

  assert.ok(small.words.length === large.words.length);
  assert.ok(large.words[0].fontSize >= small.words[0].fontSize);
});

test("no word is placed outside the visible canvas", () => {
  const engine = new WordLayoutEngine();
  const line = makeLine(0, "a fairly long line of words to check clamping");

  for (const layoutId of layoutIds) {
    const result = engine.layout({
      line,
      layoutId,
      viewSize,
      measureText,
      reducedMotion: false,
    });
    assert.ok(layoutIds.has(result.layoutId));
    for (const w of result.words) {
      assert.ok(w.x >= 0 && w.x <= viewSize.width);
      assert.ok(w.y >= 0 && w.y <= viewSize.height);
      assert.ok(w.fontSize > 0);
      assert.ok(w.opacity > 0);
    }
  }
});

test("long line scales down safely", () => {
  const engine = new WordLayoutEngine();
  const line = makeLine(0, "w".repeat(200));
  const result = engine.layout({
    line,
    layoutId: null,
    viewSize,
    measureText,
    reducedMotion: false,
  });
  assert.ok(result.words.length > 0);
  for (const w of result.words) {
    assert.ok(w.x >= 0 && w.x <= viewSize.width);
    assert.ok(w.y >= 0 && w.y <= viewSize.height);
  }
});

test("empty line yields empty layout", () => {
  const engine = new WordLayoutEngine();
  const result = engine.layout({
    line: null,
    layoutId: null,
    viewSize,
    measureText,
    reducedMotion: false,
  });
  assert.equal(result.layoutId, "CENTER");
  assert.equal(result.words.length, 0);
});
