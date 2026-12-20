import assert from "node:assert/strict";
import { test } from "node:test";
import {
  lineDistance,
  lineDistanceClass,
  selectLyricsView,
} from "../../src/lyrics/lyrics-presentation.ts";
import { buildLyricTimeline } from "../../src/lyrics/lyrics-timeline.ts";

const DEMO_LINES = ["demo one", "demo two", "demo three"];

function timedTimeline(lines = [
  { text: "Live One", startTime: 0, endTime: 1 },
  { text: "Live Two", startTime: 1, endTime: 2 },
  { text: "Live Three", startTime: 2, endTime: 3 },
]) {
  return buildLyricTimeline({ plain: "Live plain", lines });
}

function view(source, state, timeline, activeIndex = 0, demoActiveIndex = 0) {
  return selectLyricsView({
    source,
    state,
    timeline,
    activeIndex,
    demoLines: DEMO_LINES,
    demoActiveIndex,
  });
}

test("DEMO stays isolated from every LIVE state and timeline", () => {
  const timeline = timedTimeline();
  for (const state of [
    "IDLE",
    "SEARCHING",
    "FOUND",
    "NOT_FOUND",
    "INSTRUMENTAL",
    "OFFLINE",
    "ERROR",
  ]) {
    const result = view("DEMO", state, timeline, 2, 1);
    assert.equal(result.kind, "lines");
    assert.equal(result.source, "DEMO");
    assert.deepEqual(result.lines.map((line) => line.text), DEMO_LINES);
    assert.equal(result.lines.every((line) => !Object.hasOwn(line, "startTimeMs")), true);
    assert.equal(result.activeIndex, 1);
    assert.match(result.kicker, /^DEMO LYRICS/);
    assert.equal(result.footer, "SYNTHETIC PREVIEW LINES · NO LICENSED LYRICS");
  }
});

test("LIVE timed FOUND exposes real lines and the M2 active index", () => {
  const timeline = timedTimeline();
  const result = view("LIVE", "FOUND", timeline, 1);

  assert.equal(result.kind, "lines");
  assert.equal(result.source, "LIVE");
  assert.deepEqual(
    result.lines.map((line) => line.text),
    ["Live One", "Live Two", "Live Three"],
  );
  assert.equal(result.lines[0].density, "normal");
  assert.deepEqual(
    result.lines.map((line) => line.startTimeMs),
    [0, 1000, 2000],
  );
  assert.equal(result.activeIndex, 1);
  assert.equal(result.kicker, "LRCLIB LYRICS / LIVE");
  assert.equal(result.footer, "LINE SYNCED · LRCLIB");
  assert.equal(result.lines.some((line) => DEMO_LINES.includes(line.text)), false);
});

test("LIVE timestamps are milliseconds and DEMO never receives them", () => {
  const timeline = buildLyricTimeline({
    plain: "",
    lines: [
      { text: "Live One", startTime: 0.25, endTime: 1 },
      { text: "Live Two", startTime: 1.234, endTime: 2 },
    ],
  });
  const live = view("LIVE", "FOUND", timeline, 1);
  const demo = view("DEMO", "FOUND", timeline, 0);

  assert.equal(live.kind, "lines");
  assert.deepEqual(
    live.lines.map((line) => line.startTimeMs),
    [250, 1234],
  );
  assert.equal(demo.kind, "lines");
  assert.equal(demo.lines.every((line) => !Object.hasOwn(line, "startTimeMs")), true);
});

test("LIVE plain-only FOUND is presented as static text, not synchronization", () => {
  const timeline = buildLyricTimeline({
    plain: "Plain First Line\nPlain Second Line",
    lines: [],
  });
  const result = view("LIVE", "FOUND", timeline, 0);

  assert.equal(result.kind, "plain");
  assert.equal(result.source, "LIVE");
  assert.equal(result.plain, "Plain First Line\nPlain Second Line");
  assert.equal(result.kicker, "LRCLIB LYRICS / LIVE");
  assert.equal(result.footer, "LINE SYNC UNAVAILABLE · TEXT ONLY");
  assert.equal("lines" in result, false);
  assert.equal("activeIndex" in result, false);
});

test("FOUND with empty or instrumental data becomes an explicit status", () => {
  const empty = view("LIVE", "FOUND", buildLyricTimeline(undefined));
  assert.equal(empty.kind, "status");
  assert.equal(empty.state, "NOT_FOUND");

  const instrumentalTimeline = buildLyricTimeline({
    plain: "",
    lines: [],
    instrumental: true,
  });
  const instrumental = view("LIVE", "FOUND", instrumentalTimeline);
  assert.equal(instrumental.kind, "status");
  assert.equal(instrumental.state, "INSTRUMENTAL");
});

test("all LIVE statuses produce explicit copy without stale lines", () => {
  const timeline = timedTimeline();
  const expectedTitles = {
    IDLE: "Drop a track to load lyrics",
    SEARCHING: "Searching for lyrics",
    NOT_FOUND: "No lyrics found on LRCLIB",
    INSTRUMENTAL: "Instrumental track",
    OFFLINE: "Lyrics need a network connection",
    ERROR: "Couldn’t load lyrics",
  };

  for (const [state, title] of Object.entries(expectedTitles)) {
    const result = view("LIVE", state, timeline, 2);
    assert.equal(result.kind, "status");
    assert.equal(result.source, "LIVE");
    assert.equal(result.state, state);
    assert.equal(result.title, title);
    assert.equal(result.detail.length > 0, true);
    assert.equal("lines" in result, false);
    assert.equal(JSON.stringify(result).includes("Live One"), false);
    assert.equal(JSON.stringify(result).includes("demo one"), false);
  }
});

test("NOT_FOUND names the current track without leaking it into other states", () => {
  const timeline = timedTimeline();
  const result = selectLyricsView({
    source: "LIVE",
    state: "NOT_FOUND",
    timeline,
    activeIndex: 0,
    demoLines: DEMO_LINES,
    demoActiveIndex: 0,
    trackLabel: "Example Track.flac",
  });
  assert.equal(result.kind, "status");
  assert.match(result.detail, /Example Track\.flac/);

  const idle = selectLyricsView({
    source: "LIVE",
    state: "IDLE",
    timeline,
    activeIndex: 0,
    demoLines: DEMO_LINES,
    demoActiveIndex: 0,
    trackLabel: "Example Track.flac",
  });
  assert.equal(idle.kind, "status");
  assert.equal(idle.detail.includes("Example Track.flac"), false);
});

test("LIVE active indices are clamped and invalid values become no active line", () => {
  const timeline = timedTimeline();

  assert.equal(view("LIVE", "FOUND", timeline, 99).activeIndex, 2);
  assert.equal(view("LIVE", "FOUND", timeline, -99).activeIndex, -1);
  assert.equal(view("LIVE", "FOUND", timeline, Number.NaN).activeIndex, -1);
  assert.equal(view("LIVE", "FOUND", timeline, 1.9).activeIndex, 1);
});

test("DEMO active indices wrap, normalize, and tolerate empty lines", () => {
  const timeline = timedTimeline();

  assert.equal(view("DEMO", "FOUND", timeline, 0, -1).activeIndex, 2);
  assert.equal(view("DEMO", "FOUND", timeline, 0, 99).activeIndex, 0);
  assert.equal(view("DEMO", "FOUND", timeline, 0, Number.NaN).activeIndex, 0);

  const emptyDemo = selectLyricsView({
    source: "DEMO",
    state: "FOUND",
    timeline,
    activeIndex: 0,
    demoLines: [],
    demoActiveIndex: 3,
  });
  assert.equal(emptyDemo.activeIndex, -1);
});

test("line distance and classes cover current, neighbors, distant, and no-active", () => {
  assert.equal(lineDistance(4, 4), 0);
  assert.equal(lineDistance(5, 4), 1);
  assert.equal(lineDistance(2, 4), 2);
  assert.equal(lineDistance(9, 4), 5);
  assert.equal(lineDistance(4, -1), -1);
  assert.equal(lineDistance(Number.NaN, 4), -1);

  assert.equal(lineDistanceClass(4, 4), "is-current");
  assert.equal(lineDistanceClass(5, 4), "is-near");
  assert.equal(lineDistanceClass(2, 4), "is-far");
  assert.equal(lineDistanceClass(9, 4), "is-distant");
  assert.equal(lineDistanceClass(0, -1), "is-context");
});

test("stage lines receive density classes from the existing density helper", () => {
  const timeline = buildLyricTimeline({
    plain: "",
    lines: [
      { text: "x".repeat(64), startTime: 0, endTime: 1 },
      { text: "x".repeat(65), startTime: 1, endTime: 2 },
      { text: "x".repeat(110), startTime: 2, endTime: 3 },
      { text: "x".repeat(111), startTime: 3, endTime: 4 },
    ],
  });
  const result = view("LIVE", "FOUND", timeline, 0);
  assert.equal(result.kind, "lines");
  assert.deepEqual(
    result.lines.map((line) => line.density),
    ["normal", "dense", "dense", "very-dense"],
  );
});

test("selector does not mutate timeline or demo inputs", () => {
  const timeline = timedTimeline();
  const timelineBefore = JSON.stringify(timeline);
  const demoBefore = [...DEMO_LINES];

  view("LIVE", "FOUND", timeline, 1);
  view("DEMO", "FOUND", timeline, 1, 2);

  assert.equal(JSON.stringify(timeline), timelineBefore);
  assert.deepEqual([...DEMO_LINES], demoBefore);
});
