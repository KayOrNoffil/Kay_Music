// Batch 2 — Queue State Machine regression tests.
// Models real async load attempts: each load() call returns a deferred outcome;
// statuses carry the Rust loadId + trackPath from Batch 1.

import assert from "node:assert/strict";
import { test } from "node:test";
import { createQueueController } from "../../src/player/queue-controller.ts";
import { createQueueState, enqueue, retireItem, selectCurrent } from "../../src/player/queue.ts";

function snap(name) {
  return { id: `track-${name}`, path: `/m/${name}.mp3`, title: name, artist: "A" };
}

function makeEnv(seed = 42) {
  let state = seed;
  let c = 0;
  return {
    random: () => {
      state = (state * 1664525 + 1013904223) % 4294967296;
      return state / 4294967296;
    },
    nowMs: () => 1000,
    makeId: () => `item-${++c}`,
  };
}

function makeHarness() {
  const loads = [];
  const notices = [];
  const restartCalls = [];
  const states = [];
  const controller = createQueueController({
    loadFile: (path) =>
      new Promise((resolve) => {
        loads.push({ path, resolve, loadId: null });
      }),
    restartCurrent: (path) => {
      restartCalls.push(path);
    },
    onStateChange: (state) => states.push(state),
    onNotice: (message) => notices.push(message),
    env: makeEnv(),
  });

  function lastLoad() {
    return loads[loads.length - 1];
  }
  function bind(load, loadId) {
    load.loadId = loadId;
    controller.bindPendingLoad(load.path, loadId);
  }
  function running(load, overrides = {}) {
    return {
      running: true,
      source: "LIVE",
      ended: false,
      playbackSequence: load.loadId,
      loadId: load.loadId,
      trackPath: load.path,
      positionMs: 0,
      durationMs: 180000,
      ...overrides,
    };
  }
  function errorStatus(load, error = "runtime failure", overrides = {}) {
    return {
      running: false,
      source: "LIVE",
      ended: false,
      playbackSequence: load.loadId,
      loadId: load.loadId,
      trackPath: load.path,
      error,
      ...overrides,
    };
  }
  function ended(load) {
    return {
      running: false,
      source: "LIVE",
      ended: true,
      playbackSequence: load.loadId,
      loadId: load.loadId,
      trackPath: load.path,
      positionMs: 180000,
      durationMs: 180000,
    };
  }
  function confirm(load, loadId) {
    if (load.loadId === null) {
      bind(load, loadId);
    }
    controller.handlePlaybackStatus(running(load));
  }
  function failByOutcome(load, loadId, error = "load failed") {
    if (load.loadId === null) {
      bind(load, loadId);
    }
    load.resolve({ ok: false, path: load.path, loadId: load.loadId, error });
  }
  function okOutcome(load, loadId) {
    if (load.loadId === null) {
      bind(load, loadId);
    }
    load.resolve({ ok: true, path: load.path, loadId: load.loadId });
  }
  return {
    controller,
    loads,
    notices,
    restartCalls,
    states,
    lastLoad,
    bind,
    running,
    errorStatus,
    ended,
    confirm,
    failByOutcome,
    okOutcome,
  };
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

test("1. pending B is confirmed only by matching loadId + trackPath + LIVE", () => {
  const h = makeHarness();
  h.controller.playAll([snap("a"), snap("b")]);
  const loadA = h.loads[0];
  h.confirm(loadA, 1);
  h.controller.next();
  const loadB = h.loads[1];
  h.bind(loadB, 2);

  // Wrong loadId, wrong path, and DEMO source are all rejected.
  h.controller.handlePlaybackStatus(h.running({ ...loadB, loadId: 1 }));
  h.controller.handlePlaybackStatus(h.running({ ...loadB, path: "/m/a.mp3" }));
  h.controller.handlePlaybackStatus({ ...h.running(loadB), source: "DEMO" });
  assert.equal(h.controller.getState().history[0], "item-1");
  assert.equal(h.controller.getState().currentItemId, "item-2");

  h.controller.handlePlaybackStatus(h.running(loadB));
  assert.equal(h.controller.getState().history[0], "item-2");
  assert.equal(h.controller.getState().currentItemId, "item-2");
});

test("2. old status A cannot confirm B", () => {
  const h = makeHarness();
  h.controller.playAll([snap("a"), snap("b")]);
  const loadA = h.loads[0];
  h.bind(loadA, 1);
  h.controller.next(); // B pending replaces A
  const loadB = h.loads[1];
  h.bind(loadB, 2);
  // Late A running status (same path A, old id) is ignored.
  h.controller.handlePlaybackStatus(h.running({ ...loadA, loadId: 1, path: "/m/a.mp3" }));
  assert.equal(h.controller.getState().currentItemId, "item-2");
  assert.equal(h.controller.getState().history.length, 0);
  h.controller.handlePlaybackStatus(h.running(loadB));
  assert.equal(h.controller.getState().history[0], "item-2");
});

test("3. reloading the same path gets a new loadId and old status is rejected", () => {
  const h = makeHarness();
  h.controller.playAll([snap("a")]);
  const first = h.loads[0];
  h.confirm(first, 10);
  assert.equal(h.controller.getState().history[0], "item-1");

  h.controller.playItem("item-1"); // reload same path, new queue attempt
  const second = h.loads[1];
  h.bind(second, 11);
  // Old loadId 10 with same path must not confirm the reload.
  h.controller.handlePlaybackStatus(h.running({ ...second, loadId: 10 }));
  assert.equal(h.controller.getState().history.length, 1);
  h.controller.handlePlaybackStatus(h.running(second));
  assert.equal(h.controller.getState().history[0], "item-1");
});

test("4. failure A cannot delete or skip pending B", async () => {
  const h = makeHarness();
  h.controller.playAll([snap("a"), snap("b"), snap("c")]);
  const loadA = h.loads[0];
  h.controller.next(); // B pending, A outcome ignored later
  const loadB = h.loads[1];
  h.bind(loadB, 2);

  // Late loadFile outcome failure of A (token A) must not affect B.
  h.failByOutcome(loadA, 1);
  await tick();
  assert.equal(h.controller.getState().currentItemId, "item-2");
  assert.equal(h.controller.getState().items.some((i) => i.track.title === "a"), true);
  assert.equal(h.loads.length, 2);
  // Late status error from A also ignored.
  h.controller.handlePlaybackStatus(h.errorStatus({ ...loadA, loadId: 1 }));
  assert.equal(h.controller.getState().currentItemId, "item-2");
  assert.equal(h.loads.length, 2);
  h.confirm(loadB);
  assert.equal(h.controller.getState().history[0], "item-2");
});

test("5. failure B handles only B, removes it and advances to C", async () => {
  const h = makeHarness();
  h.controller.playAll([snap("a"), snap("b"), snap("c")]);
  const loadA = h.loads[0];
  h.confirm(loadA, 1);
  h.controller.next();
  const loadB = h.loads[1];
  h.bind(loadB, 2);
  h.controller.handlePlaybackStatus(h.errorStatus(loadB, "decode error"));
  await tick();
  const state = h.controller.getState();
  assert.equal(state.items.some((item) => item.track.title === "b"), false);
  assert.equal(state.order.includes("item-2"), false);
  assert.equal(state.history.includes("item-2"), false);
  // B failure advances to C by starting exactly one new load.
  assert.equal(h.loads.length, 3);
  assert.equal(h.lastLoad().path, "/m/c.mp3");
  assert.equal(state.currentItemId, "item-3");
  h.confirm(h.lastLoad(), 3);
  assert.equal(h.controller.getState().history[0], "item-3");
});

test("6. after a failure the queue is not stuck (next item starts)", async () => {
  const h = makeHarness();
  h.controller.playAll([snap("bad"), snap("good")]);
  const loadBad = h.loads[0];
  h.failByOutcome(loadBad, 1, "file not found");
  await tick();
  assert.equal(h.loads.length, 2);
  const loadGood = h.loads[1];
  assert.equal(loadGood.path, "/m/good.mp3");
  h.confirm(loadGood, 2);
  assert.equal(h.controller.getState().history[0], "item-2");
  assert.equal(h.controller.getState().items.length, 1);
  assert.equal(h.controller.getState().items[0].track.title, "good");
});

test("7. EOS A does not switch the queue after B starts", () => {
  const h = makeHarness();
  h.controller.playAll([snap("a"), snap("b"), snap("c")]);
  const loadA = h.loads[0];
  h.confirm(loadA, 1);
  h.controller.next(); // B pending
  const loadB = h.loads[1];
  h.bind(loadB, 2);
  h.controller.handlePlaybackStatus(h.ended(loadA));
  assert.equal(h.loads.length, 2);
  assert.equal(h.controller.getState().currentItemId, "item-2");
  h.confirm(loadB);
  h.controller.handlePlaybackStatus(h.ended(loadB));
  assert.equal(h.loads.length, 3);
  assert.equal(h.lastLoad().path, "/m/c.mp3");
});

test("8. duplicate EOS for one playback triggers exactly one transition", () => {
  const h = makeHarness();
  h.controller.playAll([snap("a"), snap("b"), snap("c")]);
  const loadA = h.loads[0];
  h.confirm(loadA, 1);
  const eos = h.ended(loadA);
  h.controller.handlePlaybackStatus(eos);
  h.controller.handlePlaybackStatus(eos);
  h.controller.handlePlaybackStatus(eos);
  assert.equal(h.loads.length, 2);
  assert.equal(h.lastLoad().path, "/m/b.mp3");
});

test("9. Repeat One replays the current item on EOS", () => {
  const h = makeHarness();
  h.controller.playAll([snap("a"), snap("b")]);
  const load1 = h.loads[0];
  h.confirm(load1, 1);
  h.controller.cycleRepeatMode();
  h.controller.cycleRepeatMode(); // one
  h.controller.handlePlaybackStatus(h.ended(load1));
  assert.equal(h.loads.length, 2);
  assert.equal(h.lastLoad().path, "/m/a.mp3");
  assert.equal(h.controller.getState().currentItemId, "item-1");
  const load2 = h.loads[1];
  h.confirm(load2, 2);
  h.controller.handlePlaybackStatus(h.ended(load2));
  assert.equal(h.loads.length, 3);
  assert.equal(h.lastLoad().path, "/m/a.mp3");
});

test("10. Repeat All wraps at the end of the queue", () => {
  const h = makeHarness();
  h.controller.playAll([snap("a"), snap("b")]);
  const loadA = h.loads[0];
  h.confirm(loadA, 1);
  h.controller.cycleRepeatMode(); // all
  h.controller.handlePlaybackStatus(h.ended(loadA));
  const loadB = h.loads[1];
  h.confirm(loadB, 2);
  h.controller.handlePlaybackStatus(h.ended(loadB));
  assert.equal(h.loads.length, 3);
  assert.equal(h.lastLoad().path, "/m/a.mp3");
  assert.equal(h.controller.getState().repeat, "all");
});

test("11. Repeat Off stops at the end without starting another load", () => {
  const h = makeHarness();
  h.controller.playAll([snap("a"), snap("b")]);
  const loadA = h.loads[0];
  h.confirm(loadA, 1);
  h.controller.next();
  const loadB = h.loads[1];
  h.confirm(loadB, 2);
  h.controller.handlePlaybackStatus(h.ended(loadB));
  assert.equal(h.loads.length, 2);
  assert.equal(h.controller.getState().repeat, "off");
  assert.equal(h.controller.getState().currentItemId, "item-2");
});

test("12. Shuffle survives Play All with a valid permutation and current first", () => {
  const h = makeHarness();
  h.controller.playAll([snap("a"), snap("b"), snap("c"), snap("d")]);
  h.controller.toggleShuffleMode();
  assert.equal(h.controller.getState().shuffle, true);
  h.controller.playAll([snap("x"), snap("y"), snap("z"), snap("w")]);
  const state = h.controller.getState();
  assert.equal(state.shuffle, true);
  assert.equal(state.repeat, "off");
  assert.equal(state.items.length, 4);
  assert.equal(state.order.length, 4);
  assert.equal(new Set(state.order).size, 4);
  assert.equal(state.order[0], state.currentItemId);
  assert.equal(h.controller.getModes().shuffle, true);
});

test("13. Repeat survives starting a playlist/list via playFromList", () => {
  const h = makeHarness();
  h.controller.applyRestoredModes({ shuffle: false, repeat: "all" });
  h.controller.playFromList([snap("a"), snap("b"), snap("c")], "track-b");
  assert.deepEqual(h.controller.getModes(), { shuffle: false, repeat: "all" });
  assert.equal(h.controller.getState().items[0].track.title, "b");
  assert.equal(h.controller.getState().repeat, "all");
  const loadB = h.loads[0];
  h.confirm(loadB, 1);
  h.controller.next();
  const loadC = h.loads[1];
  h.confirm(loadC, 2);
  h.controller.handlePlaybackStatus(h.ended(loadC));
  assert.equal(h.lastLoad().path, "/m/a.mp3"); // list rotated as [b, c, a]
  const loadA = h.loads[2];
  h.confirm(loadA, 3);
  h.controller.handlePlaybackStatus(h.ended(loadA));
  assert.equal(h.lastLoad().path, "/m/b.mp3"); // wraps with repeat all
});

test("14. runtime error of the active track triggers one controlled transition", async () => {
  const h = makeHarness();
  h.controller.playAll([snap("a"), snap("b"), snap("c")]);
  const loadA = h.loads[0];
  h.confirm(loadA, 1);
  assert.equal(h.controller.getState().history[0], "item-1");

  const err = h.errorStatus(loadA, "gstreamer bus error");
  h.controller.handlePlaybackStatus(err);
  h.controller.handlePlaybackStatus(err); // duplicate must be ignored
  await tick();
  const state = h.controller.getState();
  assert.equal(state.items.some((item) => item.track.title === "a"), false);
  assert.equal(state.history.includes("item-1"), false);
  assert.equal(h.loads.length, 2);
  assert.equal(h.lastLoad().path, "/m/b.mp3");
  h.confirm(h.lastLoad(), 2);
  assert.equal(h.controller.getState().history[0], "item-2");
});

test("15. runtime error of an old track is ignored after a new load starts", () => {
  const h = makeHarness();
  h.controller.playAll([snap("a"), snap("b")]);
  const loadA = h.loads[0];
  h.confirm(loadA, 1);
  h.controller.next();
  const loadB = h.loads[1];
  h.bind(loadB, 2);
  // Old A error while B pending: ignored, B stays pending.
  h.controller.handlePlaybackStatus(h.errorStatus(loadA, "old error"));
  assert.equal(h.controller.getState().currentItemId, "item-2");
  assert.equal(h.loads.length, 2);
  assert.equal(h.controller.getState().items.some((i) => i.track.title === "a"), true);
  h.confirm(loadB);
  // Old A error while B active: ignored too.
  h.controller.handlePlaybackStatus(h.errorStatus(loadA, "old error 2"));
  assert.equal(h.controller.getState().currentItemId, "item-2");
  assert.equal(h.controller.getState().history[0], "item-2");
  assert.equal(h.loads.length, 2);
});

test("16. Previous walks back through confirmed history without cycling", () => {
  const h = makeHarness();
  h.controller.playAll([snap("a"), snap("b"), snap("c")]);
  let id = 0;
  const confirmAndGet = () => {
    const load = h.lastLoad();
    h.confirm(load, ++id);
    return load;
  };
  confirmAndGet(); // a
  h.controller.next();
  confirmAndGet(); // b
  h.controller.next();
  confirmAndGet(); // c
  assert.deepEqual([...h.controller.getState().history], ["item-3", "item-2", "item-1"]);

  h.controller.previous(0); // back to b
  assert.equal(h.lastLoad().path, "/m/b.mp3");
  assert.equal(h.controller.getState().currentItemId, "item-2");
  assert.deepEqual([...h.controller.getState().history], ["item-1"]);
  confirmAndGet();
  assert.deepEqual([...h.controller.getState().history], ["item-2", "item-1"]);
  h.controller.previous(0); // back to a
  assert.equal(h.lastLoad().path, "/m/a.mp3");
  confirmAndGet();
  const before = h.loads.length;
  h.controller.previous(0); // exhausted history -> restart current (not ping-pong)
  assert.equal(h.loads.length, before);
  assert.deepEqual(h.restartCalls, ["/m/a.mp3"]);
});

test("17. deleting a failed current item removes it completely", async () => {
  const h = makeHarness();
  h.controller.playAll([snap("bad"), snap("c")]);
  const badLoad = h.loads[0];
  h.failByOutcome(badLoad, 1, "file not found");
  await tick();
  const state = h.controller.getState();
  assert.equal(state.items.some((item) => item.track.title === "bad"), false);
  assert.equal(state.order.includes("item-1"), false);
  assert.equal(state.history.includes("item-1"), false);
  assert.equal(state.currentItemId, "item-2");
  // Previous can never return to the failed item.
  h.controller.previous(5000);
  assert.equal(state.items[0].track.title, "c");
});

test("18. removing the current/next/ordinary items keeps playback order valid", () => {
  // Pure force-retire for the current item (used by failed-current recovery).
  const env = makeEnv();
  let state = enqueue(createQueueState(), [snap("a"), snap("b"), snap("c")], "library", env);
  state = selectCurrent(state, "item-2");
  state = { ...state, history: ["item-2", "item-1"] };
  const retired = retireItem(state, "item-2");
  assert.deepEqual(retired.items.map((i) => i.itemId), ["item-1", "item-3"]);
  assert.deepEqual([...retired.order], ["item-1", "item-3"]);
  assert.equal(retired.currentItemId, null);
  assert.deepEqual([...retired.history], ["item-1"]);

  // Controller user removal: next/ordinary elements can be removed, current
  // keeps playing and order remains consistent.
  const h = makeHarness();
  h.controller.playAll([snap("a"), snap("b"), snap("c")]);
  const loadA = h.loads[0];
  h.confirm(loadA, 1);
  h.controller.removeFromQueue("item-3"); // next/ordinary
  assert.deepEqual([...h.controller.getState().order], ["item-1", "item-2"]);
  assert.equal(h.controller.getState().currentItemId, "item-1");
  h.controller.removeFromQueue("item-1"); // current protected for plain user remove
  assert.equal(h.controller.getState().items.length, 2);
  h.controller.next();
  assert.equal(h.lastLoad().path, "/m/b.mp3");
});

test("19. duplicate trackIds stay independent queue items through failure", async () => {
  const h = makeHarness();
  h.controller.playAll([snap("a"), snap("a")]);
  const first = h.loads[0];
  h.failByOutcome(first, 1, "first copy failed");
  await tick();
  const state = h.controller.getState();
  assert.equal(state.items.length, 1);
  assert.equal(state.items[0].itemId, "item-2");
  assert.equal(state.items[0].trackId, "track-a");
  assert.equal(h.loads.length, 2);
  assert.equal(h.lastLoad().path, "/m/a.mp3");
  h.confirm(h.lastLoad(), 2);
  assert.deepEqual([...h.controller.getState().history], ["item-2"]);
  assert.equal(h.controller.getState().items[0].itemId, "item-2");
});

test("20. rapid Next/Previous during pending loads leaves one coherent pending item", () => {
  const h = makeHarness();
  h.controller.playAll([snap("a"), snap("b"), snap("c"), snap("d")]);
  // A pending, then rapid next/next/previous while loads are unresolved.
  h.controller.next(); // b pending
  h.controller.next(); // c pending
  h.controller.previous(0); // history empty -> restart current item c -> new c attempt
  const state = h.controller.getState();
  assert.equal(state.currentItemId, "item-3");
  const latest = h.lastLoad();
  assert.equal(latest.path, "/m/c.mp3");
  // Only the latest attempt can confirm; stale earlier attempts are ignored.
  h.bind(latest, 10);
  h.controller.handlePlaybackStatus(h.running({ ...latest, loadId: 8, path: "/m/c.mp3" }));
  h.controller.handlePlaybackStatus(h.running({ ...latest, loadId: 9, path: "/m/b.mp3" }));
  assert.equal(h.controller.getState().history.length, 0);
  h.controller.handlePlaybackStatus(h.running(latest));
  assert.deepEqual([...h.controller.getState().history], ["item-3"]);
  assert.equal(h.controller.getState().currentItemId, "item-3");
});

test("extra: manual Next during pending replaces the pending attempt cleanly", async () => {
  const h = makeHarness();
  h.controller.playAll([snap("a"), snap("b")]);
  const loadA = h.loads[0];
  h.bind(loadA, 1);
  h.controller.next(); // B pending
  const loadB = h.loads[1];
  h.bind(loadB, 2);
  // Late A success outcome must not confirm B or skip it.
  h.okOutcome(loadA, 1);
  await tick();
  assert.equal(h.controller.getState().currentItemId, "item-2");
  assert.equal(h.controller.getState().history.length, 0);
  h.confirm(loadB);
  assert.equal(h.controller.getState().history[0], "item-2");
});

test("extra: failure chain stays bounded with repeat all and never loops on same item", async () => {
  const h = makeHarness();
  h.controller.playAll([snap("bad1"), snap("bad2")]);
  h.controller.cycleRepeatMode(); // all
  const first = h.loads[0];
  h.failByOutcome(first, 1, "missing");
  await tick();
  assert.equal(h.loads.length, 2);
  const second = h.loads[1];
  h.failByOutcome(second, 2, "missing");
  await tick();
  assert.equal(h.loads.length, 2); // all items retired, no repeat of failed item
  assert.equal(h.controller.getState().items.length, 0);
  assert.ok(h.notices.some((m) => m.includes("нет доступных треков")));
});

test("extra: stale failure outcome for a reloaded same path cannot touch newer pending load", async () => {
  const h = makeHarness();
  h.controller.playAll([snap("a")]);
  const first = h.loads[0];
  h.confirm(first, 1);
  // Reload the same item/path: new queue attempt, new Rust loadId expected.
  h.controller.playItem("item-1");
  const second = h.loads[1];
  h.bind(second, 2);
  // Stale failure outcome of the first load (old token) must be ignored.
  h.failByOutcome(first, 1, "old attempt failed");
  await tick();
  assert.equal(h.loads.length, 2);
  assert.equal(h.controller.getState().currentItemId, "item-1");
  // Stale error status with old loadId for the same path is ignored too.
  h.controller.handlePlaybackStatus(h.errorStatus({ ...first, loadId: 1 }));
  assert.equal(h.controller.getState().items.length, 1);
  h.confirm(second);
  assert.deepEqual([...h.controller.getState().history], ["item-1"]);
});

test("extra: restored modes survive a simulated restart and Play All", () => {
  const first = makeHarness();
  first.controller.applyRestoredModes({ shuffle: true, repeat: "one" });
  first.controller.playAll([snap("a"), snap("b"), snap("c")]);
  assert.deepEqual(first.controller.getModes(), { shuffle: true, repeat: "one" });
  const persisted = JSON.stringify(first.controller.getModes());

  const restarted = makeHarness();
  restarted.controller.applyRestoredModes(JSON.parse(persisted));
  assert.deepEqual(restarted.controller.getModes(), { shuffle: true, repeat: "one" });
  restarted.controller.playAll([snap("x"), snap("y"), snap("z")]);
  assert.deepEqual(restarted.controller.getModes(), { shuffle: true, repeat: "one" });
  const state = restarted.controller.getState();
  assert.equal(state.shuffle, true);
  assert.equal(state.repeat, "one");
  assert.equal(state.order.length, 3);
  assert.equal(new Set(state.order).size, 3);
});
