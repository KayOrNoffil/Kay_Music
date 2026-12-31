// Batch 7 — final hardening tests: KINETIC identity (QA-018),
// word-sync contract (QA-019), Tauri CSP (QA-025).

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { parseLrc } from "../../src/lyrics/lrc-parser.ts";
import { buildLyricTimeline } from "../../src/lyrics/lyrics-timeline.ts";
import { adaptLyricsForKinetic } from "../../src/kinetic/lyrics-adapter.ts";
import { KineticController } from "../../src/kinetic/kinetic-controller.ts";

const root = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../..",
);
const measureText = (text, fontSize) => ({
  width: text.length * fontSize * 0.58,
  height: text.length * 1.18,
});

// ---------------- QA-018 KINETIC identity ----------------

test("QA-018: same-length Cyrillic paths are distinct identities and metadata reaches KINETIC", () => {
  const base = {
    source: "LIVE",
    timeline: { kind: "empty", lines: [], plain: "", hasWordSync: false },
    activeIndex: -1,
    plainText: "",
    state: "IDLE",
    trackName: "песня",
    albumName: "Альбом",
    loadId: 1,
  };
  const first = adaptLyricsForKinetic({
    ...base,
    artistName: "Исполнитель",
    trackPath: "/музыка/песня1.flac",
  });
  const second = adaptLyricsForKinetic({
    ...base,
    artistName: "Исполнитель",
    trackPath: "/музыка/песня2.flac",
  });
  assert.notEqual(first.trackId, second.trackId);
  assert.equal(first.trackId, "/музыка/песня1.flac");
  assert.equal(first.artistName, "Исполнитель");
  assert.equal(first.albumName, "Альбом");
  assert.equal(first.loadId, 1);
  // Pathless fallback is also Unicode-safe now (no ASCII collapse).
  const fallbackA = adaptLyricsForKinetic({
    ...base,
    artistName: "Исполнитель",
    trackName: "Песня один",
    trackPath: null,
  });
  const fallbackB = adaptLyricsForKinetic({
    ...base,
    artistName: "Исполнитель",
    trackName: "Песня два",
    trackPath: null,
  });
  assert.notEqual(fallbackA.trackId, fallbackB.trackId);
  assert.match(fallbackA.trackId, /песня один/);
});

test("QA-018: KINETIC resets stale context on track switch and reload loadId", () => {
  const controller = new KineticController();
  const timelineA = buildLyricTimeline({
    plain: "line A",
    lines: [{ text: "line A", startTime: 0, endTime: 5 }],
  });
  const timelineB = buildLyricTimeline({
    plain: "line B",
    lines: [{ text: "line B", startTime: 0, endTime: 5 }],
  });
  const input = (path, loadId, title, timeline) => ({
    source: "LIVE",
    timeline,
    activeIndex: 0,
    plainText: timeline.plain,
    state: "FOUND",
    trackName: title,
    artistName: "Artist " + title,
    albumName: "Album " + title,
    trackPath: path,
    loadId,
    durationMs: 15000,
  });
  controller.updateTrack(input("/музыка/песня1.flac", 1, "Песня 1", timelineA));
  controller.updatePlayback({ playing: true });
  controller.tick(1000, measureText);
  controller.tick(1100, measureText);
  const before = controller.tick(1200, measureText);
  assert.ok(before.motionClock.animationMs > 0);

  // Switch to a different same-length Cyrillic path.
  controller.updateTrack(input("/музыка/песня2.flac", 2, "Песня 2", timelineB));
  const switched = controller.getRenderState(measureText);
  assert.equal(switched.track.trackId, "/музыка/песня2.flac");
  assert.equal(switched.track.trackName, "Песня 2");
  assert.equal(switched.track.artistName, "Artist Песня 2");
  assert.equal(switched.track.albumName, "Album Песня 2");
  assert.equal(switched.track.plain, "line B");
  assert.equal(switched.motionClock.animationMs, 0, "new track must reset clock");
  const switchedWords =
    switched.scene.layers.find((l) => l.kind === "foreground")?.words ?? [];
  assert.ok(switchedWords.length > 0);
  assert.equal(switchedWords.some((w) => w.word?.text === "A"), false);
  assert.equal(switchedWords.some((w) => w.word?.text === "B"), true);

  // Reload the same path with a new loadId => distinct identity and reset.
  controller.updatePlayback({ playing: true });
  controller.tick(2000, measureText);
  controller.tick(2100, measureText);
  const beforeReload = controller.tick(2200, measureText);
  assert.ok(beforeReload.motionClock.animationMs > 0);
  controller.updateTrack(input("/музыка/песня2.flac", 3, "Песня 2", timelineB));
  const reloaded = controller.getRenderState(measureText);
  assert.equal(reloaded.motionClock.animationMs, 0, "new loadId must reset scene");
});

// ---------------- QA-019 word sync contract ----------------

const ENHANCED_LRC = [
  "[00:00.00]<00:00.00>Hello <00:00.50>world",
  "[00:02.00]<00:02.00>Second <00:02.40>line",
].join("\n");

const PLAIN_LRC = "[00:00.00]Hello world\n[00:02.00]Second line";

test("QA-019: enhanced LRC keeps word timings through parser -> timeline -> adapter", () => {
  const parsed = parseLrc(ENHANCED_LRC);
  assert.equal(parsed.hasWordTimestamps, true);
  assert.ok(parsed.lines[0].words && parsed.lines[0].words.length === 2);

  const timeline = buildLyricTimeline({
    plain: parsed.plain,
    lines: parsed.lines,
  });
  assert.equal(timeline.kind, "timed");
  assert.equal(timeline.hasWordSync, true);
  assert.equal(timeline.lines[0].words?.length, 2);
  assert.equal(timeline.lines[0].words?.[0].text, "Hello");
  assert.equal(timeline.lines[0].words?.[0].startTime, 0);
  assert.equal(timeline.lines[0].words?.[1].startTime, 0.5);
  assert.equal(timeline.lines[1].words?.[1].startTime, 2.4);

  const track = adaptLyricsForKinetic({
    source: "LIVE",
    timeline,
    activeIndex: 0,
    plainText: timeline.plain,
    state: "FOUND",
    trackName: "word song",
    artistName: "Artist",
    albumName: "Album",
    trackPath: "/m/word-song.flac",
    loadId: 1,
  });
  assert.equal(track.hasRealWordSync, true);
  const words = track.lines[0].words;
  assert.equal(words[0].source, "real");
  assert.equal(words[0].startMs, 0);
  assert.equal(words[1].source, "real");
  assert.equal(words[1].startMs, 500);
  assert.equal(words[1].durationMs, 1500);
});

test("QA-019: plain LRC has no word sync and no fabricated timings", () => {
  const parsed = parseLrc(PLAIN_LRC);
  assert.equal(parsed.hasWordTimestamps, false);
  const timeline = buildLyricTimeline({
    plain: parsed.plain,
    lines: parsed.lines,
  });
  assert.equal(timeline.hasWordSync, false);
  assert.equal(timeline.lines.every((line) => line.words === undefined), true);

  const track = adaptLyricsForKinetic({
    source: "LIVE",
    timeline,
    activeIndex: 0,
    plainText: timeline.plain,
    state: "FOUND",
    trackName: "plain song",
    artistName: "Artist",
    albumName: "Album",
    trackPath: "/m/plain.flac",
    loadId: 1,
  });
  assert.equal(track.hasRealWordSync, false);
  for (const line of track.lines) {
    for (const word of line.words) {
      assert.equal(word.source, "synthetic");
      assert.equal(word.startMs, undefined);
    }
  }
});

test("QA-019: invalid or mismatched word timings are rejected (hasWordSync false)", () => {
  const mismatched = buildLyricTimeline({
    plain: "Hello world",
    lines: [
      {
        text: "Hello world",
        startTime: 0,
        words: [
          { text: "Different", startTime: 0 },
          { text: "words", startTime: 0.5 },
        ],
      },
    ],
  });
  assert.equal(mismatched.hasWordSync, false);
  assert.equal(mismatched.lines[0].words, undefined);

  const invalid = buildLyricTimeline({
    plain: "Hello world",
    lines: [
      {
        text: "Hello world",
        startTime: 0,
        words: [
          { text: "Hello", startTime: Number.NaN },
          { text: "world", startTime: 0.5 },
        ],
      },
    ],
  });
  assert.equal(invalid.hasWordSync, false);
  assert.equal(invalid.lines[0].words, undefined);

  const wrongCount = buildLyricTimeline({
    plain: "Hello world",
    lines: [
      {
        text: "Hello world",
        startTime: 0,
        words: [{ text: "Hello", startTime: 0 }],
      },
    ],
  });
  assert.equal(wrongCount.hasWordSync, false);
});

test("QA-019: switching track does not carry old word timings", () => {
  const parsedEnhanced = parseLrc(ENHANCED_LRC);
  const enhancedTimeline = buildLyricTimeline({
    plain: parsedEnhanced.plain,
    lines: parsedEnhanced.lines,
  });
  const parsedPlain = parseLrc(PLAIN_LRC);
  const plainTimeline = buildLyricTimeline({
    plain: parsedPlain.plain,
    lines: parsedPlain.lines,
  });
  const controller = new KineticController();
  controller.updateTrack({
    source: "LIVE",
    timeline: enhancedTimeline,
    activeIndex: 0,
    plainText: enhancedTimeline.plain,
    state: "FOUND",
    trackName: "enhanced",
    artistName: "Artist",
    albumName: "Album",
    trackPath: "/m/enhanced.flac",
    loadId: 1,
  });
  controller.updatePlayback({ playing: true });
  controller.tick(0, measureText);
  const enhancedState = controller.getRenderState(measureText);
  assert.equal(enhancedState.track.hasRealWordSync, true);

  controller.updateTrack({
    source: "LIVE",
    timeline: plainTimeline,
    activeIndex: 0,
    plainText: plainTimeline.plain,
    state: "FOUND",
    trackName: "plain",
    artistName: "Artist",
    albumName: "Album",
    trackPath: "/m/plain.flac",
    loadId: 2,
  });
  const plainState = controller.getRenderState(measureText);
  assert.equal(plainState.track.hasRealWordSync, false);
  assert.equal(plainState.track.trackId, "/m/plain.flac");
  assert.equal(
    plainState.track.lines.every((line) =>
      line.words.every((word) => word.source === "synthetic" && word.startMs === undefined),
    ),
    true,
  );
  // Word timeline debug cache was cleared/reset on track switch: old REAL
  // word timings must not survive into the new track.
  assert.notEqual(controller.getDebugState().wordMode, "REAL");
});

// ---------------- QA-025 CSP ----------------

test("QA-025: production and dev CSP are restrictive and allow required architecture", () => {
  const config = JSON.parse(
    readFileSync(path.join(root, "src-tauri/tauri.conf.json"), "utf8"),
  );
  const security = config.app.security;
  assert.equal(typeof security.csp, "string");
  assert.ok(security.csp.length > 0, "production CSP must be enabled");
  assert.equal(typeof security.devCsp, "string");
  assert.ok(security.devCsp.length > 0, "dev CSP must be defined");

  const prod = security.csp;
  assert.match(prod, /default-src 'self'/);
  // KINETIC V2 ships its reference engine inline. Tauri must leave the
  // script-src directive untouched so the inline engine runs, while
  // unsafe-eval and wildcard sources stay forbidden.
  assert.match(prod, /script-src 'self' 'unsafe-inline'(?:;|$)/);
  assert.deepEqual(security.dangerousDisableAssetCspModification, ["script-src"]);
  assert.doesNotMatch(prod, /unsafe-eval/);
  assert.doesNotMatch(prod, /\*/);
  assert.match(prod, /connect-src[^;]*ipc:/);
  assert.match(prod, /connect-src[^;]*http:\/\/ipc\.localhost/);
  assert.match(prod, /connect-src[^;]*https:\/\/lrclib\.net/);
  assert.match(prod, /img-src[^;]*asset:/);
  assert.match(prod, /img-src[^;]*http:\/\/asset\.localhost/);
  assert.match(prod, /img-src[^;]*data:/);
  assert.match(prod, /object-src 'none'/);
  assert.match(prod, /frame-src 'none'/);

  const dev = security.devCsp;
  assert.match(dev, /connect-src[^;]*ws:\/\/localhost:1420/);
  assert.match(dev, /connect-src[^;]*https:\/\/lrclib\.net/);
  assert.match(dev, /img-src[^;]*asset:/);
  assert.match(dev, /connect-src[^;]*ipc:/);

  // Asset protocol remains enabled with narrow artwork-only scope.
  assert.equal(security.assetProtocol.enable, true);
  assert.deepEqual(security.assetProtocol.scope, ["$APPDATA/artwork/*"]);

  // Unused opener JS permission removed; required capabilities remain.
  const capability = JSON.parse(
    readFileSync(
      path.join(root, "src-tauri/capabilities/default.json"),
      "utf8",
    ),
  );
  assert.equal(capability.permissions.includes("opener:default"), false);
  assert.ok(capability.permissions.includes("core:default"));
  assert.ok(capability.permissions.includes("core:event:default"));
  assert.ok(capability.permissions.includes("dialog:default"));
});
