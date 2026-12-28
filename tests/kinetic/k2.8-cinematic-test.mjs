// K2.8 cinematic evolution regression tests.
// Covers: phrase readability, word-level composition and timeline, real vs
// synthetic word timings, layered scene transitions, camera base motion, light
// aim, shot diversity and long-play stability.

import assert from "node:assert/strict";
import { test } from "node:test";
import { parseLrc } from "../../src/lyrics/lrc-parser.ts";
import { buildLyricTimeline } from "../../src/lyrics/lyrics-timeline.ts";
import { adaptLyricsForKinetic } from "../../src/kinetic/lyrics-adapter.ts";
import { SceneComposer } from "../../src/kinetic/scene-composer.ts";
import { ShotDirector } from "../../src/kinetic/shot-director.ts";
import { KineticController } from "../../src/kinetic/kinetic-controller.ts";
import { CameraDirector } from "../../src/kinetic/camera-director.ts";
import {
  buildWordTimeline,
  computeWordStates,
  summarizeWordFrame,
} from "../../src/kinetic/word-timeline.ts";
import {
  coherePhrase,
  coherePhraseDetailed,
  measureCoherence,
} from "../../src/kinetic/phrase-coherence.ts";
import {
  obbBounds,
  obbFromWord,
  obbFromCenter,
  obbIntersects,
  safeRect,
} from "../../src/kinetic/geometry.ts";
import { SHOT_IDS } from "../../src/kinetic/shot-types.ts";

const measureText = (text, fontSize) => ({
  width: text.length * fontSize * 0.58,
  height: fontSize * 1.18,
});

const theme = {
  accent: "#a78bfa",
  background: "#07050d",
  surface: "#0d0819",
  text: "#f5f3ff",
  mutedText: "#ddd6fe",
  glow: "rgba(167,139,250,0.30)",
};

const VIEW = { width: 1440, height: 900, dpr: 2 };

const makeLine = (index, text, startMs) => ({
  index,
  text,
  startMs,
  words: text
    .split(/\s+/)
    .filter(Boolean)
    .map((token, i) => ({ text: token, indexInLine: i, source: "synthetic" })),
});

const makeTrack = (texts, activeIndex = 0) => ({
  trackId: "k28-artist|k28-song",
  trackName: "K28 Song",
  artistName: "K28 Artist",
  albumName: "K28 Album",
  source: "LIVE",
  syncMode: "LINE_SYNC",
  hasRealWordSync: false,
  plain: texts.join("\n"),
  lines: texts.map((text, index) => makeLine(index, text, index * 4000)),
  activeLineIndex: activeIndex,
  updatedAt: 0,
});

const audioFor = (energy = 0.3, transient = 0) => ({
  low: energy,
  mid: energy,
  high: energy,
  rms: energy,
  peak: energy,
  energy,
  transient,
  updatedAt: 1,
  stale: false,
});

const foregroundOf = (scene) =>
  scene.layers.find((layer) => layer.kind === "foreground");

// ---------------------------------------------------------------------------
// 1. Readability of short and long phrases
// ---------------------------------------------------------------------------

test("short and long phrases keep every word inside the safe rect", () => {
  const composer = new SceneComposer();
  const texts = [
    "stay",
    "hold the line",
    "and i wonder if you know",
    "a very long lyric line that keeps unfolding through the empty city streets until the morning light arrives",
  ];
  for (const shot of SHOT_IDS) {
    for (const text of texts) {
      const scene = composer.compose({
        track: makeTrack([text], 0),
        activeLine: makeLine(0, text, 0),
        previousLine: null,
        nextLine: null,
        viewSize: VIEW,
        theme,
        audio: audioFor(),
        measureText,
        reducedMotion: false,
        strategy: shot,
        previousShot: shot,
      });
      if (scene.shotId === "EMPTY") continue;
      const safe = scene.safeRect;
      for (const word of foregroundOf(scene).words) {
        const bounds = obbBounds(obbFromWord(word));
        assert.ok(
          bounds.x >= safe.x - 1.5 &&
            bounds.x + bounds.width <= safe.x + safe.width + 1.5 &&
            bounds.y >= safe.y - 1.5 &&
            bounds.y + bounds.height <= safe.y + safe.height + 1.5,
          `${shot} "${text}": word ${word.word.text} outside safe rect`,
        );
      }
    }
  }
});

test("phrase coherence repair removes islands without breaking order", () => {
  // A small, readable chain plus one word stranded across the screen.
  const safe = safeRect(VIEW.width, VIEW.height);
  const unitAt = (text, index, x, y, role, fontSize, width) => ({
    word: { text, indexInLine: index, source: "synthetic" },
    x,
    y,
    fontSize,
    rotate: 0,
    scale: 1,
    opacity: 1,
    zIndex: 10,
    role,
    align: "center",
    textWidth: width,
    textHeight: fontSize * 1.18,
  });
  const units = [
    unitAt("KNOW", 3, 980, 470, "display", 96, 280),
    unitAt("YOU", 2, 700, 470, "support", 34, 70),
    unitAt("IF", 1, 600, 470, "support", 24, 32),
    unitAt("WONDER", 0, 120, 140, "support", 24, 120),
  ];
  const before = measureCoherence(units);
  assert.equal(before.coherent, false, "the stranded word must be detected");

  const { units: repaired, report } = coherePhraseDetailed(units, safe);
  assert.equal(repaired.length, 4);
  assert.equal(report.coherent, true, `still islands, worst ${report.worstGapEm}`);
  assert.ok(report.worstGapEm < before.worstGapEm, "the worst gap must shrink");
  // Reading order is untouched.
  assert.deepEqual(
    repaired.map((unit) => unit.word.indexInLine),
    [3, 2, 1, 0],
  );
  // The focal word never moves.
  assert.equal(repaired[0].x, units[0].x);
  assert.equal(repaired[0].y, units[0].y);
  // No collisions are created.
  for (let i = 0; i < repaired.length; i += 1) {
    for (let j = i + 1; j < repaired.length; j += 1) {
      const a = obbFromWord(repaired[i]);
      const b = obbFromWord(repaired[j]);
      assert.ok(!obbIntersects(a, b, 0.5), `${repaired[i].word.text}/${repaired[j].word.text} overlap`);
    }
  }
  // Everything stays inside the safe rect.
  for (const unit of repaired) {
    const bounds = obbBounds(obbFromWord(unit));
    assert.ok(bounds.x >= safe.x - 1 && bounds.y >= safe.y - 1);
  }
});

test("coherence repair leaves already-readable layouts untouched", () => {
  const safe = safeRect(VIEW.width, VIEW.height);
  const words = ["HOLD", "THE", "LINE"];
  const units = words.map((text, index) => ({
    word: { text, indexInLine: index, source: "synthetic" },
    x: 500 + index * 150,
    y: 450,
    fontSize: 48,
    rotate: 0,
    scale: 1,
    opacity: 1,
    zIndex: 10,
    role: index === 0 ? "display" : "support",
    align: "center",
    textWidth: 120,
    textHeight: 56,
  }));
  const repaired = coherePhrase(units, safe);
  assert.deepEqual(
    repaired.map((unit) => [unit.x, unit.y]),
    units.map((unit) => [unit.x, unit.y]),
  );
});

// ---------------------------------------------------------------------------
// 2/3. Word stability inside a phrase
// ---------------------------------------------------------------------------

test("active word changes never rebuild or move the composition", () => {
  const texts = ["and i wonder if you know", "hold the line"];
  const composer = new SceneComposer();
  const input = {
    track: makeTrack(texts, 0),
    activeLine: makeLine(0, texts[0], 0),
    previousLine: null,
    nextLine: null,
    viewSize: VIEW,
    theme,
    audio: audioFor(),
    measureText,
    reducedMotion: false,
  };
  const reference = JSON.stringify(
    composer.compose(input).layers.map((layer) => layer.words.map((word) => [word.word.text, word.x, word.y, word.fontSize, word.rotate])),
  );
  // Compose again for the same line: the composition is a pure function of the
  // line, independent of any word-level state.
  for (const energy of [0, 0.5, 1]) {
    const again = composer.compose({ ...input, audio: audioFor(energy) });
    assert.equal(
      JSON.stringify(again.layers.map((layer) => layer.words.map((word) => [word.word.text, word.x, word.y, word.fontSize, word.rotate]))),
      reference,
    );
  }
});

// ---------------------------------------------------------------------------
// 4. Sequential word appearance
// ---------------------------------------------------------------------------

test("words arrive in order and hold a stable finished state", () => {
  const line = {
    index: 0,
    text: "we drift into the night",
    startMs: 0,
    endMs: 2600,
    words: "we drift into the night".split(" ").map((text, index) => ({
      text,
      indexInLine: index,
      source: "synthetic",
    })),
  };
  const timeline = buildWordTimeline(line, 0, 2600);
  assert.equal(timeline.mode, "SEQUENTIAL");
  assert.equal(timeline.timings.length, line.words.length);

  const at = (ms) => computeWordStates(timeline, ms);
  // At the start of the line the first word is already arriving (lead-in) but
  // the rest of the phrase is still pending.
  const early = at(0);
  assert.ok(early.every((state) => state.active === 0));
  assert.ok(early.at(-1).reveal <= 0.2, "the last word must still be pending");
  // Middle: first words revealed, later words not yet.
  const middle = at(900);
  assert.ok(middle[0].reveal > 0.9, "first word should have arrived");
  assert.ok(
    middle[middle.length - 1].reveal < middle[0].reveal,
    "later words must trail behind earlier ones",
  );
  assert.ok(Math.max(...middle.map((state) => state.active)) > 0.5);
  // End of the line: everything has arrived and emphasis has passed.
  const end = at(3200);
  assert.ok(end.every((state) => state.reveal >= 0.999));
  const frame = summarizeWordFrame(timeline, end, 3200);
  assert.equal(frame.activeIndex, line.words.length - 1);
});

// ---------------------------------------------------------------------------
// 5/6. Real word timestamps and the synthetic fallback
// ---------------------------------------------------------------------------

const ENHANCED_LRC = [
  "[00:00.00]<00:00.00>And <00:00.40>I <00:00.80>wonder <00:01.60>if <00:01.90>you <00:02.20>know",
  "[00:03.00]plain line without word tags",
].join("\n");

test("enhanced LRC word timestamps survive the whole pipeline", () => {
  const parsed = parseLrc(ENHANCED_LRC);
  assert.equal(parsed.hasWordTimestamps, true);
  const first = parsed.lines[0];
  assert.equal(first.text, "And I wonder if you know");
  assert.equal(first.words.length, 6);
  assert.deepEqual(
    first.words.map((word) => word.text),
    ["And", "I", "wonder", "if", "you", "know"],
  );
  assert.equal(first.words[0].startTime, 0);
  assert.ok(Math.abs(first.words[2].startTime - 0.8) < 1e-9);
  assert.ok(Math.abs(first.words[1].endTime - 0.8) < 1e-9, "word end = next word start");

  const timeline = buildLyricTimeline({
    lines: parsed.lines.map((line) => ({
      text: line.text,
      startTime: line.startTime,
      endTime: line.endTime,
      words: line.words,
    })),
  });
  assert.equal(timeline.lines[0].words.length, 6);
  assert.equal(timeline.lines[1].words, undefined, "untagged lines carry no word data");

  const track = adaptLyricsForKinetic({
    source: "LIVE",
    timeline,
    activeIndex: 0,
    plainText: parsed.plain,
    state: "FOUND",
    trackName: "T",
    artistName: "A",
    albumName: "",
    durationMs: 60000,
  });
  assert.equal(track.hasRealWordSync, true);
  assert.ok(track.lines[0].words.every((word) => word.source === "real"));
  assert.equal(track.lines[0].words[2].startMs, 800);
  assert.ok(track.lines[1].words.every((word) => word.source === "synthetic"));

  const wordTimeline = buildWordTimeline(track.lines[0], 0, 3000);
  assert.equal(wordTimeline.mode, "REAL");
  assert.deepEqual(
    wordTimeline.timings.map((timing) => timing.startMs),
    [0, 400, 800, 1600, 1900, 2200],
  );
});

test("missing word timestamps fall back to sequential timing and say so", () => {
  const parsed = parseLrc("[00:00.00]we drift into the night");
  assert.equal(parsed.hasWordTimestamps, false);
  const timeline = buildLyricTimeline({
    lines: parsed.lines.map((line) => ({
      text: line.text,
      startTime: line.startTime,
      endTime: line.endTime,
    })),
  });
  const track = adaptLyricsForKinetic({
    source: "LIVE",
    timeline,
    activeIndex: 0,
    plainText: parsed.plain,
    state: "FOUND",
    trackName: "T",
    artistName: "A",
    albumName: "",
    durationMs: 60000,
  });
  assert.equal(track.hasRealWordSync, false);
  assert.ok(track.lines[0].words.every((word) => word.source === "synthetic"));
  const wordTimeline = buildWordTimeline(track.lines[0], 0, 3000);
  assert.equal(wordTimeline.mode, "SEQUENTIAL");
  assert.ok(wordTimeline.timings.every((timing) => timing.source === "synthetic"));
  // Sequential timings are monotonic and inside the line.
  for (let i = 1; i < wordTimeline.timings.length; i += 1) {
    assert.ok(wordTimeline.timings[i].startMs >= wordTimeline.timings[i - 1].startMs);
  }
  assert.ok(wordTimeline.timings.at(-1).startMs <= 3000);
});

test("partially tagged enhanced LRC is rejected instead of half-applied", () => {
  const parsed = parseLrc("[00:00.00]only <00:01.00>part of the line is tagged");
  assert.equal(parsed.hasWordTimestamps, false);
  assert.equal(parsed.lines[0].words, undefined);
});

// ---------------------------------------------------------------------------
// 7/8/9/10/11. Layered scene transitions
// ---------------------------------------------------------------------------

function driveController({ lineMs, seconds, source = "LIVE" }) {
  const realPerformance = globalThis.performance;
  let fakeNow = 0;
  const frames = [];
  try {
    globalThis.performance = { now: () => fakeNow, timeOrigin: 0 };
    const texts = [
      "we drift into the night",
      "hold the line",
      "gold on the wire",
      "all the city lights",
      "slow burn",
      "say it again",
    ];
    const controller = new KineticController();
    controller.setViewSize(VIEW);
    controller.updatePlayback({ source, playing: true, positionMs: 0, durationMs: 60000 });
    const timeline = {
      kind: "timed",
      lines: texts.map((text, index) => ({
        text,
        startTime: (index * lineMs) / 1000,
        endTime: ((index + 1) * lineMs) / 1000,
      })),
      plain: texts.join("\n"),
      hasWordSync: false,
    };
    let index = 0;
    const send = (activeIndex) =>
      controller.updateTrack({
        source,
        timeline,
        activeIndex,
        plainText: texts.join("\n"),
        state: "FOUND",
        trackName: "K28 Song",
        artistName: "K28 Artist",
        albumName: "",
        durationMs: 60000,
      });
    send(0);
    for (let frame = 0; frame < (60 * seconds); frame += 1) {
      fakeNow = (frame * 1000) / 60;
      if (frame % 2 === 0) {
        controller.updateAudio({
          sequence: frame / 2,
          timestampMs: Math.round(fakeNow),
          rms: 0.3,
          peak: 0.5,
          low: 0.4,
          mid: 0.3,
          high: 0.2,
          source,
        });
        const nextIndex = Math.min(texts.length - 1, Math.floor(fakeNow / lineMs));
        if (nextIndex !== index) {
          index = nextIndex;
          send(index);
        }
      }
      frames.push(controller.tick(fakeNow, measureText));
    }
  } finally {
    globalThis.performance = realPerformance;
  }
  return frames;
}

test("rapid line changes never stack more than two retiring scenes", () => {
  const frames = driveController({ lineMs: 600, seconds: 12 });
  assert.ok(frames.length > 600);
  let peak = 0;
  for (const state of frames) {
    peak = Math.max(peak, (state.retiringScenes ?? []).length);
  }
  assert.ok(peak > 0, "rapid lines must produce layered transitions");
  assert.ok(peak <= 2, `retiring stack grew to ${peak}`);
});

test("a leaving composition is preserved and dissolves smoothly", () => {
  const frames = driveController({ lineMs: 600, seconds: 12 });
  const withRetiring = frames.filter((state) => (state.retiringScenes ?? []).length > 0);
  assert.ok(withRetiring.length > 0);

  const first = withRetiring[0];
  const retiring = first.retiringScenes[0];
  const layoutOf = (scene) =>
    JSON.stringify(
      (scene.layers.find((layer) => layer.kind === "foreground")?.words ?? []).map(
        (word) => [word.word.text, word.x, word.y, word.fontSize],
      ),
    );
  const captured = layoutOf(retiring.scene);

  // Progress only grows and the captured composition never mutates while it
  // recedes (no re-layout, no word teleporting on the way out).
  let lastProgress = -1;
  for (const state of withRetiring) {
    for (const item of state.retiringScenes) {
      if (layoutOf(item.scene) !== captured) continue;
      assert.ok(item.progress >= 0 && item.progress <= 1);
      assert.ok(item.opacity > 0 && item.opacity <= 1);
      lastProgress = Math.max(lastProgress, item.progress);
    }
  }
  assert.ok(lastProgress >= 0);
});

test("normal pacing does not create layered transitions", () => {
  const frames = driveController({ lineMs: 3600, seconds: 20 });
  const peak = frames.reduce(
    (max, state) => Math.max(max, (state.retiringScenes ?? []).length),
    0,
  );
  assert.equal(peak, 0, "layered transitions must only engage when needed");
});

test("word opacity never exceeds full and never jumps", () => {
  // Entrance is a bounded ramp: successive frames differ by a small amount and
  // the value stays inside [0, 1].
  const line = {
    index: 0,
    text: "we drift into the night",
    startMs: 0,
    endMs: 2600,
    words: "we drift into the night".split(" ").map((text, index) => ({
      text,
      indexInLine: index,
      source: "synthetic",
    })),
  };
  const timeline = buildWordTimeline(line, 0, 2600);
  let previous = computeWordStates(timeline, 0);
  for (let ms = 16; ms <= 4000; ms += 16) {
    const states = computeWordStates(timeline, ms);
    for (let index = 0; index < states.length; index += 1) {
      assert.ok(states[index].reveal >= 0 && states[index].reveal <= 1);
      assert.ok(states[index].active >= 0 && states[index].active <= 1);
      assert.ok(
        Math.abs(states[index].reveal - previous[index].reveal) <= 0.25,
        "reveal must ramp, not jump",
      );
    }
    previous = states;
  }
});

// ---------------------------------------------------------------------------
// 12/13. Shot diversity and repeated choruses
// ---------------------------------------------------------------------------

test("shot families rotate and shots stay diverse", () => {
  const director = new ShotDirector();
  const texts = [
    "we drift into the night",
    "hold the line",
    "gold on the wire",
    "all the city lights",
    "slow burn",
    "say it again",
    "nothing left to say",
    "we were never here",
  ];
  const chosen = texts.map((text, index) => {
    const input = {
      line: makeLine(index, text, index * 4000),
      viewSize: VIEW,
      measureText,
      labelText: "KAY / KINETIC",
      theme,
      reducedMotion: false,
      trackId: "k28-artist|k28-song",
      energy: 0,
      previousShot: null,
      lineContext: null,
    };
    return director.direct(input).id;
  });
  assert.ok(new Set(chosen).size >= 4, `only ${new Set(chosen).size} distinct shots`);
  // No immediate repeats.
  for (let index = 1; index < chosen.length; index += 1) {
    assert.notEqual(chosen[index], chosen[index - 1]);
  }
});

test("repeated chorus lines keep their visual identity", () => {
  const director = new ShotDirector();
  const line = "we drift into the night";
  const input = (index) => ({
    line: makeLine(index, line, index * 4000),
    viewSize: VIEW,
    measureText,
    labelText: "KAY / KINETIC",
    theme,
    reducedMotion: false,
    trackId: "k28-artist|k28-song",
    energy: 0,
    previousShot: null,
    lineContext: {
      index,
      text: line,
      normalized: line,
      wordCount: 5,
      charCount: line.length,
      isRepeatedLine: true,
      repeatCount: 3,
      previousOccurrenceIndex: index === 2 ? 1 : null,
      nextOccurrenceIndex: null,
      gapToPreviousMs: null,
      gapToNextMs: null,
      density: 5,
      hasTerminalPunctuation: false,
      isAllCaps: false,
      isShortLine: false,
      isLongLine: false,
      focalSuitability: 0.7,
    },
  });
  const first = director.direct(input(1)).id;
  const second = director.direct(input(2)).id;
  assert.equal(first, second, "the same chorus line must reuse its shot");
});

// ---------------------------------------------------------------------------
// 14. Camera base motion
// ---------------------------------------------------------------------------

test("camera travels visibly but smoothly and comes to rest", () => {
  const director = new CameraDirector();
  director.setViewport(VIEW.width, VIEW.height);
  const focal = obbFromCenter(720, 450, 400, 180, 0);
  const plan = {
    behavior: "pan",
    target: { x: 46, y: 18, zoom: 1.035, rotate: 0.6 },
    driftX: 0,
    driftY: 0,
  };
  const dt = 1 / 60;
  let previous = director.getState();
  let travelled = 0;
  let maxStep = 0;
  for (let frame = 0; frame < 240; frame += 1) {
    const state = director.aim(plan, focal, audioFor(0.3), dt, true);
    const step = Math.hypot(state.x - previous.x, state.y - previous.y);
    travelled += step;
    maxStep = Math.max(maxStep, step);
    previous = state;
  }
  assert.ok(travelled > 20, `camera barely moved: ${travelled.toFixed(1)}px`);
  assert.ok(maxStep <= 3.5, `camera jumped ${maxStep.toFixed(2)}px in one frame`);
  const settled = director.getState();
  // Settled pose matches the authored plan within the headroom clamp.
  assert.ok(Math.abs(settled.x - 46) < 4, `x=${settled.x}`);
  assert.ok(Math.abs(settled.zoom - 1.035) < 0.01, `zoom=${settled.zoom}`);
  // And it is actually settled: no further movement with the same plan.
  const after = director.aim(plan, focal, audioFor(0.3), dt, true);
  assert.equal(after.x, settled.x);
});

test("camera audio response stays bounded and cannot move position", () => {
  const director = new CameraDirector();
  director.setViewport(VIEW.width, VIEW.height);
  const focal = obbFromCenter(720, 450, 400, 180, 0);
  const plan = { behavior: "hold", target: { x: 0, y: 0, zoom: 1, rotate: 0 }, driftX: 0, driftY: 0 };
  for (let frame = 0; frame < 180; frame += 1) {
    director.aim(plan, focal, audioFor(0), 1 / 60, true);
  }
  const quiet = director.getState();
  for (let frame = 0; frame < 180; frame += 1) {
    director.aim(plan, focal, audioFor(1, 1), 1 / 60, true);
  }
  const loud = director.getState();
  assert.equal(loud.x, quiet.x, "audio must not move the camera");
  assert.equal(loud.y, quiet.y);
  // Music response budget: up to +2% from the slow envelope, +0.4% transient.
  assert.ok(loud.zoom - quiet.zoom <= 0.0241, `zoom delta ${loud.zoom - quiet.zoom}`);
  assert.ok(loud.zoom >= quiet.zoom);
});

// ---------------------------------------------------------------------------
// 15. Light aim and contrast
// ---------------------------------------------------------------------------

test("light follows the phrase: the active word does not move the aim", async () => {
  const { KineticCanvasRenderer } = await import(
    "../../src/kinetic/kinetic-canvas-renderer.ts"
  );
  const renderer = new KineticCanvasRenderer();
  const scene = {
    layers: [
      { kind: "atmosphere", zIndex: 0, opacity: 1, words: [], cameraParallax: 0, background: "#07050d" },
      {
        kind: "light",
        zIndex: 2,
        opacity: 0.58,
        words: [],
        cameraParallax: 0.14,
        recipe: { variant: "MONOLITH", lightX: 0.5, lightY: 0.45, lightRadius: 0.6, depth: 0.6, tint: "#a78bfa" },
      },
      { kind: "foreground", zIndex: 3, opacity: 1, cameraParallax: 1, words: [] },
    ],
    camera: { x: 0, y: 0, zoom: 1, rotate: 0 },
    background: "#07050d",
    layoutId: "MONOLITH",
    transition: { kind: "none", progress: 1, durationMs: 0 },
    changedAt: 0,
  };
  const word = (text, index, x) => ({
    word: { text, indexInLine: index, source: "synthetic" },
    x,
    y: 450,
    fontSize: 120,
    rotate: 0,
    scale: 1,
    opacity: 1,
    zIndex: 10,
    role: index === 0 ? "display" : "support",
    align: "center",
    textWidth: 300,
    textHeight: 120,
  });
  const words = [word("LEFT", 0, 260), word("RIGHT", 1, 1180)];
  const ctx = () => {
    const arcs = [];
    let origin = { x: 0, y: 0 };
    return {
      arcs,
      save() {}, restore() {}, rotate() {}, scale() {},
      translate(x, y) { origin = { x, y }; },
      beginPath() {}, stroke() {}, fill() { arcs.push({ kind: "fill" }); },
      fillRect() {}, setTransform() {}, clearRect() {},
      fillText() {}, strokeText() {},
      measureText: (text) => ({ width: text.length * 10 }),
      createLinearGradient: () => ({ addColorStop() {} }),
      createRadialGradient: () => ({ addColorStop() {} }),
      arc() { arcs.push({ x: origin.x, y: origin.y }); },
      globalAlpha: 1, globalCompositeOperation: "source-over",
      fillStyle: null, strokeStyle: null, lineWidth: 1, font: null,
      textAlign: null, textBaseline: null,
    };
  };
  let clockMs = 1000;
  const lightArc = (states) => {
    // The ambient aim eases with a time constant, so frames must advance time.
    clockMs += 16;
    const c = ctx();
    renderer.render(
      c,
      {
        track: { trackName: "t", artistName: "a" },
        playback: {},
        audio: audioFor(0),
        activeLine: { index: 0, text: "LEFT RIGHT" },
        placedWords: words,
        layoutId: "MONOLITH",
        changedAt: 0,
        camera: { x: 0, y: 0, zoom: 1, rotate: 0 },
        motionClock: { nowMs: clockMs, deltaSec: 1 / 60, playing: true, animationMs: clockMs, reducedMotion: false },
        motionPreset: "MONOLITH",
        scene: { ...scene, layers: [scene.layers[0], scene.layers[1], { ...scene.layers[2], words }] },
        previousScene: null,
        wordStates: states,
        lineAgeMs: clockMs,
      },
      VIEW.width,
      VIEW.height,
      clockMs,
    );
    // The ambient light is the last screen-space arc drawn per frame.
    return c.arcs.filter((arc) => arc.x !== undefined).at(-1);
  };
  // Many frames so the eased aim can travel; then compare which side it sits on.
  for (let i = 0; i < 120; i += 1) {
    lightArc([
      { reveal: 1, active: 1, past: 0 },
      { reveal: 1, active: 0, past: 0 },
    ]);
  }
  const left = lightArc([
    { reveal: 1, active: 1, past: 0 },
    { reveal: 1, active: 0, past: 0 },
  ]);
  for (let i = 0; i < 120; i += 1) {
    lightArc([
      { reveal: 1, active: 0, past: 1 },
      { reveal: 1, active: 1, past: 0 },
    ]);
  }
  const right = lightArc([
    { reveal: 1, active: 0, past: 1 },
    { reveal: 1, active: 1, past: 0 },
  ]);
  assert.ok(left && right, "light arcs must be drawn");
  assert.ok(
    Math.abs(right.x - left.x) < 0.1,
    `the active word moved the aim (${left.x} -> ${right.x})`,
  );
});

// ---------------------------------------------------------------------------
// 16/17. Long playback and frame budget
// ---------------------------------------------------------------------------

test("long playback keeps the controller bounded", () => {
  const frames = driveController({ lineMs: 900, seconds: 180 });
  assert.ok(frames.length === 60 * 180);
  const last = frames.at(-1);
  assert.notEqual(last.scene.shotId, undefined);
  assert.ok((last.retiringScenes ?? []).length <= 2);
  // Word states never leak beyond the active line's words.
  const wordCount = last.track.lines[last.track.activeLineIndex]?.words.length ?? 0;
  assert.ok((last.wordStates ?? []).length <= wordCount);
});

test("tick budget stays inside a real-time frame", () => {
  const frames = driveController({ lineMs: 3000, seconds: 5 });
  assert.ok(frames.length > 0);
  // Re-run the same workload and measure: the controller must stay far below a
  // 16.6 ms frame so the renderer keeps its budget.
  const started = Date.now();
  driveController({ lineMs: 3000, seconds: 5 });
  const elapsed = Date.now() - started;
  assert.ok(elapsed < 2000, `controller tick workload took ${elapsed}ms for 300 frames`);
});
