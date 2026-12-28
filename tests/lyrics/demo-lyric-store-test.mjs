import assert from "node:assert/strict";
import { test } from "node:test";
import {
  getDemoLyricIndex,
  setDemoLyricIndex,
  subscribeDemoLyricIndex,
} from "../../src/lyrics/demo-lyric-store.ts";

test("DEMO lyric store notifies only on a real line change", () => {
  setDemoLyricIndex(0);
  let calls = 0;
  const unsubscribe = subscribeDemoLyricIndex(() => {
    calls += 1;
  });

  setDemoLyricIndex(1);
  setDemoLyricIndex(1);
  setDemoLyricIndex(2);

  assert.equal(getDemoLyricIndex(), 2);
  assert.equal(calls, 2);

  unsubscribe();
  setDemoLyricIndex(3);
  assert.equal(calls, 2);
  assert.equal(getDemoLyricIndex(), 3);

  setDemoLyricIndex(0);
});
