// VK Library Import (Phase 1): frontend mapping/filter/queue integration tests.
import assert from "node:assert/strict";
import { test } from "node:test";

import {
  filterTracksByProvider,
  formatVkSyncTimestamp,
  storedTrackToSnapshot,
  vkCollectionStateFor,
  vkLibraryTrackToSnapshot,
  vkLibraryTrackToStoredTrack,
  vkTrackKey,
} from "../../src/player/vk-library.ts";
import { displayTrack, librarySummaryRu } from "../../src/player/library.ts";
import { toTrackSnapshots } from "../../src/player/album-groups.ts";
import { createQueueState, enqueue } from "../../src/player/queue.ts";
import { buildMprisUpdate } from "../../src/player/mpris-bridge.ts";

const baseTrack = {
  id: "vk:222:333",
  provider_id: "vk",
  track_ref: { owner_id: 222, audio_id: 333 },
  title: "Радиоактивно",
  artist: "Imagine Dragons",
  artists: [{ id: "1", name: "Imagine Dragons" }],
  album: {
    id: 7,
    owner_id: 5,
    title: "Night Visions",
    artwork_url: "https://img.example/album.jpg",
  },
  duration_sec: 188,
  artwork_url: "https://img.example/cover.jpg",
  has_lyrics: true,
  explicit: false,
  can_resolve_stream: true,
  available: true,
  position: 0,
  added_at_ms: 1000,
  updated_at_ms: 1000,
  last_seen_at_ms: 1000,
  missing_since_ms: null,
};

test("VK library track maps to shared StoredTrack with stable identity", () => {
  const stored = vkLibraryTrackToStoredTrack(baseTrack);
  assert.equal(stored.id, "vk:222:333");
  assert.equal(stored.path, "vk:222:333");
  assert.equal(stored.providerId, "vk");
  assert.equal(stored.providerTrackId, "222:333");
  assert.equal(stored.title, "Радиоактивно");
  assert.equal(stored.artist, "Imagine Dragons");
  assert.equal(stored.album, "Night Visions");
  assert.equal(stored.duration_ms, 188000);
  assert.equal(stored.artworkUrl, "https://img.example/cover.jpg");
  assert.equal(stored.available, true);
  assert.equal(stored.sourcePosition, 0);
  const display = displayTrack(stored);
  assert.equal(display.format, "VK");
  assert.equal(display.durationLabel, "3:08");
  assert.equal(display.artist, "Imagine Dragons");
  const snapshot = storedTrackToSnapshot(stored);
  assert.equal(snapshot.path, "vk:222:333");
  assert.equal(snapshot.providerId, "vk");
  assert.equal(snapshot.providerTrackId, "222:333");
  assert.equal(snapshot.durationMs, 188000);
  assert.equal(snapshot.artworkUrl, "https://img.example/cover.jpg");
  assert.equal(vkLibraryTrackToSnapshot(baseTrack).path, "vk:222:333");
});

test("same title VK records keep distinct stable IDs and no stream URLs", () => {
  const first = vkLibraryTrackToStoredTrack(baseTrack);
  const second = vkLibraryTrackToStoredTrack({
    ...baseTrack,
    id: "vk:222:334",
    track_ref: { owner_id: 222, audio_id: 334 },
  });
  assert.notEqual(first.id, second.id);
  assert.notEqual(first.path, second.path);
  assert.equal(first.title, second.title);
  const serialized = JSON.stringify([first, second]);
  assert.equal(serialized.includes("vkuseraudio"), false);
  assert.equal(serialized.includes("siren="), false);
  assert.equal(serialized.includes("streamUrl"), false);
  // Unavailable/deleted flag stays visible, metadata is not deleted.
  const unavailable = vkLibraryTrackToStoredTrack({
    ...baseTrack,
    available: false,
    can_resolve_stream: false,
    missing_since_ms: 2000,
  });
  assert.equal(unavailable.available, false);
  assert.equal(unavailable.title, "Радиоактивно");
});

test("artist fallback and missing metadata are not invented", () => {
  const withoutArtist = vkLibraryTrackToStoredTrack({
    ...baseTrack,
    artist: null,
    artists: [],
    album: null,
    artwork_url: null,
    duration_sec: null,
  });
  assert.equal(withoutArtist.artist, null);
  assert.equal(withoutArtist.album, null);
  assert.equal(withoutArtist.artworkUrl, null);
  assert.equal(withoutArtist.duration_ms, null);
  const fromArtists = vkLibraryTrackToStoredTrack({
    ...baseTrack,
    artist: null,
    artists: [{ id: null, name: "A" }, { id: null, name: "B" }],
  });
  assert.equal(fromArtists.artist, "A, B");
});

test("provider filter mixes local and VK without touching local tracks", () => {
  const local = [
    {
      id: "local:1",
      path: "/music/song.flac",
      size_bytes: 10,
      extension: "flac",
      source_folder: "/music",
      added_at_ms: 1,
      duration_ms: 1000,
      title: "Local",
      artist: "Artist",
    },
  ];
  const vk = [vkLibraryTrackToStoredTrack(baseTrack)];
  assert.equal(filterTracksByProvider(local, vk, "all").length, 2);
  assert.deepEqual(
    filterTracksByProvider(local, vk, "local").map((track) => track.id),
    ["local:1"],
  );
  assert.deepEqual(
    filterTracksByProvider(local, vk, "vk").map((track) => track.id),
    ["vk:222:333"],
  );
  assert.equal(local.length, 1);
  assert.equal(librarySummaryRu({ schema_version: 1, folders: [], tracks: local }, 1), "0 папок · 2 трека · VK 1");
});

test("imported VK track adds to existing queue with provider metadata intact", () => {
  const stored = vkLibraryTrackToStoredTrack(baseTrack);
  const localSnapshot = {
    id: "local:1",
    path: "/music/song.flac",
    title: "Local",
    artist: "Local Artist",
  };
  const vkSnapshots = toTrackSnapshots([stored]);
  assert.equal(vkSnapshots[0].providerId, "vk");
  assert.equal(vkSnapshots[0].providerTrackId, "222:333");
  assert.equal(vkSnapshots[0].durationMs, 188000);
  let queue = createQueueState();
  queue = enqueue(queue, [localSnapshot], "library", {
    random: () => 0,
    nowMs: () => 1,
    makeId: () => "i1",
  });
  queue = enqueue(queue, vkSnapshots, "library", {
    random: () => 0,
    nowMs: () => 2,
    makeId: () => "i2",
  });
  assert.equal(queue.items.length, 2);
  assert.equal(queue.items[0].track.path, "/music/song.flac");
  assert.equal(queue.items[1].track.path, "vk:222:333");
  assert.equal(queue.items[1].track.providerId, "vk");
  assert.equal(queue.order.length, 2);
});

test("MPRIS bridge receives VK metadata from imported snapshot", () => {
  const stored = vkLibraryTrackToStoredTrack(baseTrack);
  const snapshot = storedTrackToSnapshot(stored);
  const queue = createQueueState();
  const withItem = enqueue(queue, [snapshot], "library", {
    random: () => 0,
    nowMs: () => 1,
    makeId: () => "i1",
  });
  const update = buildMprisUpdate({
    activeSource: "LIVE",
    activeTrackPath: stored.path,
    livePhase: "playing",
    canSeek: true,
    durationMs: 188000,
    trackName: stored.title,
    libraryTrack: null,
    remoteTrack: snapshot,
    queueItem: withItem.items[0].track,
    queueState: withItem,
  });
  assert.equal(update.trackKey, "vk:222:333");
  assert.equal(update.title, "Радиоактивно");
  assert.equal(update.artist, "Imagine Dragons");
  assert.equal(update.album, "Night Visions");
  assert.equal(update.durationMs, 188000);
  assert.equal(update.artworkUrl, "https://img.example/cover.jpg");
  assert.equal(update.canPlay, true);
});

test("sync timestamp formatting handles missing and valid values", () => {
  assert.equal(formatVkSyncTimestamp(null), "ещё не синхронизировано");
  assert.notEqual(formatVkSyncTimestamp(1_700_000_000_000), "ещё не синхронизировано");
});

test("collection state detects exact, source link, file fingerprint and removal", () => {
  const sourceRef = { owner_id: 474499160, audio_id: 456632213 };
  const copyTrack = {
    ...baseTrack,
    id: "vk:446806099:456246171",
    track_ref: { owner_id: 446806099, audio_id: 456246171 },
    file_id: "file-uuid-1",
    in_my_music: true,
    source_refs: [sourceRef],
  };
  const document = {
    schema_version: 1,
    provider_id: "vk",
    tracks: [copyTrack],
    sync: {},
  };
  assert.equal(vkTrackKey(sourceRef), "vk:474499160:456632213");
  assert.deepEqual(vkCollectionStateFor(document, sourceRef, null), {
    inMyMusic: true,
    trackId: "vk:446806099:456246171",
    matchedBy: "source_link",
  });
  assert.equal(
    vkCollectionStateFor(document, copyTrack.track_ref, null).inMyMusic,
    true,
  );
  assert.equal(
    vkCollectionStateFor(document, { owner_id: 9, audio_id: 9 }, "file-uuid-1")
      .inMyMusic,
    true,
  );
  assert.equal(
    vkCollectionStateFor(document, { owner_id: 9, audio_id: 8 }, "other").inMyMusic,
    false,
  );
  const removedDoc = {
    ...document,
    tracks: [{ ...copyTrack, in_my_music: false, available: false }],
  };
  const removedState = vkCollectionStateFor(removedDoc, sourceRef, null);
  assert.equal(removedState.inMyMusic, false);
  assert.equal(removedState.trackId, "vk:446806099:456246171");
  const storedRemoved = vkLibraryTrackToStoredTrack({
    ...baseTrack,
    id: "vk:446806099:456246171",
    track_ref: { owner_id: 446806099, audio_id: 456246171 },
    in_my_music: false,
    available: false,
  });
  assert.equal(storedRemoved.inMyMusic, false);
  assert.equal(storedRemoved.available, false);
});
