// KINETIC K2.5b cinematic expression, spatial continuity, and shot variety tests.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  buildSafeFallback,
  buildShot,
  validateShotPlan,
} from "../../src/kinetic/shot-library.ts";
import {
  ShotDirector,
  shotBuildInputFor,
} from "../../src/kinetic/shot-director.ts";
import { SHOT_IDS } from "../../src/kinetic/shot-types.ts";
import { focalPolicyForShot } from "../../src/kinetic/display-policy.ts";
import {
  compositionIssueMessages,
  validateComposition,
} from "../../src/kinetic/composition-validation.ts";
import { buildLineContext } from "../../src/kinetic/line-context.ts";
import { matchWords } from "../../src/kinetic/word-transition.ts";
import { CameraDirector } from "../../src/kinetic/camera-director.ts";
import { defaultCameraState } from "../../src/kinetic/camera.ts";
import {
  obbFromCenter,
  obbFromWord,
  obbInsideRect,
  obbVisibleFraction,
  safeRect,
} from "../../src/kinetic/geometry.ts";
import { DEFAULT_KINETIC_THEME } from "../../src/kinetic/kinetic-types.ts";

const measureText = (text, fontSize) => ({
  width: text.length * fontSize * 0.58,
  height: fontSize * 1.18,
});

const makeLine = (index, text, startMs = index * 5000) => ({
  index,
  text,
  startMs,
  endMs: startMs + 5000,
  words: text
    .split(/\s+/)
    .filter(Boolean)
    .map((t, i) => ({ text: t, indexInLine: i, source: "synthetic" })),
});

const makeInput = (line, view, overrides = {}) => {
  const base = shotBuildInputFor(
    line,
    view,
    measureText,
    overrides.labelText ?? "KAY / KINETIC",
    DEFAULT_KINETIC_THEME,
    false,
  );
  return {
    ...base,
    trackId: overrides.trackId ?? "k25b-test",
    energy: overrides.energy ?? 0.5,
    previousShot: overrides.previousShot ?? null,
  };
};

const VIEWPORTS = [
  { width: 1440, height: 814, dpr: 1 },
  { width: 1920, height: 1080, dpr: 1 },
  { width: 390, height: 844, dpr: 1 },
  { width: 2560, height: 1440, dpr: 2 },
];

const TYPICAL = "WE ARE MADE OF LIGHT AND NOISE";

test("shot catalog has at least 12 distinct usable compositions", () => {
  assert.ok(SHOT_IDS.length >= 12, `got ${SHOT_IDS.length}`);
  const line = makeLine(0, TYPICAL);
  const view = VIEWPORTS[0];
  const seen = new Set();
  for (const id of SHOT_IDS) {
    const input = makeInput(line, view);
    const plan = buildShot(id, input, 7);
    assert.ok(
      plan.valid,
      `${id} at ${view.width}x${view.height} invalid: ${plan.issues.join("; ")}`,
    );
    assert.equal(
      validateShotPlan(plan).length,
      0,
      `${id} at ${view.width}x${view.height} has validation issues`,
    );
    assert.equal(
      plan.focalPolicy,
      "CONTAIN",
      `${id} must use strict CONTAIN for essential lyrics`,
    );
    assert.ok(
      plan.units.length > 0,
      `${id} must place at least the focal word`,
    );
    for (const unit of plan.units) {
      assert.ok(
        obbInsideRect(obbFromWord(unit), {
          x: 0,
          y: 0,
          width: view.width,
          height: view.height,
        }, 1),
        `${id} unit ${unit.word.text} outside viewport`,
      );
    }
    seen.add(id);
  }
  assert.equal(seen.size, SHOT_IDS.length);
});

test("every shot produces genuinely distinct focal geometry", () => {
  const line = makeLine(0, TYPICAL);
  const view = VIEWPORTS[0];
  const positions = new Map();
  for (const id of SHOT_IDS) {
    const plan = buildShot(id, makeInput(line, view), 7);
    assert.ok(plan.valid, `${id}: ${plan.issues.join("; ")}`);
    const f = obbFromWord(plan.focal);
    positions.set(
      id,
      `${Math.round(f.cx)}|${Math.round(f.cy)}|${Math.round(f.halfWidth)}|${plan.focal.role}`,
    );
  }
  const unique = new Set(positions.values());
  assert.ok(
    unique.size >= 8,
    `expected at least 8 distinct focal geometries, got ${unique.size}`,
  );
});

test("strict containment: no shot uses BLEED for essential lyrics", () => {
  const line = makeLine(0, TYPICAL);
  const view = VIEWPORTS[0];
  for (const id of SHOT_IDS) {
    const plan = buildShot(id, makeInput(line, view), 7);
    assert.ok(plan.valid, `${id}: ${plan.issues.join("; ")}`);
    assert.equal(plan.focalPolicy, "CONTAIN", id);
    assert.ok(plan.focalVisible >= 0.9 - 1e-6, `${id} focal visible`);
    assert.ok(
      plan.camera.target.zoom >= 0.9 && plan.camera.target.zoom <= 1.1,
      `${id} camera zoom`,
    );
  }
});

test("safe fallback is strictly contained for every pathological line and viewport", () => {
  const cases = [
    ["single word", "LIGHT"],
    ["two words", "HOLD ON"],
    ["typical", TYPICAL],
    ["very long", "THIS IS A VERY LONG LYRIC LINE THAT KEEPS GOING AND GOING UNTIL IT MUST WRAP OR SHRINK"],
    ["all caps", "SIGNAL RISING THROUGH THE STATIC"],
    ["CJK", "光の中で踊る夜の音楽"],
    ["RTL", "نحن مصنوعون من الضوء"],
    ["emoji", "DON'T STOP ✨ THE NIGHT"],
    ["repeated", "NO NO NO NO NO NO NO NO"],
    ["unbroken", "SUPERCALIFRAGILISTICEXPIALIDOCIOUSANDMORE"],
  ];
  for (const [, text] of cases) {
    for (const view of VIEWPORTS) {
      const line = makeLine(0, text);
      const plan = buildSafeFallback(makeInput(line, view), 42);
      assert.ok(
        plan.valid,
        `${text} at ${view.width}x${view.height}: ${plan.issues.join("; ")}`,
      );
      assert.equal(validateShotPlan(plan).length, 0);
      assert.equal(plan.focalPolicy, "CONTAIN");
      assert.ok(plan.focalVisible >= 0.9 - 1e-6, `${text} focal visible`);
      for (const unit of plan.units.slice(1)) {
        if (unit.role === "label" || unit.role === "echo") continue;
        assert.ok(
          obbInsideRect(obbFromWord(unit), plan.safeRect, 1),
          `${text} support outside safe rect`,
        );
      }
    }
  }
});

test("camera behaviors are meaningfully distinct", () => {
  const view = VIEWPORTS[0];
  const focal = obbFromCenter(view.width / 2, view.height / 2, 80, 60, 0);
  const audio = { low: 0, mid: 0, high: 0, rms: 0, peak: 0, updatedAt: 0 };
  const targets = new Map();
  for (const id of SHOT_IDS) {
    const plan = buildShot(id, makeInput(makeLine(0, TYPICAL), view), 7);
    const d = new CameraDirector();
    d.setViewport(view.width, view.height);
    if (plan.camera.behavior === "hold") {
      const safe = safeRect(view.width, view.height);
      const s1 = d.aim(
        plan.camera,
        focal,
        audio,
        0.05,
        true,
        "CONTAIN",
        safe,
        [],
      );
      const s2 = d.aim(
        plan.camera,
        focal,
        audio,
        0.05,
        true,
        "CONTAIN",
        safe,
        [],
      );
      assert.deepEqual(s1, s2, `${id} hold must be still`);
      assert.equal(s1.x, 0, `${id} hold x`);
      assert.equal(s1.y, 0, `${id} hold y`);
      assert.equal(s1.zoom, 1, `${id} hold zoom`);
    }
    targets.set(
      id,
      `${plan.camera.behavior}|${plan.camera.target.x.toFixed(2)}|${plan.camera.target.y.toFixed(2)}|${plan.camera.target.zoom.toFixed(2)}|${plan.camera.target.rotate.toFixed(2)}`,
    );
  }
  const unique = new Set(targets.values());
  assert.ok(
    unique.size >= 8,
    `expected at least 8 distinct camera behaviors, got ${unique.size}`,
  );
});

test("content-aware shot selection is deterministic", () => {
  const director = new ShotDirector();
  const view = VIEWPORTS[0];
  const line = makeLine(0, TYPICAL);
  const input = makeInput(line, view);
  const a = director.direct(input);
  const b = director.direct(input);
  assert.equal(a.id, b.id);
  assert.equal(a.focalPolicy, "CONTAIN");
  assert.ok(a.valid);
});

test("short lines prefer dramatic focal compositions", () => {
  const director = new ShotDirector();
  const view = VIEWPORTS[0];
  const dramatic = new Set([
    "MONOLITH",
    "BANNERS",
    "TILT",
    "WINDOW_CUT",
    "QUOTE",
  ]);
  for (const text of ["LIGHT", "HOLD ON", "NO NO"]) {
    const line = makeLine(0, text);
    const input = makeInput(line, view, { energy: 0.8 });
    const plan = director.direct(input);
    assert.ok(plan.valid, `${text}: ${plan.issues.join("; ")}`);
    assert.ok(
      dramatic.has(plan.id),
      `${text} short line should be dramatic, got ${plan.id}`,
    );
  }
});

test("long lines remain distributed and readable", () => {
  const director = new ShotDirector();
  const view = VIEWPORTS[0];
  const long =
    "THIS IS A VERY LONG LYRIC LINE THAT KEEPS GOING AND GOING UNTIL IT MUST WRAP OR SHRINK";
  const line = makeLine(0, long);
  const input = makeInput(line, view);
  const plan = director.direct(input);
  assert.ok(plan.valid, `${plan.issues.join("; ")}`);
  assert.equal(plan.focalPolicy, "CONTAIN");
  assert.ok(plan.focalVisible >= 0.9 - 1e-6, `long line focal visible`);
});

test("repeated lines preserve visual identity across selections", () => {
  const director = new ShotDirector();
  const view = VIEWPORTS[0];
  const line = makeLine(0, "THE SAME HOOK LINE");
  const input = makeInput(line, view);
  const first = director.direct(input);
  assert.ok(first.valid);
  const second = director.direct(input);
  assert.equal(second.id, first.id, "repeated line should reuse shot");
  const other = director.direct(
    makeInput(makeLine(0, "A DIFFERENT LINE NOW"), view),
  );
  assert.ok(other.valid);
});

test("line context detects repetition and suitability heuristically", () => {
  const track = {
    trackId: "t",
    trackName: "Test",
    artistName: "Artist",
    albumName: "Album",
    source: "LIVE",
    syncMode: "LINE_SYNC",
    hasRealWordSync: false,
    plain: "HOOK LINE\nother line\nHOOK LINE\nanother line",
    lines: [
      makeLine(0, "HOOK LINE", 0),
      makeLine(1, "other line", 5000),
      makeLine(2, "HOOK LINE", 10000),
      makeLine(3, "another line", 15000),
    ],
    activeLineIndex: 0,
    updatedAt: 0,
  };
  const result = buildLineContext(track);
  const hook = result.contexts[0];
  assert.ok(hook.isRepeatedLine, "HOOK LINE should be detected as repeated");
  assert.equal(hook.repeatCount, 2);
  assert.equal(hook.previousOccurrenceIndex, null);
  assert.equal(hook.nextOccurrenceIndex, 2);
  assert.ok(result.repeatedLines.has("hook line"));
  assert.ok(hook.focalSuitability > 0.5, "short repeated line should be suitable");
  const other = result.contexts[1];
  assert.ok(!other.isRepeatedLine);
});

test("word matching is deterministic and handles repeated words", () => {
  const outgoing = [makeUnit("NO", 0), makeUnit("NO", 1), makeUnit("NO", 2), makeUnit("STOP", 3)];
  const incoming = [makeUnit("NO", 0), makeUnit("NO", 1), makeUnit("GO", 2)];
  const { matches, outgoingOnly, incomingOnly } = matchWords(outgoing, incoming);
  assert.equal(matches.length, 2, "first two NOs match by index");
  assert.equal(matches[0].outgoing.word.indexInLine, 0);
  assert.equal(matches[1].outgoing.word.indexInLine, 1);
  assert.equal(outgoingOnly.length, 2, "third NO and STOP are outgoing-only");
  assert.equal(outgoingOnly[0].word.indexInLine, 2);
  assert.equal(outgoingOnly[1].word.text, "STOP");
  assert.equal(incomingOnly.length, 1, "GO is incoming-only");
  assert.equal(incomingOnly[0].word.text, "GO");
  const b = matchWords(outgoing, incoming);
  assert.equal(b.matches.length, matches.length);
});

function makeUnit(text, indexInLine) {
  return {
    word: { text, indexInLine, source: "synthetic" },
    x: 100 + indexInLine * 60,
    y: 200,
    fontSize: 48,
    rotate: 0,
    scale: 1,
    opacity: 1,
    zIndex: 1,
    role: "display",
  };
}

test("intermediate transition positions preserve containment for matched words", () => {
  const view = VIEWPORTS[0];
  const safe = safeRect(view.width, view.height);
  const outgoing = makeUnit("CARRIED", 0);
  outgoing.x = 100;
  outgoing.y = 300;
  const incoming = makeUnit("CARRIED", 0);
  incoming.x = 700;
  incoming.y = 400;
  const { matches } = matchWords([outgoing], [incoming]);
  assert.equal(matches.length, 1);
  const p = 0.5;
  const ease = 1 - Math.pow(1 - p, 3);
  const x = outgoing.x + (incoming.x - outgoing.x) * ease;
  const y = outgoing.y + (incoming.y - outgoing.y) * ease;
  assert.ok(x >= 0 && x <= view.width, `interpolated x ${x}`);
  assert.ok(y >= 0 && y <= view.height, `interpolated y ${y}`);
  const box = obbFromCenter(x, y, 60, 30, 0);
  assert.ok(obbInsideRect(box, safe, 0.5), "interpolated focal inside safe rect");
});
