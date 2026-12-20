import assert from "node:assert/strict";
import { test } from "node:test";
import {
  selectTransition,
  advanceTransitionProgress,
  transitionDurationMs,
} from "../../src/kinetic/transitions.ts";
const KINDS = [
  "MONOLITH",
  "LEDGER",
  "CONVEYOR",
  "SHAFT",
  "ORBIT",
  "QUOTE",
  "WINDOW_CUT",
];

test("transitions are deterministic and selected from shot pairs", () => {
  const reachable = new Set();
  for (const previous of [null, ...KINDS]) {
    for (const next of KINDS) {
      for (const energy of [0, 0.17, 0.5, 0.8]) {
        const plan = selectTransition(previous, next, energy);
        assert.ok(["cut", "dissolve", "push", "scale_reveal", "depth_crossfade"].includes(plan.kind));
        assert.ok(plan.durationMs > 0);
        assert.equal(plan.durationMs, transitionDurationMs(plan.kind));
        reachable.add(plan.kind);
      }
    }
  }
  assert.ok(reachable.has("cut"));
  assert.ok(reachable.has("dissolve"));
  assert.ok(reachable.has("push"));
  assert.ok(reachable.size >= 4, `expected at least four transition kinds, got ${[...reachable].join(", ")}`);
});

test("previous null always uses cut", () => {
  for (const next of KINDS) {
    for (const energy of [0, 0.5, 0.9]) {
      assert.equal(selectTransition(null, next, energy).kind, "cut");
    }
  }
});

test("same shot uses dissolve", () => {
  for (const id of KINDS) {
    assert.equal(selectTransition(id, id, 0.5).kind, "dissolve");
  }
});

test("advanceTransitionProgress is monotonic and clamped", () => {
  let progress = 0;
  for (let i = 0; i < 10; i += 1) {
    const before = progress;
    progress = advanceTransitionProgress(progress, 0.1, 500, true, false);
    assert.ok(progress >= before);
    assert.ok(progress <= 1);
  }
  assert.equal(progress, 1);

  const frozen = advanceTransitionProgress(0.25, 0.1, 500, false, false);
  assert.equal(frozen, 0.25);

  const reduced = advanceTransitionProgress(0.25, 0.1, 500, true, true);
  assert.equal(reduced, 1);
});
