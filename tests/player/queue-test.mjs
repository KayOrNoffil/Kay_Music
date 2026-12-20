// Player Core P2.0 — queue model tests (pure reducer, deterministic env).

import assert from "node:assert/strict";
import { test } from "node:test";
import {
  clearQueue,
  createQueueState,
  cycleRepeat,
  decideNext,
  decidePrevious,
  enqueue,
  enqueueNext,
  getCurrentItem,
  getUpNext,
  MAX_CONSECUTIVE_SKIPS,
  moveItem,
  PREVIOUS_RESTART_THRESHOLD_MS,
  recordSuccessfulStart,
  removeItem,
  selectCurrent,
  setRepeat,
  skipPlan,
  toggleShuffle,
} from "../../src/player/queue.ts";

/**
 * @typedef {object} TrackSnapshot
 * @property {string} id
 * @property {string} path
 * @property {string} title
 * @property {string} artist
 */

/**
 * @param {string} name
 * @returns {TrackSnapshot}
 */

/** Deterministic env: seeded LCG random, fixed clock, sequential ids. */
function makeEnv(seed = 42) {
  let state = seed;
  const random = () => {
    state = (state * 1664525 + 1013904223) % 4294967296;
    return state / 4294967296;
  };
  let counter = 0;
  const ids = [];
  return {
    random,
    nowMs: () => 1000,
    makeId: () => {
      const id = `item-${++counter}`;
      ids.push(id);
      return id;
    },
    ids,
  };
}

function snap(name) {
  return { id: `track-${name}`, path: `/m/${name}.mp3`, title: name, artist: "A" };
}

function queueWith(names, env) {
  const e = env ?? makeEnv();
  let state = createQueueState();
  state = enqueue(state, names.map(snap), "library", e);
  return { state, env: e };
}

test("enqueue appends items and mirrors order when shuffle is off", () => {
  const { state } = queueWith(["a", "b", "c"]);
  assert.equal(state.items.length, 3);
  assert.deepEqual([...state.order], ["item-1", "item-2", "item-3"]);
  assert.equal(state.cursor, -1);
});

test("duplicate trackId is allowed: two items, two identities", () => {
  const env = makeEnv();
  let state = enqueue(createQueueState(), [snap("a")], "library", env);
  state = enqueue(state, [snap("a")], "add-to-queue", env);
  assert.equal(state.items.length, 2);
  assert.notEqual(state.items[0].itemId, state.items[1].itemId);
  assert.equal(state.items[0].trackId, state.items[1].trackId);
});

test("enqueueNext inserts right after current in both modes", () => {
  const env = makeEnv();
  let state = enqueue(createQueueState(), [snap("a"), snap("b"), snap("c")], "library", env);
  state = selectCurrent(state, "item-1");
  state = recordSuccessfulStart(state, "item-1");
  state = enqueueNext(state, snap("x"), env);
  assert.equal(state.items.length, 4);
  assert.deepEqual([...state.order], ["item-1", "item-4", "item-2", "item-3"]);
  // up next starts with the play-next item
  assert.equal(getUpNext(state)[0].track.title, "x");
});

test("remove keeps the current element and fixes cursor", () => {
  const { state: raw } = queueWith(["a", "b", "c"]);
  const env = makeEnv();
  let state = selectCurrent(raw, "item-2");
  state = recordSuccessfulStart(state, "item-2");
  const removed = removeItem(state, "item-1");
  assert.equal(removed.state.items.length, 2);
  // current still current, cursor adjusted to the same element
  assert.equal(getCurrentItem(removed.state)?.track.title, "b");
  // removing the current element is refused
  const blocked = removeItem(removed.state, "item-2");
  assert.equal(blocked.state, removed.state);
  assert.deepEqual(blocked.action, { type: "none" });
});

test("clearQueue keeps the current element only and resets history", () => {
  const env = makeEnv();
  let state = enqueue(createQueueState(), [snap("a"), snap("b"), snap("c")], "library", env);
  state = selectCurrent(state, "item-2");
  state = recordSuccessfulStart(state, "item-2");
  const cleared = clearQueue(state);
  assert.equal(cleared.items.length, 1);
  assert.equal(cleared.items[0].itemId, "item-2");
  assert.equal(cleared.history.length, 0);
  assert.equal(getCurrentItem(cleared)?.track.title, "b");
});

test("moveItem reorders playback order and stays consistent when shuffle is off", () => {
  const { state: raw } = queueWith(["a", "b", "c", "d"]);
  const moved = moveItem(raw, "item-3", -1); // c before b
  assert.deepEqual([...moved.order], ["item-1", "item-3", "item-2", "item-4"]);
  assert.deepEqual(moved.items.map((i) => i.itemId), moved.order);
  // cannot move across the current element boundary
  const withCurrent = selectCurrent(moved, "item-3");
  const blocked = moveItem(withCurrent, "item-3", 1);
  assert.equal(blocked.order, withCurrent.order);
});

test("decideNext manual: advances, and stops after last with repeat off", () => {
  const env = makeEnv();
  let state = enqueue(createQueueState(), [snap("a"), snap("b")], "library", env);
  state = selectCurrent(state, "item-1");
  const second = decideNext(state, "manual", env);
  assert.deepEqual(second.action, { type: "play", itemId: "item-2" });
  const afterLast = decideNext(second.state, "manual", env);
  assert.deepEqual(afterLast.action, { type: "stop" });
});

test("decideNext eos with repeat all wraps to the first element", () => {
  const env = makeEnv();
  let state = enqueue(createQueueState(), [snap("a"), snap("b")], "library", env);
  state = selectCurrent(state, "item-2");
  state = setRepeat(state, "all");
  const wrapped = decideNext(state, "eos", env);
  assert.deepEqual(wrapped.action, { type: "play", itemId: "item-1" });
  assert.equal(wrapped.state.cursor, 0);
});

test("decideNext eos with repeat one replays the current element", () => {
  const env = makeEnv();
  let state = enqueue(createQueueState(), [snap("a")], "library", env);
  state = selectCurrent(state, "item-1");
  state = setRepeat(state, "one");
  const decision = decideNext(state, "eos", env);
  assert.deepEqual(decision.action, { type: "play", itemId: "item-1" });
  assert.equal(decision.state.cursor, 0);
});

test("manual Next with repeat one still moves forward", () => {
  const env = makeEnv();
  let state = enqueue(createQueueState(), [snap("a"), snap("b")], "library", env);
  state = selectCurrent(state, "item-1");
  state = setRepeat(state, "one");
  const decision = decideNext(state, "manual", env);
  assert.deepEqual(decision.action, { type: "play", itemId: "item-2" });
});

test("previous above 3s restarts, below returns through history", () => {
  const env = makeEnv();
  let state = enqueue(createQueueState(), [snap("a"), snap("b")], "library", env);
  state = selectCurrent(state, "item-1");
  state = recordSuccessfulStart(state, "item-1");
  const second = decideNext(state, "manual", env);
  const started = recordSuccessfulStart(second.state, "item-2");
  // > 3s → restart current
  const restart = decidePrevious(started, 5000);
  assert.deepEqual(restart.action, { type: "restart" });
  // < 3s → back to the actually played element
  const back = decidePrevious(started, 1000);
  assert.deepEqual(back.action, { type: "play", itemId: "item-1" });
  assert.equal(back.state.cursor, 0);
  assert.equal(PREVIOUS_RESTART_THRESHOLD_MS, 3000);
});

test("history never records failed attempts; recordSuccessfulStart dedupes", () => {
  const env = makeEnv();
  let state = enqueue(createQueueState(), [snap("a")], "library", env);
  state = recordSuccessfulStart(state, "item-1");
  state = recordSuccessfulStart(state, "item-1");
  assert.equal(state.history.length, 1);
});

test("previous skips dangling history entries of removed elements", () => {
  const env = makeEnv();
  let state = enqueue(createQueueState(), [snap("a"), snap("b"), snap("c")], "library", env);
  state = selectCurrent(state, "item-1");
  state = recordSuccessfulStart(state, "item-1");
  state = recordSuccessfulStart(decideNext(state, "manual", env).state, "item-2");
  state = recordSuccessfulStart(decideNext(state, "manual", env).state, "item-3");
  // remove item-2 (not current)
  state = removeItem(state, "item-2").state;
  const back = decidePrevious(state, 0);
  assert.deepEqual(back.action, { type: "play", itemId: "item-1" });
});

test("toggleShuffle: current first, permutation is a bijection, off restores order", () => {
  const env = makeEnv();
  let state = enqueue(createQueueState(), [snap("a"), snap("b"), snap("c"), snap("d")], "library", env);
  state = selectCurrent(state, "item-2");
  const shuffled = toggleShuffle(state, env);
  assert.equal(shuffled.shuffle, true);
  assert.equal(shuffled.order[0], "item-2");
  assert.equal(shuffled.order.length, 4);
  assert.equal(new Set(shuffled.order).size, 4);
  for (const id of ["item-1", "item-3", "item-4"]) {
    assert.ok(shuffled.order.includes(id));
  }
  const restored = toggleShuffle(shuffled, env);
  assert.equal(restored.shuffle, false);
  assert.deepEqual([...restored.order], ["item-1", "item-2", "item-3", "item-4"]);
  assert.equal(restored.cursor, restored.order.indexOf("item-2"));
});

test("repeat all + shuffle: new cycle permutates again and keeps every element", () => {
  const env = makeEnv();
  let state = enqueue(createQueueState(), [snap("a"), snap("b"), snap("c")], "library", env);
  state = selectCurrent(state, "item-1");
  state = toggleShuffle(state, env);
  state = setRepeat(state, "all");
  // walk to the end of the order
  const total = state.order.length;
  let last = state;
  for (let i = 0; i < total - 1; i++) {
    last = decideNext(last, "eos", env).state;
  }
  const wrap = decideNext(last, "eos", env);
  assert.equal(wrap.action.type, "play");
  assert.equal(wrap.state.order.length, 3);
  assert.equal(new Set(wrap.state.order).size, 3);
  assert.equal(wrap.state.cursor, 0);
});

test("empty queue: next stops, previous does nothing harmful", () => {
  const state = createQueueState();
  assert.deepEqual(decideNext(state, "eos").action, { type: "stop" });
  assert.deepEqual(decidePrevious(state, 0).action, { type: "none" });
});

test("single element queue with repeat off: eos stops; manual next stops", () => {
  const { state: raw } = queueWith(["a"]);
  const state = selectCurrent(raw, "item-1");
  assert.deepEqual(decideNext(state, "eos").action, { type: "stop" });
  assert.deepEqual(decideNext(state, "manual").action, { type: "stop" });
});

test("skip plan is bounded and never includes the current element", () => {
  const env = makeEnv();
  let state = enqueue(createQueueState(), Array.from({ length: 60 }, (_, i) => snap(`s${i}`)), "library", env);
  state = selectCurrent(state, "item-1");
  const plan = skipPlan(state);
  assert.equal(plan.length, MAX_CONSECUTIVE_SKIPS);
  assert.ok(!plan.includes("item-1"));
});

test("shuffle with later enqueue: appended items join the tail of the order", () => {
  const env = makeEnv();
  let state = enqueue(createQueueState(), [snap("a"), snap("b")], "library", env);
  state = selectCurrent(state, "item-1");
  state = toggleShuffle(state, env);
  state = enqueue(state, [snap("z")], "add-to-queue", env);
  assert.equal(state.items.length, 3);
  assert.equal(state.order.length, 3);
  assert.equal(state.order[state.order.length - 1], "item-3");
  assert.equal(new Set(state.order).size, 3);
});

test("all operations are pure: source state unchanged", () => {
  const env = makeEnv();
  const original = enqueue(createQueueState(), [snap("a"), snap("b")], "library", env);
  const frozen = JSON.parse(JSON.stringify(original));
  decideNext(selectCurrent(original, "item-1"), "manual", env);
  toggleShuffle(original, env);
  removeItem(original, "item-2");
  clearQueue(original);
  enqueueNext(original, snap("z"), env);
  assert.deepEqual(JSON.parse(JSON.stringify(original)), frozen);
});

test("cycleRepeat walks off -> all -> one -> off", () => {
  let state = createQueueState();
  assert.equal(state.repeat, "off");
  state = cycleRepeat(state);
  assert.equal(state.repeat, "all");
  state = cycleRepeat(state);
  assert.equal(state.repeat, "one");
  state = cycleRepeat(state);
  assert.equal(state.repeat, "off");
});

test("history distinguishes duplicate track occurrences (itemIds, not trackIds)", () => {
  const env = makeEnv();
  let state = enqueue(createQueueState(), [snap("a"), snap("a")], "library", env);
  state = selectCurrent(state, "item-1");
  state = recordSuccessfulStart(state, "item-1");
  state = recordSuccessfulStart(decideNext(state, "manual", env).state, "item-2");
  assert.deepEqual([...state.history], ["item-2", "item-1"]);
  const back = decidePrevious(state, 0);
  assert.deepEqual(back.action, { type: "play", itemId: "item-1" }); // exact occurrence
});

test("long queue (5000) reducer operations stay fast", () => {
  const env = makeEnv();
  const tracks = Array.from({ length: 5000 }, (_, i) => snap(`t${i}`));
  const started = performance.now();
  let state = enqueue(createQueueState(), tracks, "library", env);
  state = selectCurrent(state, state.order[0]);
  state = toggleShuffle(state, env);
  state = decideNext(state, "eos", env).state;
  state = enqueueNext(state, snap("last"), env);
  state = removeItem(state, state.items[100].itemId).state;
  const elapsed = performance.now() - started;
  assert.equal(state.items.length, 5000); // 5000 + play-next - 1 removed
  assert.ok(elapsed < 500, `reducer chain took ${elapsed.toFixed(1)}ms`);
});

test("previous walks back through history without cycling (P2.6 bug)", () => {
  const env = makeEnv();
  let state = enqueue(createQueueState(), [snap("a"), snap("b"), snap("c")], "library", env);
  state = selectCurrent(state, "item-1");
  state = recordSuccessfulStart(state, "item-1");
  state = recordSuccessfulStart(decideNext(state, "manual", env).state, "item-2");
  state = recordSuccessfulStart(decideNext(state, "manual", env).state, "item-3");
  // history: [c, b, a]
  const back1 = decidePrevious(state, 0);
  assert.deepEqual(back1.action, { type: "play", itemId: "item-2" });
  // the just-returned element must NOT stay on top of the history
  assert.deepEqual([...back1.state.history], ["item-1"]);
  const back2 = decidePrevious(recordSuccessfulStart(back1.state, "item-2"), 0);
  assert.deepEqual(back2.action, { type: "play", itemId: "item-1" });
  const back3 = decidePrevious(recordSuccessfulStart(back2.state, "item-1"), 0);
  // exhausted history -> restart current, no a/b ping-pong
  assert.deepEqual(back3.action, { type: "restart" });
});
