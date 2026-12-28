// K2.8.1 — typography scale and word timing correction, regression tests.
//
// Part 1: typographic scale. Part 2: the word-timing path end to end.
//
// Root cause covered here: the lyrics *display* layer used to rebuild every
// line as {text, startTime}, which silently dropped enhanced-LRC word timings
// and forced every track into derived (SEQUENTIAL) timing.

import assert from "node:assert/strict";
import { test } from "node:test";
import { parseLrc } from "../../src/lyrics/lrc-parser.ts";
import { buildLyricTimeline } from "../../src/lyrics/lyrics-timeline.ts";
import { resolveLyricsDisplay } from "../../src/lyrics/lyrics-display.ts";
import { CACHE_SCHEMA_VERSION } from "../../src/lyrics/lyrics-cache.ts";
import { adaptLyricsForKinetic } from "../../src/kinetic/lyrics-adapter.ts";
import { KineticController } from "../../src/kinetic/kinetic-controller.ts";
import { typeScaleFor } from "../../src/kinetic/typography.ts";
import {
  SUPPORT_MIN_SIZE,
  LABEL_MIN_SIZE,
} from "../../src/kinetic/display-policy.ts";
import { buildShot } from "../../src/kinetic/shot-library.ts";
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

const PHRASES = {
  short: "Hold the line",
  medium: "And I wonder if you know",
  long: "And every single street light knows the shape of everything we lost tonight",
};

const makeLine = (index, text, startMs) => ({
  index,
  text,
  startMs,
  words: text
    .split(/\s+/)
    .filter(Boolean)
    .map((token, i) => ({ text: token, indexInLine: i, source: "synthetic" })),
});

function planFor(shotId, text) {
  return buildShot(
    shotId,
    {
      line: makeLine(0, text, 0),
      viewSize: VIEW,
      measureText,
      labelText: "KAY / KINETIC",
      theme,
      reducedMotion: false,
    },
    20261217,
  );
}

function focalAndSupport(plan) {
  const focal = plan.units.find((unit) => unit.isFocal) ?? plan.focal;
  const support = plan.units.filter((unit) => !unit.isFocal);
  return { focal, support };
}

// ---------------------------------------------------------------------------
// 1. The focal word no longer takes over the frame
// ---------------------------------------------------------------------------

test("every shot keeps the focal word at or below 50% of the frame height", () => {
  for (const [label, text] of Object.entries(PHRASES)) {
    for (const shotId of SHOT_IDS) {
      const plan = planFor(shotId, text);
      const { focal } = focalAndSupport(plan);
      const share = focal.fontSize / VIEW.height;
      assert.ok(
        share <= 0.5,
        `${shotId} / ${label}: focal is ${(share * 100).toFixed(1)}% of the frame height`,
      );
      // The largest possible display in this scale is 520px; nothing may exceed it.
      assert.ok(focal.fontSize <= 520, `${shotId} / ${label}: focal ${focal.fontSize}px above the cap`);
    }
  }
});

test("the largest display size dropped by at least 20% for a short phrase", () => {
  const scale = typeScaleFor(VIEW.width, VIEW.height, 3);
  // K2.8 drew the focal word at 62% of the frame height (558px at 900px).
  const previous = VIEW.height * 0.62;
  assert.ok(
    scale.display <= previous * 0.8,
    `display ${scale.display}px is not at least 20% below the old ${previous}px`,
  );
  assert.ok(scale.display >= previous * 0.65, `display ${scale.display}px shrank further than 35%`);
});

test("the display scale adapts to phrase length instead of using one factor", () => {
  const short = typeScaleFor(VIEW.width, VIEW.height, 3).display;
  const long = typeScaleFor(VIEW.width, VIEW.height, 12).display;
  assert.ok(long < short, "a dense phrase must reserve less room for one word");
  assert.ok(short - long >= short * 0.08, "the adaptation must be visible, not cosmetic");
  // Never below a legible focal size.
  const tiny = typeScaleFor(VIEW.width, VIEW.height, 40).display;
  assert.ok(tiny >= 110, `display collapsed to ${tiny}px for a 40 word phrase`);
});

// ---------------------------------------------------------------------------
// 2. Supporting words stay readable
// ---------------------------------------------------------------------------

test("supporting words never render below the raised minimum", () => {
  assert.ok(SUPPORT_MIN_SIZE >= 13, `support floor is still ${SUPPORT_MIN_SIZE}px`);
  assert.ok(LABEL_MIN_SIZE >= 12, `label floor is still ${LABEL_MIN_SIZE}px`);
  const scale = typeScaleFor(1440, 900, 6);
  assert.ok(scale.support >= 18, `support scale ${scale.support}px is below the 18px floor`);
  assert.ok(scale.whisper >= 14, `whisper scale ${scale.whisper}px is below the 14px floor`);
});

test("supporting words render at a readable size in every shot", () => {
  for (const [label, text] of Object.entries(PHRASES)) {
    for (const shotId of SHOT_IDS) {
      const plan = planFor(shotId, text);
      const { support } = focalAndSupport(plan);
      for (const unit of support) {
        assert.ok(
          unit.fontSize >= SUPPORT_MIN_SIZE,
          `${shotId} / ${label}: "${unit.text}" renders at ${unit.fontSize}px`,
        );
      }
    }
  }
});

// ---------------------------------------------------------------------------
// 3. Hierarchy survives the rebalance
// ---------------------------------------------------------------------------

test("the focal word still dominates its phrase in every shot", () => {
  for (const [label, text] of Object.entries(PHRASES)) {
    for (const shotId of SHOT_IDS) {
      const plan = planFor(shotId, text);
      const { focal, support } = focalAndSupport(plan);
      if (support.length === 0) continue;
      const average = support.reduce((sum, unit) => sum + unit.fontSize, 0) / support.length;
      const ratio = focal.fontSize / average;
      assert.ok(
        ratio >= 2.2,
        `${shotId} / ${label}: focal/support ratio ${ratio.toFixed(2)} is subtitle-like`,
      );
    }
  }
});

// ---------------------------------------------------------------------------
// 4. Diversity and validity are preserved
// ---------------------------------------------------------------------------

test("all 13 shots stay selectable, valid and collision free", () => {
  assert.equal(SHOT_IDS.length, 13);
  const seen = new Set();
  for (const [label, text] of Object.entries(PHRASES)) {
    for (const shotId of SHOT_IDS) {
      const plan = planFor(shotId, text);
      assert.equal(plan.id, shotId, `${shotId} silently resolved to ${plan.id}`);
      assert.ok(plan.valid, `${shotId} / ${label}: invalid (${plan.issues.join("; ")})`);
      assert.equal(plan.fallback, false, `${shotId} / ${label} fell back`);
      seen.add(plan.id);
    }
  }
  assert.equal(seen.size, 13, "shot diversity was reduced");
});

test("no word is placed outside the viewport after the scale change", () => {
  for (const [label, text] of Object.entries(PHRASES)) {
    for (const shotId of SHOT_IDS) {
      const plan = planFor(shotId, text);
      for (const unit of plan.units) {
        const halfWidth = (unit.textWidth ?? unit.fontSize) / 2;
        const left = unit.x - halfWidth;
        const right = unit.x + halfWidth;
        assert.ok(
          left >= -VIEW.width * 0.06 && right <= VIEW.width * 1.06,
          `${shotId} / ${label}: "${unit.text}" spills to ${left.toFixed(0)}..${right.toFixed(0)}px`,
        );
      }
    }
  }
});

// ---------------------------------------------------------------------------
// 5. The lyrics display layer must not drop word timings (root cause)
// ---------------------------------------------------------------------------

const WORD_LRC = [
  "[00:00.00]<00:00.00>And <00:00.35>I <00:00.70>wonder <00:01.40>if <00:01.70>you <00:02.00>know",
  "[00:03.00]<00:03.00>how <00:03.30>far <00:03.60>the <00:03.90>city <00:04.40>goes",
  "[00:06.00]and a plain line the source never timed word by word",
].join("\n");

// What lrclib-client.ts produces for a word-synced response.
const mappedResult = () => ({
  plain: "And I wonder if you know",
  lines: parseLrc(WORD_LRC).lines,
  instrumental: false,
  hasWordSync: true,
});

const timelineFromDisplay = () => {
  const display = resolveLyricsDisplay({ status: "success", data: mappedResult() });
  return buildLyricTimeline({ plain: display.plain, lines: display.lines }, 30);
};

const realTrack = () =>
  adaptLyricsForKinetic({
    source: "LIVE",
    timeline: timelineFromDisplay(),
    activeIndex: 0,
    plainText: "And I wonder if you know",
    state: "FOUND",
    trackName: "Word Sync",
    artistName: "K28",
    albumName: "",
    durationMs: 30000,
  });

test("the display layer keeps enhanced-LRC word timings", () => {
  const display = resolveLyricsDisplay({ status: "success", data: mappedResult() });
  assert.equal(display.lines[0].words?.length, 6, "word timings were dropped again");
  assert.equal(display.lines[1].words?.length, 5);
  assert.equal(display.lines[2].words, undefined, "an untimed line must not invent words");
});

test("incomplete or inconsistent word timings are refused, never faked", () => {
  const broken = {
    plain: "one two three",
    lines: [
      {
        text: "one two three",
        startTime: 1,
        // missing the third word: a partial set would desynchronise the line
        words: [
          { text: "one", startTime: 1 },
          { text: "two", startTime: 1.2 },
          { text: "", startTime: 1.4 },
        ],
      },
      {
        text: "four five",
        startTime: 2,
        // a word before the line start, and words out of order
        words: [
          { text: "four", startTime: 0.5 },
          { text: "five", startTime: 4 },
        ],
      },
    ],
    instrumental: false,
  };
  const display = resolveLyricsDisplay({ status: "success", data: broken });
  assert.equal(display.lines.length, 2);
  assert.equal(display.lines[0].words, undefined);
  assert.equal(display.lines[1].words, undefined);
});

test("the lyrics cache schema invalidates entries written without word timings", () => {
  assert.ok(
    CACHE_SCHEMA_VERSION >= 3,
    `cache schema ${CACHE_SCHEMA_VERSION} still serves pre-K2.8.1 entries without word timings`,
  );
});

test("a word-synced track reaches the engine as REAL, not as a guess", () => {
  const track = realTrack();
  assert.equal(track.hasRealWordSync, true);
  assert.equal(track.syncMode, "LINE_SYNC");
  assert.equal(track.lines[0].words.length, 6);
  for (const word of track.lines[0].words) {
    assert.equal(word.source, "real", `"${word.text}" was downgraded to ${word.source}`);
  }
  assert.equal(track.lines[2].words[0].source, "synthetic", "an untimed line must not claim real timing");
});

// ---------------------------------------------------------------------------
// 6. The active word follows the audio clock
// ---------------------------------------------------------------------------

/** Rebuild the lyrics timeline from a kinetic track (ms -> seconds). */
const timelineOf = (track) =>
  buildLyricTimeline(
    {
      plain: track.plain,
      lines: track.lines.map((line) => ({
        text: line.text,
        startTime: (line.startMs ?? 0) / 1000,
        endTime: line.endMs != null ? line.endMs / 1000 : undefined,
        words: line.words.every((word) => typeof word.startMs === "number")
          ? line.words.map((word) => ({ text: word.text, startTime: word.startMs / 1000 }))
          : undefined,
      })),
    },
    30,
  );

let fakeNow = 0;
const originalPerformance = globalThis.performance;
globalThis.performance = { now: () => fakeNow, timeOrigin: 0 };

function makeController({ track = realTrack(), viewSize = VIEW } = {}) {
  const controller = new KineticController();
  controller.setViewSize(viewSize);
  controller.updatePlayback({ source: "LIVE", playing: true, positionMs: 0, durationMs: 30000 });
  const first = track.lines[0];
  controller.updateTrack({
    source: "LIVE",
    timeline: timelineOf(track),
    activeIndex: 0,
    plainText: track.plain,
    state: "FOUND",
    trackName: track.trackName,
    artistName: track.artistName,
    albumName: "",
    durationMs: 30000,
  });
  assert.ok(first);
  return controller;
}

/** Drive the controller the way App.tsx does: 30 Hz audio, 60 Hz render. */
function drive(controller, { fromMs, toMs, frameMs = 33, audioValue = (t) => t, lineIndexAt = () => 0, track = realTrack() }) {
  const states = [];
  for (let t = fromMs; t <= toMs; t += frameMs) {
    fakeNow = t;
    controller.updatePlayback({ positionMs: t, playing: true });
    controller.updateAudio({
      sequence: Math.round(t / frameMs),
      timestampMs: audioValue(t),
      rms: 0.3,
      peak: 0.5,
      low: 0.3,
      mid: 0.3,
      high: 0.3,
      source: "LIVE",
    });
    controller.updateTrack({
      source: "LIVE",
      timeline: timelineOf(track),
      activeIndex: lineIndexAt(t),
      plainText: track.plain,
      state: "FOUND",
      trackName: track.trackName,
      artistName: track.artistName,
      albumName: "",
      durationMs: 30000,
    });
    const state = controller.tick(t, measureText);
    states.push({
      t,
      active: state.activeWordIndex,
      scene: state.scene,
      words: state.placedWords,
      line: state.track.activeLineIndex,
    });
  }
  return states;
}

const WORD_STARTS_LINE_0 = [0, 350, 700, 1400, 1700, 2000];

test("each word becomes active at its own timestamp", () => {
  const controller = makeController();
  fakeNow = 0;
  for (let index = 0; index < WORD_STARTS_LINE_0.length; index += 1) {
    const start = WORD_STARTS_LINE_0[index];
    const state = drive(controller, { fromMs: start + 40, toMs: start + 40 }).at(-1);
    assert.equal(
      state.active,
      index,
      `at ${start + 40}ms the active word is ${state.active}, expected ${index}`,
    );
  }
});

test("the active word advances monotonically with the audio clock", () => {
  const controller = makeController();
  const states = drive(controller, { fromMs: 0, toMs: 2900, frameMs: 33 });
  const sequence = [];
  for (const state of states) {
    if (state.active === null) continue;
    if (sequence[sequence.length - 1] !== state.active) sequence.push(state.active);
  }
  assert.deepEqual(sequence, [0, 1, 2, 3, 4, 5], `active word sequence was ${sequence.join(" -> ")}`);
});

test("a stalled audio clock cannot freeze the words", () => {
  const controller = makeController();
  // A source that reports a constant timestamp (broken PTS) must not leave the
  // first word active forever: the line-relative clock takes over.
  const states = drive(controller, { fromMs: 0, toMs: 2900, audioValue: () => 0 });
  const sequence = new Set(states.map((state) => state.active).filter((index) => index !== null));
  assert.ok(sequence.size >= 4, `a stalled clock produced only ${sequence.size} distinct active words`);
});

test("seeking inside a phrase lands on the word being sung", () => {
  const controller = makeController();
  const before = drive(controller, { fromMs: 0, toMs: 400, frameMs: 100 }).at(-1);
  assert.equal(before.active, 1);
  controller.seek(1500);
  const after = drive(controller, { fromMs: 1500, toMs: 1500, frameMs: 100 }).at(-1);
  assert.equal(after.active, 3, `after seeking to 1500ms the active word is ${after.active}`);
});

test("pause holds the active word and resume continues from the clock", () => {
  const controller = makeController();
  const playing = drive(controller, { fromMs: 700, toMs: 700, frameMs: 100 }).at(-1);
  assert.equal(playing.active, 2);
  controller.updatePlayback({ playing: false });
  fakeNow = 900;
  controller.updateAudio({ sequence: 30, timestampMs: 900, rms: 0.2, peak: 0.3, low: 0.2, mid: 0.2, high: 0.2, source: "LIVE" });
  const paused = controller.tick(900, measureText);
  assert.equal(paused.activeWordIndex, 2, "the active word must not move while paused");
  const resumed = drive(controller, { fromMs: 2050, toMs: 2050, frameMs: 100 }).at(-1);
  assert.equal(resumed.active, 5);
});

test("an active word change never rebuilds the composition", () => {
  const controller = makeController();
  const first = drive(controller, { fromMs: 0, toMs: 0, frameMs: 100 }).at(-1);
  const later = drive(controller, { fromMs: 2000, toMs: 2000, frameMs: 100 }).at(-1);
  assert.notEqual(first.active, later.active, "the word did not change, so the test proves nothing");
  assert.equal(later.scene.shotId, first.scene.shotId, "the shot changed with the word");
  assert.equal(later.scene.changedAt, first.scene.changedAt, "the scene was rebuilt on a word change");
  const geometry = (state) =>
    state.words.map((word) => [
      word.text,
      Math.round(word.x),
      Math.round(word.y),
      Math.round(word.fontSize),
    ]);
  assert.deepEqual(
    geometry(later),
    geometry(first),
    "word geometry moved when the active word changed",
  );
});

test("switching tracks resets the word timeline", () => {
  const controller = makeController();
  drive(controller, { fromMs: 0, toMs: 2000, frameMs: 100 });
  const other = adaptLyricsForKinetic({
    source: "LIVE",
    timeline: buildLyricTimeline(
      { plain: "one two", lines: [{ text: "one two", startTime: 0, endTime: 4, words: [{ text: "one", startTime: 0 }, { text: "two", startTime: 2 }] }] },
      30,
    ),
    activeIndex: 0,
    plainText: "one two",
    state: "FOUND",
    trackName: "Other",
    artistName: "K28",
    albumName: "",
    durationMs: 30000,
  });
  assert.equal(other.lines[0].words.length, 2);
  const states = drive(controller, { fromMs: 300, toMs: 2600, frameMs: 100, track: other });
  const indexes = states.map((state) => state.active);
  assert.ok(indexes.every((index) => index !== null && index < 2), "word index leaked from the previous track");
  assert.equal(states[states.length - 1].active, 1);
});

test("a track without word timings falls back to sequential timing", () => {
  const plainTrack = adaptLyricsForKinetic({
    source: "LIVE",
    timeline: buildLyricTimeline(
      { plain: "hold the line", lines: [{ text: "hold the line", startTime: 0, endTime: 3 }] },
      30,
    ),
    activeIndex: 0,
    plainText: "hold the line",
    state: "FOUND",
    trackName: "Plain",
    artistName: "K28",
    albumName: "",
    durationMs: 30000,
  });
  assert.equal(plainTrack.hasRealWordSync, false);
  assert.ok(plainTrack.lines[0].words.every((word) => word.source === "synthetic"));
  const controller = new KineticController();
  controller.setViewSize(VIEW);
  controller.updatePlayback({ source: "LIVE", playing: true, positionMs: 0, durationMs: 30000 });
  controller.updateTrack({
    source: "LIVE",
    timeline: buildLyricTimeline({ plain: "hold the line", lines: [{ text: "hold the line", startTime: 0, endTime: 3 }] }, 30),
    activeIndex: 0,
    plainText: "hold the line",
    state: "FOUND",
    trackName: "Plain",
    artistName: "K28",
    albumName: "",
    durationMs: 30000,
  });
  const states = drive(controller, { fromMs: 0, toMs: 2800, frameMs: 100, track: plainTrack });
  const sequence = [...new Set(states.map((state) => state.active).filter((index) => index !== null))];
  assert.ok(sequence.length >= 3, `sequential fallback produced ${sequence.length} words`);
});

test("long and short phrases both activate their words from real timings", () => {
  const longLine = "and every single street light knows the shape of everything we lost tonight";
  const tokens = longLine.split(" ");
  const words = tokens.map((text, i) => ({ text, startTime: i * 0.4 }));
  const shortWords = [{ text: "Stay", startTime: 0 }];
  const build = (text, wordList) =>
    adaptLyricsForKinetic({
      source: "LIVE",
      timeline: buildLyricTimeline(
        { plain: text, lines: [{ text, startTime: 0, endTime: 8, words: wordList }] },
        30,
      ),
      activeIndex: 0,
      plainText: text,
      state: "FOUND",
      trackName: text.slice(0, 8),
      artistName: "K28",
      albumName: "",
      durationMs: 30000,
    });

  for (const [text, wordList, samples] of [
    [longLine, words, [[0, 0], [410, 1], [1610, 4], [3610, 9]]],
    ["Stay", shortWords, [[0, 0], [3000, 0]]],
  ]) {
    const track = build(text, wordList);
    const controller = new KineticController();
    controller.setViewSize(VIEW);
    controller.updatePlayback({ source: "LIVE", playing: true, positionMs: 0, durationMs: 30000 });
    controller.updateTrack({
      source: "LIVE",
      timeline: timelineOf(track),
      activeIndex: 0,
      plainText: text,
      state: "FOUND",
      trackName: track.trackName,
      artistName: "K28",
      albumName: "",
      durationMs: 30000,
    });
    for (const [at, expected] of samples) {
      const state = drive(controller, { fromMs: at + 40, toMs: at + 40, frameMs: 100, track }).at(-1);
      assert.equal(state.active, expected, `"${text}" at ${at}ms: active ${state.active}, expected ${expected}`);
    }
  }
});

test("diagnostics report the timing mode explicitly", () => {
  const controller = makeController();
  drive(controller, { fromMs: 1000, toMs: 1000, frameMs: 100 });
  const real = controller.getDebugState();
  assert.equal(real.wordMode, "REAL");
  assert.equal(real.activeWordIndex, 2);
  assert.equal(real.activeWord, "wonder");
  assert.equal(typeof real.audioClockMs, "number");

  const plain = new KineticController();
  plain.setViewSize(VIEW);
  plain.updatePlayback({ source: "LIVE", playing: true, positionMs: 0, durationMs: 30000 });
  plain.updateTrack({
    source: "LIVE",
    timeline: buildLyricTimeline({ plain: "hold the line", lines: [{ text: "hold the line", startTime: 0, endTime: 3 }] }, 30),
    activeIndex: 0,
    plainText: "hold the line",
    state: "FOUND",
    trackName: "Plain",
    artistName: "K28",
    albumName: "",
    durationMs: 30000,
  });
  fakeNow = 800;
  plain.updateAudio({ sequence: 24, timestampMs: 800, rms: 0.2, peak: 0.3, low: 0.2, mid: 0.2, high: 0.2, source: "LIVE" });
  plain.tick(800, measureText);
  assert.equal(plain.getDebugState().wordMode, "SEQUENTIAL");
});

// ---------------------------------------------------------------------------
// 7. Smooth audio clock (Claude Code kinetic-smooth-clock patch)
// ---------------------------------------------------------------------------

const audioFrame = (timestampMs) => ({
  sequence: Math.round(timestampMs / 33),
  timestampMs,
  rms: 0.3,
  peak: 0.5,
  low: 0.3,
  mid: 0.3,
  high: 0.3,
  source: "LIVE",
});

test("audio frames are interpolated between 30 Hz updates", () => {
  const controller = makeController();
  fakeNow = 300;
  controller.updatePlayback({ positionMs: 300, playing: true });
  controller.updateAudio(audioFrame(300));
  // No new audio frame at 420 ms: word 2 (350 ms) must already be active.
  fakeNow = 420;
  const state = controller.tick(420, measureText);
  assert.equal(state.activeWordIndex, 1);
});

test("audio interpolation is capped at 100 ms", () => {
  const controller = makeController();
  fakeNow = 0;
  controller.updatePlayback({ positionMs: 0, playing: true });
  controller.updateAudio(audioFrame(0));
  fakeNow = 5000;
  const state = controller.tick(5000, measureText);
  assert.equal(state.activeWordIndex, 0);
});

test("audio-status cannot overwrite fresh audio frames", () => {
  const controller = makeController();
  fakeNow = 1000;
  controller.updatePlayback({ positionMs: 300, playing: true });
  controller.updateAudio(audioFrame(300));
  fakeNow = 1100;
  // A stale status reports 700 ms, within the 1000 ms seek threshold.
  controller.updatePlayback({ positionMs: 700, playing: true });
  const state = controller.tick(1100, measureText);
  assert.equal(state.activeWordIndex, 1, "fresh audio position 400 ms must win over status 700 ms");
});

test("audio-status takes over after audio frames go stale", () => {
  const controller = makeController();
  fakeNow = 1000;
  controller.updatePlayback({ positionMs: 300, playing: true });
  controller.updateAudio(audioFrame(300));
  fakeNow = 1300;
  controller.updatePlayback({ positionMs: 700, playing: true });
  const state = controller.tick(1300, measureText);
  assert.equal(state.activeWordIndex, 2, "position 700 ms must be used after 250 ms without frames");
});

test("large audio-status corrections still re-anchor fresh frames", () => {
  const controller = makeController();
  fakeNow = 1000;
  controller.updatePlayback({ positionMs: 300, playing: true });
  controller.updateAudio(audioFrame(300));
  fakeNow = 1010;
  // > 1000 ms correction is treated like a long seek.
  controller.updatePlayback({ positionMs: 1500, playing: true });
  const state = controller.tick(1010, measureText);
  assert.equal(state.activeWordIndex, 3);
});

test("explicit seek clears the interpolation anchor", () => {
  const controller = makeController();
  fakeNow = 1000;
  controller.updatePlayback({ positionMs: 600, playing: true });
  controller.updateAudio(audioFrame(600));
  fakeNow = 1010;
  controller.seek(1500);
  controller.updatePlayback({ positionMs: 1500, playing: true });
  fakeNow = 1020;
  const state = controller.tick(1020, measureText);
  assert.equal(state.activeWordIndex, 3);
});

test("pause freezes the audio clock and resume waits for a new frame", () => {
  const controller = makeController();
  fakeNow = 1000;
  controller.updatePlayback({ positionMs: 600, playing: true });
  controller.updateAudio(audioFrame(600));
  fakeNow = 1100;
  controller.updatePlayback({ playing: false, positionMs: 600 });
  const paused = controller.tick(1100, measureText);
  assert.equal(paused.activeWordIndex, 1, "pause must not add interpolation time");
  fakeNow = 2000;
  controller.updatePlayback({ playing: true, positionMs: 600 });
  const resumed = controller.tick(2000, measureText);
  assert.equal(resumed.activeWordIndex, 1, "resume must not jump to 700 ms from the old anchor");
});

test("track change clears the interpolation anchor", () => {
  const controller = makeController();
  fakeNow = 1000;
  controller.updatePlayback({ positionMs: 600, playing: true });
  controller.updateAudio(audioFrame(600));
  fakeNow = 1100;
  controller.updateTrack({
    source: "LIVE",
    timeline: timelineFromDisplay(),
    activeIndex: 0,
    plainText: "And I wonder if you know",
    state: "FOUND",
    trackName: "Other Word Sync",
    artistName: "K28",
    albumName: "",
    durationMs: 30000,
  });
  controller.updatePlayback({ positionMs: 600, playing: true });
  assert.equal(controller.getDebugState().audioClockMs, 600);
});

test.after(() => {
  globalThis.performance = originalPerformance;
});
