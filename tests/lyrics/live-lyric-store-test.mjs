import assert from "node:assert/strict";
import { test } from "node:test";
import {
  getLiveLyricIndex,
  setLiveLyricIndex,
  subscribeLiveLyricIndex,
} from "../../src/lyrics/live-lyric-store.ts";

test("LIVE lyric store notifies only on a real line change", () => {
  setLiveLyricIndex(-1);
  let calls = 0;
  const unsubscribe = subscribeLiveLyricIndex(() => {
    calls += 1;
  });

  setLiveLyricIndex(0);
  setLiveLyricIndex(0);
  setLiveLyricIndex(2);

  assert.equal(getLiveLyricIndex(), 2);
  assert.equal(calls, 2);

  unsubscribe();
  setLiveLyricIndex(3);
  assert.equal(calls, 2);

  setLiveLyricIndex(-1);
});
