import assert from "node:assert/strict";
import { test } from "node:test";
import { ShotDirector, shotBuildInputFor } from "../../src/kinetic/shot-director.ts";
import {
  buildSafeFallback,
  buildShot,
  resolveCollisions,
  validateShotPlan,
} from "../../src/kinetic/shot-library.ts";
import {
  compositionIssueMessages,
  validateComposition,
} from "../../src/kinetic/composition-validation.ts";
import { focalPolicyForShot } from "../../src/kinetic/display-policy.ts";
import { DEFAULT_KINETIC_THEME } from "../../src/kinetic/kinetic-types.ts";
import { CameraDirector } from "../../src/kinetic/camera-director.ts";
import {
  applyCameraToObb,
  obbFromCenter,
  obbFromWord,
  obbInsideRect,
  obbVisibleFractionInRect,
  safeRect,
} from "../../src/kinetic/geometry.ts";
import { WordLayoutEngine, splitTextToWidth } from "../../src/kinetic/word-layout-engine.ts";

const measureText = (text, fontSize) => ({
  width: text.length * fontSize * 0.58,
  height: fontSize * 1.18,
});

const baseLine = (index, text) => ({
  index,
  text,
  words: text
    .split(/\s+/)
    .filter(Boolean)
    .map((t, i) => ({ text: t, indexInLine: i, source: "synthetic" })),
});

const TEXT_CASES = [
  ["single word", "LIGHT"],
  ["two words", "HOLD ON"],
  ["typical lyric", "WE ARE MADE OF LIGHT AND NOISE"],
  [
    "very long lyric",
    "THIS IS A VERY LONG LYRIC LINE THAT KEEPS GOING AND GOING UNTIL IT MUST WRAP OR SHRINK",
  ],
  ["all caps", "SIGNAL RISING THROUGH THE STATIC"],
  ["CJK", "光の中で踊る夜の音楽"],
  ["RTL", "نحن مصنوعون من الضوء"],
  ["emoji", "DON'T STOP ✨ THE NIGHT"],
  ["repeated words", "NO NO NO NO NO NO NO NO"],
  ["unbroken token", "SUPERCALIFRAGILISTICEXPIALIDOCIOUSANDMORE"],
];

const VIEWPORTS = [
  { width: 1440, height: 814, dpr: 1 },
  { width: 1920, height: 1080, dpr: 1 },
  { width: 390, height: 844, dpr: 1 },
  { width: 2560, height: 1440, dpr: 2 },
];

function inputFor(text, index, view) {
  const line = baseLine(index, text);
  return {
    ...shotBuildInputFor(
      line,
      view,
      measureText,
      "KAY / KINETIC",
      DEFAULT_KINETIC_THEME,
      false,
    ),
    trackId: `visual-integrity|${index}`,
    energy: 0.5,
    previousShot: null,
  };
}

test("every directed plan is valid across the text, viewport and DPR corpus", () => {
  const director = new ShotDirector();
  for (const [caseName, text] of TEXT_CASES) {
    for (const view of VIEWPORTS) {
      const input = inputFor(text, 0, view);
      const plan = director.direct(input);
      const context = `${caseName} at ${view.width}x${view.height}@${view.dpr}dpr (${plan.id})`;
      assert.ok(plan.valid, `${context}: ${plan.issues.join("; ")}`);
      assert.equal(validateShotPlan(plan).length, 0, context);
      assert.ok(plan.units.length > 0, `${context}: no units`);
      if (plan.fallback) {
        assert.equal(
          plan.focalPolicy,
          "CONTAIN",
          `${context}: fallback must use strict CONTAIN`,
        );
      } else {
        assert.ok(
          plan.focalPolicy === focalPolicyForShot(plan.id),
          `${context}: policy ${plan.focalPolicy} does not match shot`,
        );
      }
      assert.ok(
        plan.focalVisible >= 0.9 - 1e-6,
        `${context}: focal visible ${plan.focalVisible}`,
      );
      for (const unit of plan.units.slice(1)) {
        assert.ok(unit.word.text.trim().length > 0, `${context}: empty unit`);
      }
    }
  }
});

test("composition is deterministic for identical pathological inputs", () => {
  const director = new ShotDirector();
  const view = VIEWPORTS[2];
  for (const [caseName, text] of TEXT_CASES) {
    const input = inputFor(text, 3, view);
    const a = director.direct(input);
    const b = director.direct(input);
    assert.equal(a.id, b.id, caseName);
    assert.equal(a.units.length, b.units.length, caseName);
    for (let i = 0; i < a.units.length; i += 1) {
      assert.equal(a.units[i].x, b.units[i].x, caseName);
      assert.equal(a.units[i].y, b.units[i].y, caseName);
      assert.equal(a.units[i].fontSize, b.units[i].fontSize, caseName);
      assert.equal(a.units[i].word.text, b.units[i].word.text, caseName);
    }
  }
});

test("display policy is strict CONTAIN for every shot", () => {
  const view = VIEWPORTS[0];
  for (const id of [
    "MONOLITH",
    "LEDGER",
    "CONVEYOR",
    "SHAFT",
    "ORBIT",
    "QUOTE",
    "WINDOW_CUT",
    "STREAM",
    "TYPEWRITER",
    "ECHO",
    "PILLARS",
    "BANNERS",
    "TILT",
  ]) {
    const plan = buildShot(id, inputFor("EVERY BEAT A SMALL UNIVERSE", 0, view), 7);
    assert.equal(plan.focalPolicy, "CONTAIN", id);
  }
});

test("safe fallback is valid for every pathological line and viewport", () => {
  for (const [caseName, text] of TEXT_CASES) {
    for (const view of VIEWPORTS) {
      const input = inputFor(text, 1, view);
      const plan = buildSafeFallback(input, 42);
      const context = `${caseName} at ${view.width}x${view.height}`;
      assert.ok(plan.valid, `${context}: ${plan.issues.join("; ")}`);
      assert.equal(validateShotPlan(plan).length, 0, context);
      assert.ok(plan.units.length > 0, context);
      assert.equal(
        plan.focalPolicy,
        "CONTAIN",
        `${context}: fallback must use strict CONTAIN`,
      );
      assert.ok(plan.focalVisible >= 0.9 - 1e-6, context);
      for (const unit of plan.units.slice(1)) {
        if (unit.role === "label" || unit.role === "echo") continue;
        assert.ok(
          obbInsideRect(obbFromWord(unit), plan.safeRect, 1),
          `${context}: support outside safe rect`,
        );
      }
    }
  }
});

test("unbroken 200-character token is split without losing graphemes", () => {
  const token = "W".repeat(200);
  const input = inputFor(token, 0, VIEWPORTS[2]);
  const plan = buildSafeFallback(input, 3);
  assert.ok(plan.valid, plan.issues.join("; "));
  const displayText = plan.units
    .filter((unit) => unit.role === "display" || unit.role === "accent")
    .map((unit) => unit.word.text)
    .join("");
  assert.equal(displayText, token);
  const minimum = plan.focalPolicy === "CONTAIN" ? 0.9 : 0.58;
  assert.ok(plan.focalVisible >= minimum - 1e-6);
  for (const unit of plan.units.slice(1)) {
    if (unit.role === "echo") continue;
    assert.ok(
      obbInsideRect(obbFromWord(unit), plan.safeRect, 1),
      `support outside safe rect: ${unit.word.text}`,
    );
  }
});

test("collision exhaustion reports invalid instead of accepting unresolved units", () => {
  const input = inputFor("COLLISION", 0, VIEWPORTS[2]);
  const safe = { x: 20, y: 20, width: 64, height: 64 };
  const focal = {
    word: { text: "COLLISION", indexInLine: 0, source: "synthetic" },
    x: 52,
    y: 52,
    fontSize: 24,
    rotate: 0,
    scale: 1,
    opacity: 1,
    zIndex: 2,
    role: "display",
    textWidth: 56,
    textHeight: 28,
  };
  const crowded = Array.from({ length: 8 }, (_, i) => ({
    ...focal,
    word: { text: `support-${i}`, indexInLine: i + 1, source: "synthetic" },
    role: "support",
    zIndex: 1,
  }));
  const result = resolveCollisions(focal, crowded, input, safe);
  assert.equal(result.valid, false);
  assert.ok(result.issues.length > 0);
  assert.ok(result.units.includes(focal));
  assert.ok(result.units.length < crowded.length + 1);
  assert.deepEqual(result.dropped, []);
});

test("optional labels may be dropped, but essential units never are", () => {
  const input = inputFor("LABELS", 0, VIEWPORTS[2]);
  const safe = { x: 20, y: 20, width: 64, height: 64 };
  const focal = {
    word: { text: "LABELS", indexInLine: 0, source: "synthetic" },
    x: 52,
    y: 52,
    fontSize: 24,
    rotate: 0,
    scale: 1,
    opacity: 1,
    zIndex: 2,
    role: "display",
    textWidth: 40,
    textHeight: 28,
  };
  const labels = Array.from({ length: 4 }, (_, i) => ({
    ...focal,
    word: { text: `label-${i}`, indexInLine: 0, source: "synthetic" },
    role: "label",
    zIndex: 3,
  }));
  const optional = resolveCollisions(focal, labels, input, safe);
  assert.ok(optional.dropped.length > 0);

  const support = labels.map((unit) => ({ ...unit, role: "support" }));
  const essential = resolveCollisions(focal, support, input, safe);
  assert.equal(essential.dropped.length, 0);
  assert.equal(essential.valid, false);
});

test("intentional overlaps are only accepted through a shared overlapGroup", () => {
  const plan = buildSafeFallback(inputFor("OVERLAP", 0, VIEWPORTS[0]), 9);
  assert.ok(plan.valid);
  const focal = plan.units[0];
  const echo = {
    ...focal,
    word: { ...focal.word, text: "OVERLAP", indexInLine: 99 },
    role: "echo",
    zIndex: 1,
    intentionalOverlap: true,
    overlapGroup: "stack",
  };

  const groupedFocal = { ...focal, overlapGroup: "stack" };
  const allowed = validateComposition({
    ...plan,
    units: [groupedFocal, echo],
  });
  assert.ok(
    !allowed.some((entry) => entry.code === "unintended_overlap"),
    compositionIssueMessages(allowed).join("; "),
  );

  const untyped = validateComposition({
    ...plan,
    units: [groupedFocal, { ...echo, overlapGroup: undefined }],
  });
  assert.ok(untyped.some((entry) => entry.code === "invalid_overlap_metadata"));
  assert.ok(untyped.some((entry) => entry.code === "unintended_overlap"));
});

test("validator rejects camera targets that would break the policy", () => {
  const plan = buildSafeFallback(inputFor("CAMERA", 0, VIEWPORTS[0]), 5);
  assert.ok(plan.valid);
  const bad = validateComposition({
    ...plan,
    camera: { ...plan.camera, target: { ...plan.camera.target, x: 500, zoom: 1.4 } },
  });
  assert.ok(bad.some((entry) => entry.code === "invalid_camera"));

  const label = plan.units.find((unit) => unit.role === "label");
  assert.ok(label);
  const outside = {
    ...label,
    x: 2,
    y: 2,
  };
  const units = plan.units.map((unit) => (unit === label ? outside : unit));
  const clipped = validateComposition({ ...plan, units });
  assert.ok(clipped.some((entry) => entry.code === "support_outside_safe"));
});

test("runtime CONTAIN camera keeps a valid focal inside the safe rect", () => {
  const view = VIEWPORTS[0];
  const plan = buildSafeFallback(inputFor("HOLD THE MOMENT", 0, view), 11);
  assert.ok(plan.valid);
  assert.equal(plan.focalPolicy, "CONTAIN");
  const director = new CameraDirector();
  director.setViewport(view.width, view.height);
  const audio = { low: 0.4, mid: 0.2, high: 0.1, rms: 0.3, peak: 0.5, updatedAt: 0 };
  let state = director.aim(
    plan.camera,
    plan.focalBounds,
    audio,
    0.1,
    true,
    plan.focalPolicy,
    plan.safeRect,
    [],
  );
  for (let i = 0; i < 40; i += 1) {
    state = director.aim(
      plan.camera,
      plan.focalBounds,
      audio,
      0.1,
      true,
      plan.focalPolicy,
      plan.safeRect,
      [],
    );
  }
  const visible = obbVisibleFractionInRect(
    applyCameraToObb(plan.focalBounds, state, view.width, view.height, 1),
    plan.safeRect,
  );
  assert.ok(visible >= 0.9 - 1e-3, `visible=${visible}`);
});

test("grapheme-aware splitting preserves emoji clusters", () => {
  const text = "👩‍🚀👩‍🚀👩‍🚀👩‍🚀";
  const chunks = splitTextToWidth(text, 20, 30, measureText);
  assert.equal(chunks.join(""), text);
  for (const chunk of chunks) {
    assert.ok(chunk.length > 0);
    assert.ok(!/^[\uD800-\uDBFF]$/.test(chunk), "chunk is a lone high surrogate");
    assert.ok(!/^[\uDC00-\uDFFF]$/.test(chunk), "chunk is a lone low surrogate");
  }
});

test("long unbroken tokens stay inside the canvas in every layout", () => {
  const engine = new WordLayoutEngine();
  const line = baseLine(0, "W".repeat(160));
  for (const layoutId of ["CENTER", "STACK", "FLOW", "HERO", "DIAGONAL", "COLUMN"]) {
    const result = engine.layout({
      line,
      layoutId,
      viewSize: VIEWPORTS[2],
      measureText,
      reducedMotion: false,
    });
    for (const word of result.words) {
      assert.ok(
        word.x >= 0 && word.x <= VIEWPORTS[2].width,
        `${layoutId}: x=${word.x}`,
      );
      assert.ok(
        word.y >= 0 && word.y <= VIEWPORTS[2].height,
        `${layoutId}: y=${word.y}`,
      );
    }
  }
});
