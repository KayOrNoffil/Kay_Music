import { test } from "node:test";
import assert from "node:assert/strict";

import {
  DEFAULT_BACKWARD_SEEK_THRESHOLD_MS,
  DEFAULT_MAX_FORWARD_FRAME_JUMP_MS,
  applyLyricsPosition,
  buildLyricTimeline,
  createLyricsSyncState,
  findLineIndex,
  lineDensity,
  resolveActiveLineIndex,
} from "../../src/lyrics/lyrics-timeline.ts";

const liveContext = { source: "LIVE", trackKey: "/music/track.flac" };
const demoTrackContext = { source: "DEMO", trackKey: null };

const timedLines = [
  { text: "First line", startTime: 1 },
  { text: "Second line", startTime: 3 },
  { text: "Third line", startTime: 6, endTime: 8 },
];

test("buildLyricTimeline classifies timed, plain, instrumental, and empty content", () => {
  const timed = buildLyricTimeline({ plain: "", lines: timedLines });
  assert.equal(timed.kind, "timed");
  assert.equal(timed.lines.length, 3);
  assert.equal(timed.hasWordSync, false);
  assert.equal(timed.plain, "First line\nSecond line\nThird line");

  const plain = buildLyricTimeline({ plain: "A plain lyric\nwithout timing" });
  assert.equal(plain.kind, "plain");
  assert.equal(plain.lines.length, 0);
  assert.equal(plain.plain, "A plain lyric\nwithout timing");

  const instrumental = buildLyricTimeline({
    instrumental: true,
    plain: "Ignored",
    lines: timedLines,
  });
  assert.equal(instrumental.kind, "instrumental");
  assert.equal(instrumental.plain, "");
  assert.equal(instrumental.lines.length, 0);

  const empty = buildLyricTimeline(undefined);
  assert.equal(empty.kind, "empty");
  assert.equal(empty.plain, "");
  assert.equal(empty.lines.length, 0);
});

test("buildLyricTimeline preserves supplied plain lyrics and derives them when absent", () => {
  const supplied = buildLyricTimeline({
    plain: "Provided plain text",
    lines: [{ text: "Timed text", startTime: 0 }],
  });
  assert.equal(supplied.kind, "timed");
  assert.equal(supplied.plain, "Provided plain text");

  const derived = buildLyricTimeline({
    plain: "   ",
    lines: [
      { text: "Repeat", startTime: 0 },
      { text: "Repeat", startTime: 1 },
      { text: "Next", startTime: 2 },
    ],
  });
  assert.equal(derived.plain, "Repeat\nNext");
});

test("buildLyricTimeline drops missing, empty, and invalid timed entries", () => {
  const timeline = buildLyricTimeline({
    plain: "",
    lines: [
      { text: "Valid", startTime: 2 },
      { text: "", startTime: 3 },
      { text: "NaN start", startTime: Number.NaN },
      { text: "Infinite start", startTime: Number.POSITIVE_INFINITY },
      { text: "Negative start", startTime: -1 },
      { text: "String start", startTime: "4" },
      { text: "Invalid end", startTime: 5, endTime: Number.NaN },
    ],
  });

  assert.equal(timeline.kind, "timed");
  assert.deepEqual(
    timeline.lines.map((line) => line.text),
    ["Valid", "Invalid end"],
  );
  assert.equal(timeline.lines[0].endTime, 5);
  assert.equal(timeline.lines[1].endTime, undefined);
});

test("buildLyricTimeline sorts, deduplicates, and resolves overlapping end times", () => {
  const timeline = buildLyricTimeline({
    lines: [
      { text: "Late", startTime: 5 },
      { text: "Early", startTime: 2, endTime: 9 },
      { text: "Early", startTime: 2 },
      { text: "Middle", startTime: 3, endTime: 4 },
    ],
  });

  assert.deepEqual(
    timeline.lines.map((line) => [line.text, line.startTime, line.endTime]),
    [
      ["Early", 2, 3],
      ["Middle", 3, 4],
      ["Late", 5, undefined],
    ],
  );
});

test("findLineIndex handles before first, exact, between, gaps, and after final", () => {
  const timeline = buildLyricTimeline({ lines: timedLines });
  const lines = timeline.lines;

  assert.equal(findLineIndex(lines, 0.999), -1);
  assert.equal(findLineIndex(lines, 1), 0);
  assert.equal(findLineIndex(lines, 2.999), 0);
  assert.equal(findLineIndex(lines, 3), 1);
  assert.equal(findLineIndex(lines, 5.999), 1);
  assert.equal(findLineIndex(lines, 6), 2);
  assert.equal(findLineIndex(lines, 7.999), 2);
  assert.equal(findLineIndex(lines, 8), -1);
  assert.equal(findLineIndex(lines, 100), -1);

  const explicitGap = buildLyricTimeline({
    lines: [
      { text: "Before gap", startTime: 1, endTime: 1.5 },
      { text: "After gap", startTime: 3 },
    ],
  }).lines;
  assert.equal(findLineIndex(explicitGap, 1.5), -1);
  assert.equal(findLineIndex(explicitGap, 2), -1);
  assert.equal(findLineIndex(explicitGap, 3), 1);
});

test("findLineIndex applies a final-line duration bound when available", () => {
  const bounded = buildLyricTimeline(
    {
      lines: [
        { text: "First", startTime: 0 },
        { text: "Last", startTime: 5 },
      ],
    },
    10,
  ).lines;
  assert.equal(findLineIndex(bounded, 9.999), 1);
  assert.equal(findLineIndex(bounded, 10), -1);

  const unbounded = buildLyricTimeline({
    lines: [{ text: "Last", startTime: 5 }],
  }).lines;
  assert.equal(findLineIndex(unbounded, 5000), 0);
});

test("findLineIndex resolves duplicate timestamps deterministically to the last line", () => {
  const lines = buildLyricTimeline({
    lines: [
      { text: "First duplicate", startTime: 2 },
      { text: "Second duplicate", startTime: 2 },
      { text: "Next", startTime: 4 },
    ],
  }).lines;

  assert.equal(lines.length, 3);
  assert.equal(findLineIndex(lines, 1.999), -1);
  assert.equal(findLineIndex(lines, 2), 1);
  assert.equal(lines[findLineIndex(lines, 2)].text, "Second duplicate");
  assert.equal(findLineIndex(lines, 3), 1);
  assert.equal(findLineIndex(lines, 4), 2);

  const exactDuplicates = buildLyricTimeline({
    lines: [
      { text: "Same", startTime: 1 },
      { text: "Same", startTime: 1 },
    ],
  }).lines;
  assert.equal(exactDuplicates.length, 1);
});

test("findLineIndex returns -1 for empty or invalid positions", () => {
  assert.equal(findLineIndex([], 1), -1);
  assert.equal(findLineIndex(timedLines, Number.NaN), -1);
  assert.equal(findLineIndex(timedLines, Number.POSITIVE_INFINITY), -1);
  assert.equal(findLineIndex(timedLines, -1), -1);
});

test("resolveActiveLineIndex accepts seeks but ignores small backward jitter", () => {
  const lines = buildLyricTimeline({
    lines: [
      { text: "Start", startTime: 0 },
      { text: "Middle", startTime: 4 },
      { text: "Later", startTime: 5 },
    ],
  }).lines;

  assert.equal(resolveActiveLineIndex(lines, 2, 5000, 2000), 0);
  assert.equal(resolveActiveLineIndex(lines, 0, 0, 5000), 2);
  assert.equal(resolveActiveLineIndex(lines, 2, 5000, 3900), 2);
  assert.equal(resolveActiveLineIndex(lines, 2, 5000, 4000), 2);
  assert.equal(resolveActiveLineIndex(lines, 2, 5000, 3799), 0);
  assert.equal(
    resolveActiveLineIndex(lines, 2, 5000, 3900, DEFAULT_BACKWARD_SEEK_THRESHOLD_MS),
    2,
  );
  assert.equal(resolveActiveLineIndex(lines, 1, 4500, Number.NaN), 1);
  assert.equal(resolveActiveLineIndex(lines, 1, 4500, -5), 1);
});

test("createLyricsSyncState separates LIVE timing from DEMO and inactive contexts", () => {
  const lines = buildLyricTimeline({ lines: timedLines }).lines;

  const live = createLyricsSyncState(liveContext, lines, 5200);
  assert.deepEqual(live, {
    source: "LIVE",
    trackKey: "/music/track.flac",
    positionMs: 5200,
    activeIndex: 1,
  });

  const beforeFirst = createLyricsSyncState(liveContext, lines, 500);
  assert.equal(beforeFirst.activeIndex, -1);

  const demo = createLyricsSyncState(demoTrackContext, lines, 5200);
  assert.equal(demo.activeIndex, -1);
  assert.equal(demo.positionMs, 5200);

  const missingTrack = createLyricsSyncState({ source: "LIVE", trackKey: null }, lines, 5200);
  assert.equal(missingTrack.activeIndex, -1);
});

test("LIVE sync ignores small jitter and rejects stale frames without authoritative status", () => {
  const lines = buildLyricTimeline({ lines: timedLines }).lines;
  let state = createLyricsSyncState(liveContext, lines, 3000);

  state = applyLyricsPosition(state, liveContext, lines, 3500, { authoritative: false });
  assert.equal(state.positionMs, 3500);
  assert.equal(state.activeIndex, 1);

  state = applyLyricsPosition(state, liveContext, lines, 3100, { authoritative: false });
  assert.equal(state.positionMs, 3500);
  assert.equal(state.activeIndex, 1);

  state = applyLyricsPosition(state, liveContext, lines, 20000, { authoritative: false });
  assert.equal(state.positionMs, 3500);
  assert.equal(state.activeIndex, 1);

  state = applyLyricsPosition(state, liveContext, lines, 6100, { authoritative: false });
  assert.equal(state.activeIndex, 2);

  state = applyLyricsPosition(state, liveContext, lines, 2000, { authoritative: false });
  assert.equal(state.positionMs, 6100);
  assert.equal(state.activeIndex, 2);

  state = applyLyricsPosition(state, liveContext, lines, 8100, { authoritative: false });
  assert.equal(state.positionMs, 8100);
  assert.equal(state.activeIndex, -1);
});

test("authoritative status accepts pause, resume, and backward seek positions", () => {
  const lines = buildLyricTimeline({ lines: timedLines }).lines;
  let state = createLyricsSyncState(liveContext, lines, 7000);

  state = applyLyricsPosition(state, liveContext, lines, 7000, { authoritative: true });
  assert.equal(state.positionMs, 7000);
  assert.equal(state.activeIndex, 2);

  state = applyLyricsPosition(state, liveContext, lines, 7100, { authoritative: false });
  assert.equal(state.activeIndex, 2);

  state = applyLyricsPosition(state, liveContext, lines, 7100, { authoritative: true });
  assert.equal(state.positionMs, 7100);
  assert.equal(state.activeIndex, 2);

  state = applyLyricsPosition(state, liveContext, lines, 2000, { authoritative: true });
  assert.equal(state.positionMs, 2000);
  assert.equal(state.activeIndex, 0);

  state = applyLyricsPosition(state, liveContext, lines, 2000, { authoritative: true });
  assert.equal(state.positionMs, 2000);
  assert.equal(state.activeIndex, 0);
});

test("sync state accepts configured jump boundaries and ignores invalid positions", () => {
  const lines = buildLyricTimeline({ lines: timedLines }).lines;
  let state = createLyricsSyncState(liveContext, lines, 1000);

  const original = state;
  state = applyLyricsPosition(state, liveContext, lines, Number.NaN, { authoritative: false });
  assert.deepEqual(state, original);
  state = applyLyricsPosition(state, liveContext, lines, -100, { authoritative: false });
  assert.deepEqual(state, original);

  const atLimit = applyLyricsPosition(state, liveContext, lines, 1000 + DEFAULT_MAX_FORWARD_FRAME_JUMP_MS, {
    authoritative: false,
  });
  assert.equal(atLimit.positionMs, 11000);

  const overLimit = applyLyricsPosition(
    atLimit,
    liveContext,
    lines,
    11000 + DEFAULT_MAX_FORWARD_FRAME_JUMP_MS + 1,
    { authoritative: false },
  );
  assert.equal(overLimit.positionMs, 11000);
});

test("track replacement resets the session and rejects stale frames from the old session", () => {
  const lines = buildLyricTimeline({ lines: timedLines }).lines;
  const oldState = createLyricsSyncState(liveContext, lines, 7000);

  const newContext = { source: "LIVE", trackKey: "/music/next.flac" };
  const resetFromStaleFrame = applyLyricsPosition(oldState, newContext, lines, 50000, {
    authoritative: false,
  });
  assert.equal(resetFromStaleFrame.trackKey, "/music/next.flac");
  assert.equal(resetFromStaleFrame.positionMs, 0);
  assert.equal(resetFromStaleFrame.activeIndex, -1);

  const firstFreshFrame = applyLyricsPosition(resetFromStaleFrame, newContext, lines, 1000, {
    authoritative: false,
  });
  assert.equal(firstFreshFrame.positionMs, 1000);
  assert.equal(firstFreshFrame.activeIndex, 0);

  const resetFromAuthoritativeSeek = applyLyricsPosition(oldState, newContext, lines, 3000, {
    authoritative: true,
  });
  assert.equal(resetFromAuthoritativeSeek.positionMs, 3000);
  assert.equal(resetFromAuthoritativeSeek.activeIndex, 1);

  const demoState = applyLyricsPosition(resetFromAuthoritativeSeek, demoTrackContext, lines, 3000, {
    authoritative: false,
  });
  assert.equal(demoState.source, "DEMO");
  assert.equal(demoState.activeIndex, -1);
});

test("sync state handles missing lyrics without inventing an active line", () => {
  let state = createLyricsSyncState(liveContext, [], 5000);
  assert.equal(state.activeIndex, -1);

  state = applyLyricsPosition(state, liveContext, [], 6000, { authoritative: false });
  assert.equal(state.positionMs, 6000);
  assert.equal(state.activeIndex, -1);

  state = applyLyricsPosition(state, liveContext, [], 2000, { authoritative: true });
  assert.equal(state.positionMs, 2000);
  assert.equal(state.activeIndex, -1);
});

test("lineDensity reports presentation classes from trimmed text length", () => {
  assert.equal(lineDensity("short line"), "normal");
  assert.equal(lineDensity("a".repeat(64)), "normal");
  assert.equal(lineDensity("a".repeat(65)), "dense");
  assert.equal(lineDensity("a".repeat(110)), "dense");
  assert.equal(lineDensity("a".repeat(111)), "very-dense");
  assert.equal(lineDensity("   "), "normal");
});
