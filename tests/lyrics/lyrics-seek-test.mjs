import assert from "node:assert/strict";
import { test } from "node:test";
import {
  lyricStartTimeToMs,
  resolveLyricSeekPosition,
} from "../../src/lyrics/lyrics-seek.ts";
import { selectLyricsView } from "../../src/lyrics/lyrics-presentation.ts";
import {
  applyLyricsPosition,
  buildLyricTimeline,
  createLyricsSyncState,
} from "../../src/lyrics/lyrics-timeline.ts";

const DEMO_LINES = ["demo one", "demo two", "demo three"];

function makeTimeline(lines = [
  { text: "Live One", startTime: 0, endTime: 1 },
  { text: "Live Two", startTime: 1.25, endTime: 2 },
  { text: "Live Three", startTime: 2.5, endTime: 3 },
]) {
  return buildLyricTimeline({ plain: "Live plain", lines });
}

function liveView(timeline, activeIndex = 1) {
  return selectLyricsView({
    source: "LIVE",
    state: "FOUND",
    timeline,
    activeIndex,
    demoLines: DEMO_LINES,
    demoActiveIndex: 0,
  });
}

test("converts effective LRC seconds to safe milliseconds", () => {
  assert.equal(lyricStartTimeToMs(0), 0);
  assert.equal(lyricStartTimeToMs(1), 1000);
  assert.equal(lyricStartTimeToMs(1.25), 1250);
  assert.equal(lyricStartTimeToMs(61.234), 61_234);

  assert.equal(lyricStartTimeToMs(-1), null);
  assert.equal(lyricStartTimeToMs(Number.NaN), null);
  assert.equal(lyricStartTimeToMs(Number.POSITIVE_INFINITY), null);
});

test("resolves a live presentation selection to its exact timestamp", () => {
  const timeline = makeTimeline();
  const view = liveView(timeline, 1);

  assert.equal(view.kind, "lines");
  assert.equal(view.lines[1].startTimeMs, 1250);
  assert.equal(
    resolveLyricSeekPosition(
      timeline,
      { lineIndex: 1, positionMs: view.lines[1].startTimeMs },
      5000,
    ),
    1250,
  );
});

test("rejects invalid line indices", () => {
  const timeline = makeTimeline();
  const valid = { lineIndex: 1, positionMs: 1250 };

  for (const lineIndex of [-1, 99, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
    assert.equal(
      resolveLyricSeekPosition(
        timeline,
        { ...valid, lineIndex },
        5000,
      ),
      null,
    );
  }
});

test("rejects stale and malformed selections", () => {
  const timeline = makeTimeline();
  const valid = { lineIndex: 1, positionMs: 1250 };

  for (const positionMs of [
    1251,
    0,
    -1,
    1.5,
    Number.NaN,
    Number.POSITIVE_INFINITY,
  ]) {
    assert.equal(
      resolveLyricSeekPosition(
        timeline,
        { ...valid, positionMs },
        5000,
      ),
      null,
    );
  }

  const oldTimeline = buildLyricTimeline({
    lines: [{ text: "Old", startTime: 0 }],
  });
  const newTimeline = buildLyricTimeline({
    lines: [{ text: "New", startTime: 1 }],
  });
  assert.equal(
    resolveLyricSeekPosition(
      newTimeline,
      { lineIndex: 0, positionMs: 0 },
      5000,
    ),
    null,
  );
  assert.equal(
    resolveLyricSeekPosition(
      oldTimeline,
      { lineIndex: 0, positionMs: 0 },
      5000,
    ),
    0,
  );
});

test("rejects non-timed timelines and unknown durations", () => {
  const timed = makeTimeline();
  const plain = buildLyricTimeline({ plain: "Plain only", lines: [] });
  const empty = buildLyricTimeline(undefined);
  const instrumental = buildLyricTimeline({
    plain: "",
    lines: [],
    instrumental: true,
  });
  const selection = { lineIndex: 0, positionMs: 0 };

  for (const timeline of [plain, empty, instrumental]) {
    assert.equal(resolveLyricSeekPosition(timeline, selection, 5000), null);
  }

  for (const durationMs of [null, undefined, 0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
    assert.equal(
      resolveLyricSeekPosition(timed, { lineIndex: 1, positionMs: 1250 }, durationMs),
      null,
    );
  }
});

test("clamps a valid timestamp to the known duration", () => {
  const timeline = makeTimeline();
  assert.equal(
    resolveLyricSeekPosition(
      timeline,
      { lineIndex: 2, positionMs: 2500 },
      2000,
    ),
    2000,
  );
});

test("M2 remains authoritative after an accepted seek selection", () => {
  const timeline = makeTimeline();
  const context = { source: "LIVE", trackKey: "track.wav" };
  const initial = createLyricsSyncState(context, timeline.lines, 0);

  assert.equal(initial.activeIndex, 0);

  const afterSeek = applyLyricsPosition(
    initial,
    context,
    timeline.lines,
    2500,
    { authoritative: true },
  );

  assert.equal(afterSeek.activeIndex, 2);
  assert.equal(afterSeek.positionMs, 2500);
});

test("resolution does not mutate the timeline", () => {
  const timeline = makeTimeline();
  const before = JSON.stringify(timeline);

  resolveLyricSeekPosition(
    timeline,
    { lineIndex: 0, positionMs: 0 },
    5000,
  );

  assert.equal(JSON.stringify(timeline), before);
});
