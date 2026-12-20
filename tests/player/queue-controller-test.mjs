// Player Core P2.1/P2.2 — queue controller tests with mock side effects.
// Extended for Batch 2: pending loads carry the Rust loadId/trackPath identity.

import assert from "node:assert/strict";
import { test } from "node:test";
import { createQueueController } from "../../src/player/queue-controller.ts";

function snap(name) {
  return { id: `track-${name}`, path: `/m/${name}.mp3`, title: name, artist: "A" };
}

function makeHarness() {
  const loaded = []; // { path, loadId }
  const notices = [];
  const restartCalls = [];
  let fakeNow = 1000;
  const states = [];
  let nextLoadId = 0;
  const controller = createQueueController({
    loadFile: (path) => {
      nextLoadId += 1;
      const load = { path, loadId: nextLoadId };
      loaded.push(load);
      // Synchronous correlated outcome: binds pending.loadId immediately.
      return { ok: true, path, loadId: load.loadId };
    },
    restartCurrent: (path) => {
      restartCalls.push(path);
    },
    onStateChange: (state) => states.push(state),
    onNotice: (message) => notices.push(message),
    env: {
      random: () => 0.5,
      nowMs: () => (fakeNow += 1),
      makeId: (() => {
        let c = 0;
        return () => `item-${++c}`;
      })(),
    },
  });
  return { controller, loaded, notices, restartCalls, states };
}

/** A correlated running status for one specific load attempt. */
function startedStatus(load, sequence) {
  return {
    running: true,
    source: "LIVE",
    ended: false,
    playbackSequence: sequence ?? load.loadId,
    loadId: load.loadId,
    trackPath: load.path,
    positionMs: 0,
    durationMs: 180000,
  };
}

function endedStatus(load) {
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

test("playFromList builds a queue from the list and starts the chosen track", () => {
  const h = makeHarness();
  h.controller.playFromList([snap("a"), snap("b"), snap("c")], "track-b");
  const state = h.controller.getState();
  assert.equal(state.items.length, 3);
  assert.equal(state.items[0].track.title, "b");
  assert.equal(h.loaded.length, 1);
  assert.equal(h.loaded[0].path, "/m/b.mp3");
  h.controller.handlePlaybackStatus(startedStatus(h.loaded[0]));
  assert.equal(h.controller.getState().history[0], "item-1");
});

test("playAll starts with the first element", () => {
  const h = makeHarness();
  h.controller.playAll([snap("a"), snap("b")]);
  assert.equal(h.loaded[0].path, "/m/a.mp3");
});

test("next moves forward; stale load cannot confirm newest pending item", () => {
  const h = makeHarness();
  h.controller.playFromList([snap("a"), snap("b"), snap("c")], "track-a");
  h.controller.handlePlaybackStatus(startedStatus(h.loaded[0]));
  h.controller.next();
  h.controller.next();
  const paths = h.loaded.map((load) => load.path);
  assert.deepEqual(paths, ["/m/a.mp3", "/m/b.mp3", "/m/c.mp3"]);
  const loadB = h.loaded[1];
  const loadC = h.loaded[2];
  // Stale B running status must NOT confirm pending C.
  h.controller.handlePlaybackStatus(startedStatus(loadB));
  assert.equal(h.controller.getState().currentItemId, "item-3");
  assert.equal(h.controller.getState().history[0], "item-1");
  // Matching C running status confirms C and writes history.
  h.controller.handlePlaybackStatus(startedStatus(loadC));
  const current = h.controller.getState();
  assert.equal(current.currentItemId, "item-3");
  assert.equal(current.history[0], "item-3");
});

test("previous below 3s goes back; above 3s seeks to zero", () => {
  const h = makeHarness();
  h.controller.playFromList([snap("a"), snap("b")], "track-a");
  h.controller.handlePlaybackStatus(startedStatus(h.loaded[0]));
  h.controller.next();
  const loadB = h.loaded[1];
  h.controller.handlePlaybackStatus(startedStatus(loadB));
  h.controller.previous(5000);
  assert.deepEqual(h.restartCalls, ["/m/b.mp3"]);
  h.controller.previous(1000);
  assert.equal(h.loaded[h.loaded.length - 1].path, "/m/a.mp3");
});

test("add to queue and play next append correctly during playback", () => {
  const h = makeHarness();
  h.controller.playFromList([snap("a")], "track-a");
  h.controller.handlePlaybackStatus(startedStatus(h.loaded[0]));
  h.controller.enqueueTracks([snap("x")], "add-to-queue");
  h.controller.enqueueTrackNext(snap("y"));
  const order = h.controller.getState().order;
  assert.deepEqual([...order], ["item-1", "item-3", "item-2"]);
});

test("remove refuses the current element, removes others", () => {
  const h = makeHarness();
  h.controller.playFromList([snap("a"), snap("b")], "track-a");
  h.controller.handlePlaybackStatus(startedStatus(h.loaded[0]));
  h.controller.removeFromQueue("item-1"); // current — refused
  assert.equal(h.controller.getState().items.length, 2);
  h.controller.removeFromQueue("item-2");
  assert.equal(h.controller.getState().items.length, 1);
});

test("EOS auto-advance: exactly one advance per loadId", () => {
  const h = makeHarness();
  h.controller.playFromList([snap("a"), snap("b")], "track-a");
  const loadA = h.loaded[0];
  h.controller.handlePlaybackStatus(startedStatus(loadA));
  const eos = endedStatus(loadA);
  h.controller.handlePlaybackStatus(eos);
  assert.equal(h.loaded.length, 2); // advanced to b
  h.controller.handlePlaybackStatus(eos);
  assert.equal(h.loaded.length, 2);
});

test("seek to the end does NOT trigger auto-advance (no ended flag)", () => {
  const h = makeHarness();
  h.controller.playFromList([snap("a"), snap("b")], "track-a");
  const loadA = h.loaded[0];
  h.controller.handlePlaybackStatus(startedStatus(loadA));
  h.controller.handlePlaybackStatus({
    running: false,
    source: "LIVE",
    ended: false,
    playbackSequence: loadA.loadId,
    loadId: loadA.loadId,
    trackPath: loadA.path,
    positionMs: 180000,
    durationMs: 180000,
  });
  assert.equal(h.loaded.length, 1);
});

test("load failure skips to the next element, aggregates notices", async () => {
  const h = makeHarness();
  h.controller.playFromList([snap("a"), snap("bad"), snap("c")], "track-a");
  h.controller.handlePlaybackStatus(startedStatus(h.loaded[0]));
  h.controller.next(); // tries bad.mp3
  const badLoad = h.loaded[h.loaded.length - 1];
  assert.equal(badLoad.path, "/m/bad.mp3");
  h.controller.notifyLoadOutcome("/m/bad.mp3", false, badLoad.loadId);
  assert.equal(h.loaded[h.loaded.length - 1].path, "/m/c.mp3");
  await new Promise((resolve) => setTimeout(resolve, 1000));
  assert.ok(
    h.notices.some((message) => message.includes("Не удалось воспроизвести 1 трек")),
    `notices: ${JSON.stringify(h.notices)}`,
  );
});

test("repeat one on EOS replays the same path", () => {
  const h = makeHarness();
  h.controller.playFromList([snap("a"), snap("b")], "track-a");
  const loadA = h.loaded[0];
  h.controller.handlePlaybackStatus(startedStatus(loadA));
  h.controller.cycleRepeatMode(); // off -> all
  h.controller.cycleRepeatMode(); // all -> one
  assert.equal(h.controller.getModes().repeat, "one");
  h.controller.handlePlaybackStatus(endedStatus(loadA));
  assert.equal(h.loaded[h.loaded.length - 1].path, "/m/a.mp3");
});

test("repeat off at the end stops; repeat all wraps", () => {
  const h = makeHarness();
  h.controller.playFromList([snap("a"), snap("b")], "track-a");
  h.controller.handlePlaybackStatus(startedStatus(h.loaded[0]));
  h.controller.next();
  const loadB = h.loaded[1];
  h.controller.handlePlaybackStatus(startedStatus(loadB));
  h.controller.handlePlaybackStatus(endedStatus(loadB));
  assert.equal(h.loaded.length, 2); // stopped, no new load
  h.controller.cycleRepeatMode(); // off -> all
  // B has to emit a new EOS, but the same loadId is deduped; start it again
  // through a new load to get a fresh playback identity.
  h.controller.handlePlaybackStatus(endedStatus(loadB));
  assert.equal(h.loaded.length, 2);
  h.controller.playItem(h.controller.getState().items[1].itemId);
  const loadB2 = h.loaded[h.loaded.length - 1];
  h.controller.handlePlaybackStatus(startedStatus(loadB2));
  h.controller.handlePlaybackStatus(endedStatus(loadB2));
  assert.equal(h.loaded[h.loaded.length - 1].path, "/m/a.mp3");
});

test("queue of unavailable files stops after the bounded skip chain", async () => {
  const h = makeHarness();
  h.controller.playAll([snap("bad1"), snap("bad2")]);
  const first = h.loaded[0];
  h.controller.notifyLoadOutcome("/m/bad1.mp3", false, first.loadId);
  assert.equal(h.loaded.length, 2);
  const second = h.loaded[1];
  h.controller.notifyLoadOutcome("/m/bad2.mp3", false, second.loadId);
  await new Promise((resolve) => setTimeout(resolve, 1000));
  assert.ok(
    h.notices.some((message) => message.includes("нет доступных треков")),
    JSON.stringify(h.notices),
  );
  assert.equal(h.loaded.length, 2); // no runaway loop
});

test("clearQueue keeps playback state, panel state stays consistent", () => {
  const h = makeHarness();
  h.controller.playFromList([snap("a"), snap("b"), snap("c")], "track-a");
  h.controller.handlePlaybackStatus(startedStatus(h.loaded[0]));
  h.controller.clearQueueItems();
  const state = h.controller.getState();
  assert.equal(state.items.length, 1);
  assert.equal(state.items[0].track.title, "a");
  assert.ok(h.notices.includes("Очередь очищена"));
});

test("applyRestoredModes restores shuffle and repeat without starting playback", () => {
  const h = makeHarness();
  h.controller.applyRestoredModes({ shuffle: true, repeat: "all" });
  assert.deepEqual(h.controller.getModes(), { shuffle: true, repeat: "all" });
  assert.equal(h.loaded.length, 0);
});

test("EOS during a manual switch is suppressed by loadId (no double advance)", () => {
  const h = makeHarness();
  h.controller.playFromList([snap("a"), snap("b"), snap("c")], "track-a");
  const loadA = h.loaded[0];
  h.controller.handlePlaybackStatus(startedStatus(loadA));
  h.controller.next(); // manual switch to b
  const loadB = h.loaded[1];
  assert.equal(loadB.path, "/m/b.mp3");
  h.controller.handlePlaybackStatus(endedStatus(loadA));
  assert.equal(h.loaded.length, 2);
  assert.equal(h.controller.getState().currentItemId, "item-2");
  h.controller.handlePlaybackStatus(startedStatus(loadB));
  h.controller.handlePlaybackStatus(endedStatus(loadB));
  assert.equal(h.loaded[h.loaded.length - 1].path, "/m/c.mp3");
});

test("shuffle toggle via controller keeps the current element first", () => {
  const h = makeHarness();
  h.controller.playFromList([snap("a"), snap("b"), snap("c"), snap("d")], "track-a");
  h.controller.handlePlaybackStatus(startedStatus(h.loaded[0]));
  h.controller.toggleShuffleMode();
  const state = h.controller.getState();
  assert.equal(state.shuffle, true);
  assert.equal(state.order[0], "item-1");
  assert.equal(new Set(state.order).size, 4);
  h.controller.toggleShuffleMode();
  assert.deepEqual([...h.controller.getState().order], ["item-1", "item-2", "item-3", "item-4"]);
});
