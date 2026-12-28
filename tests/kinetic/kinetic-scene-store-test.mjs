import assert from "node:assert/strict";
import { test } from "node:test";
import {
  getKineticScene,
  setKineticScene,
  subscribeKineticScene,
} from "../../src/kinetic/kinetic-scene-store.ts";

test("KINETIC scene store notifies only on a real scene change", () => {
  setKineticScene(null);
  let calls = 0;
  const unsubscribe = subscribeKineticScene(() => {
    calls += 1;
  });

  setKineticScene("PILLARS");
  setKineticScene("PILLARS");
  setKineticScene(null);

  assert.equal(getKineticScene(), null);
  assert.equal(calls, 2);

  unsubscribe();
  setKineticScene("LEDGER");
  assert.equal(calls, 2);
  assert.equal(getKineticScene(), "LEDGER");

  setKineticScene(null);
});
