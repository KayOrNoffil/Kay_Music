import assert from "node:assert/strict";
import { test } from "node:test";
import { adaptLyricsForKinetic } from "../../src/kinetic/lyrics-adapter.ts";

const base = {
  trackName: "Test Song",
  artistName: "Test Artist",
  albumName: "Test Album",
  durationMs: 120000,
};

test("adaptLyricsForKinetic LINE_SYNC maps real LRC lines", () => {
  const timeline = {
    kind: "timed",
    lines: [
      { text: "hello world", startTime: 0, endTime: 5 },
      { text: "second line", startTime: 5, endTime: 10 },
    ],
    plain: "hello world\nsecond line",
    hasWordSync: false,
  };

  const track = adaptLyricsForKinetic({
    ...base,
    source: "LIVE",
    timeline,
    activeIndex: 0,
    plainText: "hello world\nsecond line",
    state: "FOUND",
  });

  assert.equal(track.syncMode, "LINE_SYNC");
  assert.equal(track.source, "LIVE");
  assert.equal(track.hasRealWordSync, false);
  assert.equal(track.activeLineIndex, 0);
  assert.equal(track.lines.length, 2);
  assert.equal(track.lines[0].text, "hello world");
  assert.equal(track.lines[0].startMs, 0);
  assert.equal(track.lines[0].endMs, 5000);
  assert.equal(track.lines[0].words.length, 2);
  assert.equal(track.lines[0].words[0].text, "hello");
  assert.equal(track.lines[0].words[0].indexInLine, 0);
  assert.equal(track.lines[0].words[1].text, "world");
  assert.equal(track.lines[0].words[1].indexInLine, 1);
  // No fabricated word timestamps.
  for (const line of track.lines) {
    for (const w of line.words) {
      assert.equal(w.startMs, undefined);
      assert.equal(w.endMs, undefined);
      assert.equal(w.source, "synthetic");
    }
  }
});

test("adaptLyricsForKinetic clamps the active line index", () => {
  const timeline = {
    kind: "timed",
    lines: [{ text: "one", startTime: 0, endTime: 3 }],
    plain: "one",
    hasWordSync: false,
  };

  const track = adaptLyricsForKinetic({
    ...base,
    source: "LIVE",
    timeline,
    activeIndex: 99,
    plainText: "one",
    state: "FOUND",
  });

  assert.equal(track.activeLineIndex, 0);
});

test("adaptLyricsForKinetic PLAIN maps text without timestamps", () => {
  const timeline = {
    kind: "plain",
    lines: [],
    plain: "plain only text",
    hasWordSync: false,
  };

  const track = adaptLyricsForKinetic({
    ...base,
    source: "LIVE",
    timeline,
    activeIndex: -1,
    plainText: "plain only text",
    state: "FOUND",
  });

  assert.equal(track.syncMode, "PLAIN");
  assert.equal(track.activeLineIndex, null);
  assert.equal(track.lines.length, 1);
  assert.equal(track.lines[0].text, "plain only text");
  assert.equal(track.lines[0].startMs, undefined);
});

test("adaptLyricsForKinetic EMPTY when no usable lyrics", () => {
  const timeline = {
    kind: "empty",
    lines: [],
    plain: "",
    hasWordSync: false,
  };

  const track = adaptLyricsForKinetic({
    ...base,
    source: "LIVE",
    timeline,
    activeIndex: -1,
    plainText: "",
    state: "NOT_FOUND",
  });

  assert.equal(track.syncMode, "EMPTY");
  assert.equal(track.activeLineIndex, null);
  assert.equal(track.lines.length, 0);
  assert.equal(track.plain, "");
});

test("adaptLyricsForKinetic DEMO uses explicit demo content only", () => {
  const timeline = { kind: "empty", lines: [], plain: "", hasWordSync: false };

  const track = adaptLyricsForKinetic({
    ...base,
    source: "DEMO",
    timeline,
    activeIndex: 1,
    plainText: "",
    state: "FOUND",
    demoLines: ["WE ARE MADE OF LIGHT AND NOISE", "EVERY BEAT A SMALL UNIVERSE"],
    demoIndex: 1,
  });

  assert.equal(track.source, "DEMO");
  assert.equal(track.syncMode, "PLAIN");
  assert.equal(track.activeLineIndex, 1);
  assert.equal(track.lines[1].text, "EVERY BEAT A SMALL UNIVERSE");
  // DEMO words are synthetic, never presented as real timestamps.
  assert.equal(track.lines[1].words[0].startMs, undefined);
  assert.equal(track.lines[1].words[0].source, "synthetic");
});

test("adaptLyricsForKinetic DEMO with no content is EMPTY", () => {
  const timeline = { kind: "empty", lines: [], plain: "", hasWordSync: false };

  const track = adaptLyricsForKinetic({
    ...base,
    source: "DEMO",
    timeline,
    activeIndex: 0,
    plainText: "",
    state: "FOUND",
    demoLines: [],
    demoIndex: 0,
  });

  assert.equal(track.syncMode, "EMPTY");
  assert.equal(track.activeLineIndex, null);
});
