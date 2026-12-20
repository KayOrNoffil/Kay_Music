// Batch 1 — playback load identity and out-of-order event regression tests.
// These tests exercise the correlation helpers used by App.tsx and model the
// consumers (progress, lyrics, error, queue, duration/library, visualizer)
// receiving statuses/frames in the wrong order.

import assert from "node:assert/strict";
import { test } from "node:test";

import {
  DEMO_ACTIVE_LOAD,
  acceptLoadResponse,
  durationOwnerForStatus,
  isDemoStatusForActiveLoad,
  isFrameForActiveLoad,
  isLiveStatusForActiveLoad,
  pendingLiveLoad,
  selectActiveTrackState,
} from "../../src/player/playback-identity.ts";
import { withTrackDuration } from "../../src/player/library.ts";
import { displayTrack } from "../../src/player/library.ts";
import { resolveTrackMetadata } from "../../src/lyrics/track-metadata.ts";
import { createQueueController } from "../../src/player/queue-controller.ts";
import { adaptLyricsForKinetic } from "../../src/kinetic/lyrics-adapter.ts";

function liveStatus(loadId, trackPath, overrides = {}) {
  return {
    running: true,
    source: "LIVE",
    targetFps: 30,
    emittedFrames: 12,
    error: null,
    positionMs: 1000,
    durationMs: 180000,
    volume: 1,
    ended: false,
    playbackSequence: loadId,
    loadId,
    trackPath,
    ...overrides,
  };
}

function liveFrame(loadId, trackPath, overrides = {}) {
  return {
    sequence: 1,
    timestampMs: 1000,
    rms: 0.2,
    peak: 0.3,
    low: 0.1,
    mid: 0.2,
    high: 0.1,
    source: "LIVE",
    loadId,
    trackPath,
    ...overrides,
  };
}

function demoFrame(overrides = {}) {
  return {
    sequence: 1,
    timestampMs: 1000,
    rms: 0.2,
    peak: 0.3,
    low: 0.1,
    mid: 0.2,
    high: 0.1,
    source: "DEMO",
    loadId: 0,
    trackPath: null,
    ...overrides,
  };
}

function activeFor(loadId, trackPath) {
  return { loadId, path: trackPath, source: "LIVE" };
}

function track(path, overrides = {}) {
  return {
    id: path,
    path,
    size_bytes: 100,
    extension: "flac",
    source_folder: "/music",
    added_at_ms: 1,
    duration_ms: null,
    title: null,
    artist: null,
    album: null,
    albumArtist: null,
    artworkKey: null,
    ...overrides,
  };
}

/** A tiny consumer model mirroring the state App.tsx updates from events. */
function createConsumer() {
  const state = {
    activeLoad: DEMO_ACTIVE_LOAD,
    phase: "idle",
    status: null,
    progressMs: 0,
    durationMs: 0,
    lyricIndex: -1,
    error: null,
    queueConfirmations: [],
    visualizerFrames: [],
    kineticUpdates: [],
    library: {
      schema_version: 1,
      folders: [],
      tracks: [
        track("/music/a.flac", { duration_ms: null }),
        track("/music/b.flac", { duration_ms: null }),
      ],
    },
  };

  return {
    state,
    async load(trackPath, loadStatus) {
      state.activeLoad = pendingLiveLoad(trackPath);
      const next = acceptLoadResponse(state.activeLoad, loadStatus, trackPath);
      assert.ok(next, `response for ${trackPath} must be accepted`);
      state.activeLoad = next;
      if (isLiveStatusForActiveLoad(state.activeLoad, loadStatus)) {
        applyStatus(loadStatus);
      }
    },
    onLiveStatus(status) {
      if (!isLiveStatusForActiveLoad(state.activeLoad, status)) {
        return false;
      }
      applyStatus(status);
      return true;
    },
    onFrame(frame) {
      if (!isFrameForActiveLoad(state.activeLoad, frame)) {
        return false;
      }
      state.visualizerFrames.push(frame);
      state.kineticUpdates.push(frame);
      return true;
    },
  };

  function applyStatus(status) {
    state.status = status;
    state.progressMs = status.positionMs ?? state.progressMs;
    if (typeof status.durationMs === "number" && status.durationMs > 0) {
      state.durationMs = status.durationMs;
    }
    state.phase = status.error ? "error" : status.running ? "playing" : "ready";
    if (status.error) {
      state.error = status.error;
    }
    if (typeof status.positionMs === "number") {
      state.lyricIndex = Math.floor(status.positionMs / 1000);
    }
    state.queueConfirmations.push(status.loadId);
    const owner = durationOwnerForStatus(state.activeLoad, status);
    if (owner !== null && typeof status.durationMs === "number") {
      state.library = withTrackDuration(
        state.library,
        owner,
        Math.round(status.durationMs),
      );
    }
  }
}

test("1. A → B, then a late status A leaves every B consumer unchanged", async () => {
  const consumer = createConsumer();
  await consumer.load("/music/a.flac", liveStatus(1, "/music/a.flac"));
  assert.equal(consumer.state.progressMs, 1000);

  // Switch to B: pending state already rejects A before Rust replies.
  consumer.state.activeLoad = pendingLiveLoad("/music/b.flac");
  const lateA = liveStatus(1, "/music/a.flac", {
    positionMs: 99_000,
    durationMs: 999_999,
    error: "stale A error",
  });
  assert.equal(consumer.onLiveStatus(lateA), false);
  assert.equal(consumer.state.status.loadId, 1);
  assert.equal(consumer.state.progressMs, 1000);
  assert.equal(consumer.state.error, null);
  assert.equal(consumer.state.queueConfirmations.length, 1);

  consumer.state.activeLoad = acceptLoadResponse(
    consumer.state.activeLoad,
    liveStatus(2, "/music/b.flac", { running: true }),
    "/music/b.flac",
  );
  const before = JSON.stringify({
    status: consumer.state.status.loadId,
    progressMs: consumer.state.progressMs,
    durationMs: consumer.state.durationMs,
    lyricIndex: consumer.state.lyricIndex,
    error: consumer.state.error,
    queueConfirmations: consumer.state.queueConfirmations,
    library: consumer.state.library,
    visualizerFrames: consumer.state.visualizerFrames,
  });
  assert.equal(consumer.onLiveStatus(lateA), false);
  const after = JSON.stringify({
    status: consumer.state.status.loadId,
    progressMs: consumer.state.progressMs,
    durationMs: consumer.state.durationMs,
    lyricIndex: consumer.state.lyricIndex,
    error: consumer.state.error,
    queueConfirmations: consumer.state.queueConfirmations,
    library: consumer.state.library,
    visualizerFrames: consumer.state.visualizerFrames,
  });
  assert.equal(after, before);

  // The real B status still applies and moves B's own progress.
  assert.equal(
    consumer.onLiveStatus(liveStatus(2, "/music/b.flac", { positionMs: 4000 })),
    true,
  );
  assert.equal(consumer.state.progressMs, 4000);
  assert.equal(consumer.state.status.loadId, 2);
});

test("2. late AudioFrame A is dropped after switching to B", async () => {
  const consumer = createConsumer();
  await consumer.load("/music/a.flac", liveStatus(1, "/music/a.flac"));
  assert.equal(consumer.onFrame(liveFrame(1, "/music/a.flac")), true);
  const framesAfterA = consumer.state.visualizerFrames.length;
  const kineticAfterA = consumer.state.kineticUpdates.length;

  consumer.state.activeLoad = pendingLiveLoad("/music/b.flac");
  assert.equal(
    consumer.onFrame(liveFrame(1, "/music/a.flac", { timestampMs: 55_000 })),
    false,
  );
  consumer.state.activeLoad = activeFor(2, "/music/b.flac");
  assert.equal(
    consumer.onFrame(liveFrame(1, "/music/a.flac", { timestampMs: 56_000 })),
    false,
  );
  assert.equal(consumer.onFrame(liveFrame(2, "/music/b.flac")), true);
  assert.equal(consumer.state.visualizerFrames.length, framesAfterA + 1);
  assert.equal(consumer.state.kineticUpdates.length, kineticAfterA + 1);
  assert.equal(consumer.state.visualizerFrames.at(-1).loadId, 2);
  assert.equal(consumer.state.visualizerFrames.at(-1).trackPath, "/music/b.flac");
});

test("3. late error A is not shown for B; active error B is shown", async () => {
  const consumer = createConsumer();
  await consumer.load("/music/a.flac", liveStatus(1, "/music/a.flac"));
  await consumer.load("/music/b.flac", liveStatus(2, "/music/b.flac"));

  const staleError = liveStatus(1, "/music/a.flac", {
    running: false,
    error: "old pipeline exploded",
  });
  assert.equal(consumer.onLiveStatus(staleError), false);
  assert.equal(consumer.state.error, null);
  assert.equal(consumer.state.phase, "playing");

  const currentError = liveStatus(2, "/music/b.flac", {
    running: false,
    error: "current pipeline exploded",
  });
  assert.equal(consumer.onLiveStatus(currentError), true);
  assert.equal(consumer.state.error, "current pipeline exploded");
  assert.equal(consumer.state.phase, "error");
});

test("4. duration A can never be written into B", async () => {
  const consumer = createConsumer();
  await consumer.load("/music/a.flac", liveStatus(1, "/music/a.flac"));
  await consumer.load("/music/b.flac", liveStatus(2, "/music/b.flac"));

  const beforeB = consumer.state.library.tracks.find((t) => t.path === "/music/b.flac");
  assert.equal(beforeB.duration_ms, 180000);

  const staleA = liveStatus(1, "/music/a.flac", { durationMs: 111_111 });
  assert.equal(durationOwnerForStatus(consumer.state.activeLoad, staleA), null);
  assert.equal(consumer.onLiveStatus(staleA), false);
  assert.equal(
    consumer.state.library.tracks.find((t) => t.path === "/music/b.flac").duration_ms,
    180000,
  );
  assert.equal(
    consumer.state.library.tracks.find((t) => t.path === "/music/a.flac").duration_ms,
    180000,
  );

  const currentB = liveStatus(2, "/music/b.flac", { durationMs: 222_222 });
  assert.equal(
    durationOwnerForStatus(consumer.state.activeLoad, currentB),
    "/music/b.flac",
  );
  assert.equal(consumer.onLiveStatus(currentB), true);
  assert.equal(
    consumer.state.library.tracks.find((t) => t.path === "/music/b.flac").duration_ms,
    222_222,
  );
  assert.equal(
    consumer.state.library.tracks.find((t) => t.path === "/music/a.flac").duration_ms,
    180000,
  );
});

test("5. two rapid load requests do not mix their load ids", () => {
  // Request A starts, then request B starts before A resolves.
  let active = pendingLiveLoad("/music/a.flac");
  active = pendingLiveLoad("/music/b.flac");

  // A's late response (even with a different load id) cannot attach to B.
  assert.equal(
    acceptLoadResponse(active, liveStatus(1, "/music/a.flac"), "/music/b.flac"),
    null,
  );
  assert.equal(
    acceptLoadResponse(active, liveStatus(99, "/music/a.flac"), "/music/b.flac"),
    null,
  );

  const acceptedB = acceptLoadResponse(
    active,
    liveStatus(2, "/music/b.flac"),
    "/music/b.flac",
  );
  assert.deepEqual(acceptedB, {
    loadId: 2,
    path: "/music/b.flac",
    source: "LIVE",
  });
  // A stale status after B is active is rejected and B remains the identity.
  assert.equal(isLiveStatusForActiveLoad(acceptedB, liveStatus(1, "/music/a.flac")), false);
  assert.equal(isLiveStatusForActiveLoad(acceptedB, liveStatus(2, "/music/b.flac")), true);
});

test("6. reloading the same file gets a new identity and rejects the old one", () => {
  let active = pendingLiveLoad("/music/a.flac");
  active = acceptLoadResponse(active, liveStatus(1, "/music/a.flac"), "/music/a.flac");
  assert.equal(active.loadId, 1);

  // Reload the same path: pending state has loadId null.
  const pending = pendingLiveLoad("/music/a.flac");
  assert.equal(isLiveStatusForActiveLoad(pending, liveStatus(1, "/music/a.flac")), false);
  const reloaded = acceptLoadResponse(pending, liveStatus(2, "/music/a.flac"), "/music/a.flac");
  assert.equal(reloaded.loadId, 2);
  assert.equal(isLiveStatusForActiveLoad(reloaded, liveStatus(1, "/music/a.flac")), false);
  assert.equal(isLiveStatusForActiveLoad(reloaded, liveStatus(2, "/music/a.flac")), true);
  assert.equal(
    isFrameForActiveLoad(reloaded, liveFrame(1, "/music/a.flac")),
    false,
  );
  assert.equal(
    isFrameForActiveLoad(reloaded, liveFrame(2, "/music/a.flac")),
    true,
  );
});

test("7. currentLibraryTrack switches immediately A → B when both have duration", () => {
  const tracks = [
    track("/music/a.flac", {
      duration_ms: 120_000,
      title: "Track A",
      artist: "Artist A",
      album: "Album A",
      artworkKey: "art-a",
    }),
    track("/music/b.flac", {
      duration_ms: 240_000,
      title: "Track B",
      artist: "Artist B",
      album: "Album B",
      artworkKey: "art-b",
    }),
  ];
  const fromA = selectActiveTrackState(tracks, "/music/a.flac");
  assert.equal(fromA.track.title, "Track A");
  assert.equal(fromA.albumKey, "Artist A||Album A");

  // Same tracks array reference: only the active path state changes.
  const fromB = selectActiveTrackState(tracks, "/music/b.flac");
  assert.equal(fromB.track.title, "Track B");
  assert.equal(fromB.track.artist, "Artist B");
  assert.equal(fromB.track.artworkKey, "art-b");
  assert.equal(fromB.albumKey, "Artist B||Album B");
  assert.equal(fromB.albumKey === fromA.albumKey, false);
});

test("8. dock, Player and lyrics metadata all correspond to B after switch", () => {
  const tracks = [
    track("/music/a.flac", {
      duration_ms: 120_000,
      title: "Track A",
      artist: "Artist A",
      album: "Album A",
      artworkKey: "art-a",
    }),
    track("/music/b.flac", {
      duration_ms: 240_000,
      title: "Track B",
      artist: "Artist B",
      album: "Album B",
      artworkKey: "art-b",
    }),
  ];
  const selected = selectActiveTrackState(tracks, "/music/b.flac");
  const display = displayTrack(selected.track);
  const lyricsMetadata = resolveTrackMetadata({
    filename: "b - Something.flac",
    id3Artist: selected.track.artist,
    id3Title: selected.track.title,
  });

  // Dock: title/artist/artwork + album fallback key.
  assert.equal(display.title, "Track B");
  assert.equal(display.artist, "Artist B");
  assert.equal(selected.track.artworkKey, "art-b");
  assert.equal(selected.albumKey, "Artist B||Album B");
  // Player title uses the same selected track metadata.
  assert.equal(selected.track.title, "Track B");
  // Lyrics lookup inputs come from B's tags, not A's.
  assert.equal(lyricsMetadata.title, "Track B");
  assert.equal(lyricsMetadata.artist, "Artist B");
});

test("9. DEMO source never receives LIVE events and LIVE never receives DEMO", () => {
  assert.equal(
    isLiveStatusForActiveLoad(DEMO_ACTIVE_LOAD, liveStatus(1, "/music/a.flac")),
    false,
  );
  assert.equal(
    isFrameForActiveLoad(DEMO_ACTIVE_LOAD, liveFrame(1, "/music/a.flac")),
    false,
  );
  assert.equal(
    isDemoStatusForActiveLoad(DEMO_ACTIVE_LOAD, liveStatus(1, "/music/a.flac")),
    false,
  );
  assert.equal(
    isDemoStatusForActiveLoad(DEMO_ACTIVE_LOAD, {
      running: true,
      source: "DEMO",
      targetFps: 30,
      emittedFrames: 1,
      error: null,
    }),
    true,
  );
  assert.equal(isFrameForActiveLoad(DEMO_ACTIVE_LOAD, demoFrame()), true);

  const live = activeFor(5, "/music/a.flac");
  assert.equal(isFrameForActiveLoad(live, demoFrame()), false);
  assert.equal(
    isDemoStatusForActiveLoad(live, {
      running: true,
      source: "DEMO",
      targetFps: 30,
      emittedFrames: 1,
      error: null,
    }),
    false,
  );
  assert.equal(isLiveStatusForActiveLoad(live, liveStatus(5, "/music/a.flac")), true);
});

test("10. stale status/frame cannot confirm or advance the queue", () => {
  const loaded = [];
  let idCounter = 0;
  const controller = createQueueController({
    loadFile: (path) => {
      loaded.push(path);
    },
    restartCurrent: () => {},
    env: {
      random: () => 0.5,
      nowMs: () => 100,
      makeId: () => `item-${++idCounter}`,
    },
  });
  const snapA = { id: "a", path: "/music/a.flac", title: "A", artist: "Artist" };
  const snapB = { id: "b", path: "/music/b.flac", title: "B", artist: "Artist" };
  const snapC = { id: "c", path: "/music/c.flac", title: "C", artist: "Artist" };

  controller.playFromList([snapA, snapB, snapC], "a");
  const itemA = controller.getState().currentItemId;
  controller.next(); // manual switch to B before A confirms running
  const itemB = controller.getState().currentItemId;
  assert.notEqual(itemA, itemB);

  let active = pendingLiveLoad("/music/b.flac");
  const deliver = (status) => {
    if (!isLiveStatusForActiveLoad(active, status)) {
      return false;
    }
    controller.handlePlaybackStatus(status);
    return true;
  };

  // Late A running status: rejected by the gate, must not record history.
  assert.equal(deliver(liveStatus(1, "/music/a.flac", { playbackSequence: 1 })), false);
  assert.equal(controller.getState().history.includes(itemA), false);
  assert.equal(controller.getState().currentItemId, itemB);

  active = acceptLoadResponse(active, liveStatus(2, "/music/b.flac"), "/music/b.flac");
  controller.bindPendingLoad("/music/b.flac", 2);
  assert.equal(deliver(liveStatus(2, "/music/b.flac", { playbackSequence: 2 })), true);
  assert.equal(controller.getState().history[0], itemB);

  // Late A EOS after B started must not advance to C.
  const loadsBefore = loaded.length;
  assert.equal(
    deliver(liveStatus(1, "/music/a.flac", {
      running: false,
      ended: true,
      playbackSequence: 1,
    })),
    false,
  );
  assert.equal(loaded.length, loadsBefore);
  assert.equal(controller.getState().currentItemId, itemB);
});

test("11. KINETIC identity distinguishes same-length Cyrillic paths and load ids", () => {
  const baseInput = {
    source: "LIVE",
    timeline: { kind: "empty", lines: [], plain: "", hasWordSync: false },
    activeIndex: -1,
    plainText: "",
    state: "IDLE",
    trackName: "песня",
    artistName: "",
    albumName: "",
  };
  const first = adaptLyricsForKinetic({
    ...baseInput,
    trackPath: "/музыка/песня1.flac",
    loadId: 1,
  });
  const second = adaptLyricsForKinetic({
    ...baseInput,
    trackPath: "/музыка/песня2.flac",
    loadId: 1,
  });
  const reloaded = adaptLyricsForKinetic({
    ...baseInput,
    trackPath: "/музыка/песня1.flac",
    loadId: 2,
  });
  assert.notEqual(first.trackId, second.trackId);
  assert.notEqual(first.trackId, first.trackId.replace(/[^a-z0-9|]/g, "-"));
  assert.equal(first.loadId, 1);
  assert.equal(reloaded.loadId, 2);
  assert.equal(reloaded.trackId, first.trackId);
});
