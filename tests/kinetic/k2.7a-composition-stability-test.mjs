// K2.7a composition stability regression tests.
// Verifies the audit's P-1 fix: the composition of the active lyric line is a
// pure function of (track, line, viewport, theme, motion preference) and can
// never change because of audio energy, cache pressure or seed re-derivation.
// Audio may still drive allowed visual effects (light), never geometry.

import assert from "node:assert/strict";
import { test } from "node:test";
import { SceneComposer } from "../../src/kinetic/scene-composer.ts";
import { KineticController } from "../../src/kinetic/kinetic-controller.ts";

const measureText = (text, fontSize) => ({
  width: text.length * fontSize * 0.58,
  height: fontSize * 1.18,
});

const viewSize = { width: 1440, height: 900, dpr: 2 };

const theme = {
  accent: "#a78bfa",
  background: "#07050d",
  surface: "#0d0819",
  text: "#f5f3ff",
  mutedText: "#ddd6fe",
  glow: "rgba(167,139,250,0.30)",
};

const makeLine = (index, text) => ({
  index,
  text,
  words: text
    .split(/\s+/)
    .filter(Boolean)
    .map((token, i) => ({ text: token, indexInLine: i, source: "synthetic" })),
});

const makeTrack = (texts, activeIndex = 0) => ({
  trackId: "stability-artist|stability-song",
  trackName: "Stability Song",
  artistName: "Stability Artist",
  albumName: "Stability Album",
  source: "LIVE",
  syncMode: "LINE_SYNC",
  hasRealWordSync: false,
  plain: texts.join("\n"),
  lines: texts.map((text, index) => makeLine(index, text)),
  activeLineIndex: activeIndex,
  updatedAt: 0,
});

const audioFor = (energy) => ({
  low: energy,
  mid: energy * 0.8,
  high: energy * 0.5,
  rms: energy * 0.7,
  peak: energy,
  energy,
  transient: energy > 0.5 ? 1 : 0,
  updatedAt: 1,
  stale: false,
});

const foregroundOf = (scene) =>
  scene.layers.find((layer) => layer.kind === "foreground");

const layoutSnapshot = (scene) => {
  const words = foregroundOf(scene)?.words ?? [];
  return JSON.stringify({
    shotId: scene.shotId,
    layoutId: scene.layoutId,
    focal: {
      cx: scene.focalBounds.cx,
      cy: scene.focalBounds.cy,
      hw: scene.focalBounds.halfWidth,
      hh: scene.focalBounds.halfHeight,
      rotation: scene.focalBounds.rotation,
    },
    cameraPlan: scene.cameraPlan,
    words: words.map((word) => [
      word.word.text,
      word.word.indexInLine,
      word.role,
      word.x,
      word.y,
      word.fontSize,
      word.rotate,
      word.scale,
      word.opacity,
      word.align,
      word.zIndex,
    ]),
  });
};

const composeFresh = (texts, index, energy, extra = {}) =>
  new SceneComposer().compose({
    track: makeTrack(texts, index),
    activeLine: makeLine(index, texts[index]),
    previousLine: null,
    nextLine: null,
    viewSize: extra.viewSize ?? viewSize,
    theme,
    audio: audioFor(energy),
    measureText,
    reducedMotion: extra.reducedMotion ?? false,
    strategy: extra.strategy,
    previousShot: extra.previousShot ?? null,
  });

// Drives the real controller at 60 fps with 30 fps audio, using a fake clock so
// the audio smoothing advances with realistic deltas.
function driveController({ texts, seedFrames, audioOf, startIndex = 0 }) {
  const realPerformance = globalThis.performance;
  let fakeNow = 0;
  const frames = [];
  try {
    globalThis.performance = { now: () => fakeNow, timeOrigin: 0 };
    const controller = new KineticController();
    controller.setViewSize(viewSize);
    controller.updatePlayback({ playing: true, source: "LIVE", positionMs: 0 });
    controller.updateTrack({
      source: "LIVE",
      timeline: {
        kind: "timed",
        lines: texts.map((text, i) => ({ text, startTime: i * 4, endTime: (i + 1) * 4 })),
        plain: texts.join("\n"),
        hasWordSync: false,
      },
      activeIndex: startIndex,
      plainText: texts.join("\n"),
      state: "FOUND",
      trackName: "Stability Song",
      artistName: "Stability Artist",
      albumName: "Stability Album",
      durationMs: texts.length * 4000,
    });

    let sequence = 0;
    for (let frame = 0; frame < seedFrames; frame += 1) {
      fakeNow = (frame * 1000) / 60;
      if (frame % 2 === 0) {
        controller.updateAudio({
          sequence: sequence += 1,
          timestampMs: Math.round(fakeNow),
          ...audioFor(audioOf(frame)),
          source: "LIVE",
        });
      }
      frames.push(controller.tick(fakeNow, measureText));
    }
  } finally {
    globalThis.performance = realPerformance;
  }
  return frames;
}

test("audio energy from 0 to 1 never changes the layout of the same line", () => {
  const texts = ["we drift into the night", "hold the line"];
  const reference = layoutSnapshot(composeFresh(texts, 0, 0));
  for (let step = 0; step <= 20; step += 1) {
    const energy = step / 20;
    const scene = composeFresh(texts, 0, energy);
    assert.equal(
      layoutSnapshot(scene),
      reference,
      `layout changed at energy ${energy.toFixed(2)}`,
    );
  }
});

test("audio energy never changes the focal word or the mirrored side", () => {
  const texts = ["hold the line", "stay"];
  for (let index = 0; index < texts.length; index += 1) {
    const quiet = composeFresh(texts, index, 0.02);
    const loud = composeFresh(texts, index, 0.98);
    const quietWords = foregroundOf(quiet).words;
    const loudWords = foregroundOf(loud).words;
    const focalOf = (scene) =>
      (foregroundOf(scene)?.words ?? []).find(
        (word) => word.role === "display" || word.role === "accent",
      );
    assert.equal(focalOf(quiet).word.text, focalOf(loud).word.text);
    assert.equal(focalOf(quiet).x, focalOf(loud).x);
    assert.equal(quiet.shotId, loud.shotId);
    assert.deepEqual(
      quietWords.map((word) => word.x),
      loudWords.map((word) => word.x),
    );
  }
});

test("cache pressure and eviction never change an already built composition", () => {
  const texts = ["gold on the wire", "slow burn"];
  const composer = new SceneComposer();
  const input = {
    track: makeTrack(texts, 0),
    activeLine: makeLine(0, texts[0]),
    previousLine: null,
    nextLine: null,
    viewSize,
    theme,
    audio: audioFor(0.4),
    measureText,
    reducedMotion: false,
  };
  const first = layoutSnapshot(composer.compose(input));

  // Overflow the composer cache with many distinct keys (way beyond its cap).
  for (let index = 0; index < 240; index += 1) {
    composer.compose({
      ...input,
      activeLine: makeLine(index, `filler line number ${index}`),
      viewSize: { width: 900 + index, height: 600 + (index % 40), dpr: 1 },
      audio: audioFor((index % 10) / 10),
    });
  }
  const afterPressure = layoutSnapshot(composer.compose(input));

  // A defensive clear() must not leak into the next build either, especially
  // when the rebuild happens while the live audio energy is different from the
  // energy the composition was first built with.
  composer.clear();
  const afterClear = layoutSnapshot(
    composer.compose({ ...input, audio: audioFor(0.95) }),
  );
  const afterSecondPressure = layoutSnapshot(
    composer.compose({ ...input, audio: audioFor(0.05) }),
  );

  assert.equal(afterPressure, first);
  assert.equal(afterClear, first);
  assert.equal(afterSecondPressure, first);
});

test("a real line change still picks a new composition and animates a transition", () => {
  // Advance through a genuine line change by moving to the next line index.
  const realPerformance = globalThis.performance;
  let fakeNow = 100000;
  let sceneAfterChange;
  let firstShot;
  let firstLayout;
  try {
    globalThis.performance = { now: () => fakeNow, timeOrigin: 0 };
    const controller = new KineticController();
    controller.setViewSize(viewSize);
    controller.updatePlayback({ playing: true, source: "LIVE", positionMs: 0 });
    const texts = ["we drift into the night", "hold the line", "gold on the wire"];
    const timeline = {
      kind: "timed",
      lines: texts.map((text, i) => ({ text, startTime: i * 4, endTime: (i + 1) * 4 })),
      plain: texts.join("\n"),
      hasWordSync: false,
    };
    const trackArgs = (activeIndex) => ({
      source: "LIVE",
      timeline,
      activeIndex,
      plainText: texts.join("\n"),
      state: "FOUND",
      trackName: "Stability Song",
      artistName: "Stability Artist",
      albumName: "Stability Album",
      durationMs: 12000,
    });
    controller.updateTrack(trackArgs(0));
    for (let frame = 0; frame < 30; frame += 1) {
      fakeNow += 16.7;
      const settled = controller.tick(fakeNow, measureText);
      firstShot = settled.scene.shotId;
      firstLayout = layoutSnapshot(settled.scene);
    }
    controller.updateTrack(trackArgs(1));
    for (let frame = 0; frame < 3; frame += 1) {
      fakeNow += 16.7;
      sceneAfterChange = controller.tick(fakeNow, measureText);
    }
  } finally {
    globalThis.performance = realPerformance;
  }

  assert.notEqual(sceneAfterChange.scene.transition.kind, "none");
  assert.equal(sceneAfterChange.track.activeLineIndex, 1);
  assert.notEqual(sceneAfterChange.scene.shotId, firstShot);
  assert.notEqual(layoutSnapshot(sceneAfterChange.scene), firstLayout);
});

test("the active line is layout-stable while audio swings across the full range", () => {
  const texts = ["we drift into the night", "hold the line", "say it again"];
  const frames = driveController({
    texts,
    seedFrames: 240,
    // Hard alternation across the entire normalized range, including the
    // former energy-tier boundaries (0.25 and 0.75) that used to re-layout.
    audioOf: (frame) => (Math.floor(frame / 12) % 2 === 0 ? 0.02 : 0.99),
  });
  const usable = frames.filter((state) => state.scene.shotId !== "EMPTY");
  assert.ok(usable.length > 100);
  const reference = layoutSnapshot(usable[0].scene);
  for (const state of usable) {
    assert.equal(
      layoutSnapshot(state.scene),
      reference,
      "active composition changed without a line change",
    );
  }
});

test("shot diversity across lines is preserved without audio input", () => {
  const texts = [
    "we drift into the night",
    "hold the line",
    "gold on the wire",
    "slow burn",
    "all the city lights",
    "stay",
    "say it again",
    "a very long line that keeps going and going through the empty city streets tonight",
  ];
  const shots = new Set();
  for (let index = 0; index < texts.length; index += 1) {
    shots.add(composeFresh(texts, index, 0).shotId);
    shots.add(composeFresh(texts, index, 1).shotId);
  }
  assert.ok(shots.size >= 4, `expected at least 4 distinct shots, got ${shots.size}`);
});
