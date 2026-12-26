// System Integration (MPRIS): frontend metadata/capability mapping tests.
import assert from "node:assert/strict";
import { test } from "node:test";

import {
  buildMprisUpdate,
  mprisLoopStatus,
  mprisQueueCapabilities,
} from "../../src/player/mpris-bridge.ts";
import { createQueueState, enqueue } from "../../src/player/queue.ts";

const localTrack = {
  id: "local:1",
  path: "/music/radioactive.flac",
  title: "Radioactive",
  artist: "Imagine Dragons",
  album: "Night Visions",
  durationMs: 188000,
  artworkKey: "cover.jpg",
};

const remoteTrack = {
  id: "vk:474499160:456632213",
  path: "vk:474499160:456632213",
  title: "Radioactive",
  artist: "Imagine Dragons",
  album: "Night Visions",
  durationMs: 188000,
  artworkUrl: "https://img.example/photo.jpg",
  providerId: "vk",
  providerTrackId: "474499160:456632213",
};

function queueWith(tracks, currentIndex = 0, repeat = "off", shuffle = false) {
  let state = createQueueState();
  state = enqueue(state, tracks, "library");
  const current = state.items[currentIndex];
  const order = state.order;
  return {
    ...state,
    order,
    cursor: current ? state.order.indexOf(current.itemId) : -1,
    currentItemId: current ? current.itemId : null,
    history: current ? [current.itemId] : [],
    repeat,
    shuffle,
  };
}

test("active local track publishes complete metadata and capabilities", () => {
  const queue = queueWith([localTrack, { ...localTrack, id: "local:2", path: "/music/b.flac", title: "Believer", artworkKey: undefined }]);
  const item = queue.items[queue.cursor];
  const update = buildMprisUpdate({
    activeSource: "LIVE",
    activeTrackPath: "/music/radioactive.flac",
    livePhase: "playing",
    canSeek: true,
    durationMs: 187500,
    trackName: "radioactive.flac",
    libraryTrack: { ...localTrack, duration_ms: 188000 },
    remoteTrack: null,
    queueItem: item.track,
    queueState: queue,
  });
  assert.equal(update.trackKey, "/music/radioactive.flac");
  assert.equal(update.title, "Radioactive");
  assert.equal(update.artist, "Imagine Dragons");
  assert.deepEqual(update.artists, ["Imagine Dragons"]);
  assert.equal(update.album, "Night Visions");
  assert.equal(update.durationMs, 187500);
  assert.equal(update.artworkKey, "cover.jpg");
  assert.equal(update.artworkUrl, null);
  assert.equal(update.canPlay, true);
  assert.equal(update.canPause, true);
  assert.equal(update.canSeek, true);
  assert.equal(update.canGoNext, true);
  assert.equal(update.canGoPrevious, true);
  assert.equal(update.loopStatus, "None");
  assert.equal(update.shuffle, false);
});

test("active VK track publishes provider metadata but keeps key stable", () => {
  const queue = queueWith([remoteTrack]);
  const item = queue.items[0];
  const update = buildMprisUpdate({
    activeSource: "LIVE",
    activeTrackPath: "vk:474499160:456632213",
    livePhase: "paused",
    canSeek: false,
    durationMs: 0,
    trackName: "Radioactive",
    libraryTrack: null,
    remoteTrack,
    queueItem: item.track,
    queueState: queue,
  });
  assert.equal(update.trackKey, "vk:474499160:456632213");
  assert.equal(update.title, "Radioactive");
  assert.equal(update.artist, "Imagine Dragons");
  assert.equal(update.album, "Night Visions");
  assert.equal(update.durationMs, 188000);
  assert.equal(update.artworkKey, null);
  assert.equal(update.artworkUrl, "https://img.example/photo.jpg");
  assert.equal(update.canPlay, true);
  assert.equal(update.canPause, true);
  assert.equal(update.canSeek, false);
  assert.equal(update.canGoNext, false);
  assert.equal(update.canGoPrevious, true);
});

test("stopped/demo state clears metadata and flags", () => {
  const queue = queueWith([localTrack]);
  const update = buildMprisUpdate({
    activeSource: "DEMO",
    activeTrackPath: null,
    livePhase: "idle",
    canSeek: false,
    durationMs: 0,
    trackName: null,
    libraryTrack: { ...localTrack, duration_ms: 188000 },
    remoteTrack: null,
    queueItem: null,
    queueState: queue,
  });
  assert.equal(update.trackKey, null);
  assert.equal(update.title, null);
  assert.equal(update.artist, null);
  assert.deepEqual(update.artists, []);
  assert.equal(update.album, null);
  assert.equal(update.durationMs, null);
  assert.equal(update.artworkKey, null);
  assert.equal(update.artworkUrl, null);
  assert.equal(update.canPlay, false);
  assert.equal(update.canPause, false);
  assert.equal(update.canSeek, false);
});

test("placeholder artist names are not published as real metadata", () => {
  const queue = queueWith([{ ...localTrack, artist: "UNKNOWN ARTIST" }]);
  const update = buildMprisUpdate({
    activeSource: "LIVE",
    activeTrackPath: "/music/radioactive.flac",
    livePhase: "ready",
    canSeek: true,
    durationMs: 0,
    trackName: "radioactive.flac",
    libraryTrack: null,
    remoteTrack: null,
    queueItem: queue.items[0].track,
    queueState: queue,
  });
  assert.equal(update.title, "Radioactive");
  assert.equal(update.artist, null);
  assert.deepEqual(update.artists, []);
  assert.equal(update.album, "Night Visions");
  assert.equal(update.durationMs, 188000);
  assert.equal(update.canPause, false);
});

test("queue capabilities and loop/shuffle mapping follow existing queue state", () => {
  const two = queueWith([localTrack, { ...localTrack, id: "local:2", path: "/music/b.flac" }], 0);
  assert.deepEqual(mprisQueueCapabilities(two), { canGoNext: true, canGoPrevious: true });
  const last = { ...two, cursor: 1, currentItemId: two.items[1].itemId };
  assert.deepEqual(mprisQueueCapabilities(last), { canGoNext: false, canGoPrevious: true });
  const repeatAll = { ...last, repeat: "all" };
  assert.deepEqual(mprisQueueCapabilities(repeatAll), { canGoNext: true, canGoPrevious: true });
  const empty = createQueueState();
  assert.deepEqual(mprisQueueCapabilities(empty), { canGoNext: false, canGoPrevious: false });
  assert.equal(mprisLoopStatus("off"), "None");
  assert.equal(mprisLoopStatus("one"), "Track");
  assert.equal(mprisLoopStatus("all"), "Playlist");
});
