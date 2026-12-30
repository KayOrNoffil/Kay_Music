import test from "node:test";
import assert from "node:assert/strict";
import {
  buildReferenceTrackPayload,
  referenceTrackSignature,
} from "../../src/kinetic-v2/kinetic-v2-track.ts";
import {
  createDefaultCreativeSettings,
  sanitizeCreativeSettings,
} from "../../src/ui/creative/creative-settings.ts";

function track(overrides = {}) {
  const lines = overrides.lines ?? [
    {
      index: 0,
      text: "first line",
      startMs: 1000,
      words: [
        { text: "first", indexInLine: 0, startMs: 1000, source: "real" },
        { text: "line", indexInLine: 1, startMs: 1400, source: "real" },
      ],
    },
  ];
  return {
    trackId: "track-1",
    trackName: "A Song",
    artistName: "An Artist",
    albumName: "An Album",
    durationMs: 20000,
    source: "LIVE",
    syncMode: "LINE_SYNC",
    hasRealWordSync: true,
    plain: "",
    lines,
    activeLineIndex: 0,
    updatedAt: 1,
    ...overrides,
  };
}

test("V2 track payload keeps authoritative line and real word times in seconds", () => {
  const payload = buildReferenceTrackPayload(track(), true, 2500, 20000);
  assert.equal(payload.positionSec, 2.5);
  assert.equal(payload.durationSec, 20);
  assert.equal(payload.playing, true);
  assert.deepEqual(payload.lines, [
    { t: 1, text: "first line", wt: [1, 1.4] },
  ]);
});

test("V2 track payload drops synthetic word times but keeps the line time", () => {
  const payload = buildReferenceTrackPayload(
    track({
      hasRealWordSync: false,
      lines: [
        {
          index: 0,
          text: "first line",
          startMs: 1000,
          words: [
            { text: "first", indexInLine: 0, startMs: 1000, source: "synthetic" },
            { text: "line", indexInLine: 1, startMs: 1400, source: "synthetic" },
          ],
        },
      ],
    }),
    false,
    0,
    20000,
  );
  assert.deepEqual(payload.lines, [{ t: 1, text: "first line" }]);
});

test("V2 track payload spreads plain lyrics without claiming word accuracy", () => {
  const payload = buildReferenceTrackPayload(
    track({
      syncMode: "PLAIN",
      hasRealWordSync: false,
      lines: [],
      plain: "one\ntwo\nthree",
      durationMs: 12000,
    }),
    true,
    0,
    12000,
  );
  assert.deepEqual(
    payload.lines.map((line) => line.t),
    [0, 4, 8],
  );
  assert.equal(payload.lines.some((line) => line.wt), false);
});

test("V2 track payload repairs duplicate/out-of-order line times monotonically", () => {
  const payload = buildReferenceTrackPayload(
    track({
      lines: [
        { index: 0, text: "a", startMs: 5000, words: [] },
        { index: 1, text: "b", startMs: 5000, words: [] },
        { index: 2, text: "c", startMs: 1000, words: [] },
      ],
    }),
    true,
    0,
  );
  const times = payload.lines.map((line) => line.t);
  assert.ok(times.every((time, index) => index === 0 || time > times[index - 1]));
  assert.equal(times[0], 5);
  assert.equal(times[1], 5.05);
});

test("V2 track signature changes with lyric content but not playback state", () => {
  const payloadA = buildReferenceTrackPayload(track(), false, 1000);
  const payloadB = buildReferenceTrackPayload(track(), true, 9000);
  assert.equal(
    referenceTrackSignature(payloadA),
    referenceTrackSignature(payloadB),
  );

  const payloadC = buildReferenceTrackPayload(
    track({ lines: [{ index: 0, text: "changed", startMs: 1000, words: [] }] }),
    true,
    0,
  );
  assert.notEqual(
    referenceTrackSignature(payloadA),
    referenceTrackSignature(payloadC),
  );
});

test("V2 engine setting is persisted through the creative sanitizer", () => {
  const defaults = createDefaultCreativeSettings();
  const v2 = sanitizeCreativeSettings({ ...defaults, kineticEngine: "v2" });
  assert.equal(v2.kineticEngine, "v2");
  const fallback = sanitizeCreativeSettings({
    ...defaults,
    kineticEngine: "unknown",
  });
  assert.equal(fallback.kineticEngine, "v1");
  const missing = sanitizeCreativeSettings(defaults);
  assert.equal(missing.kineticEngine, "v1");
});
