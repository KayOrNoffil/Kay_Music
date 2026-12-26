// VK-WEB-04: VK track DTO -> TrackSnapshot mapping tests.
import assert from "node:assert/strict";
import { test } from "node:test";

import {
  isVkSnapshot,
  isVkTrackPath,
  vkTrackPath,
  vkTrackToSnapshot,
} from "../../src/player/remote-tracks.ts";
import { createQueueState, enqueue } from "../../src/player/queue.ts";

const dto = {
  provider_id: "vk",
  id: "474499160:456632213",
  track_ref: { owner_id: 474499160, audio_id: 456632213 },
  title: "Radioactive",
  artist: "Imagine Dragons",
  artists: [{ id: "999", name: "Imagine Dragons" }],
  album: {
    id: 77,
    owner_id: 5,
    title: "Night Visions",
    artwork_url: "https://img.example/cover.jpg",
  },
  duration_sec: 188,
  artwork_url: "https://img.example/photo.jpg",
  has_lyrics: true,
  explicit: false,
  can_resolve_stream: true,
};

test("vk track maps to stable snapshot without any stream URL", () => {
  const snapshot = vkTrackToSnapshot(dto);
  assert.equal(snapshot.id, "vk:474499160:456632213");
  assert.equal(snapshot.path, "vk:474499160:456632213");
  assert.equal(snapshot.title, "Radioactive");
  assert.equal(snapshot.artist, "Imagine Dragons");
  assert.equal(snapshot.album, "Night Visions");
  assert.equal(snapshot.durationMs, 188000);
  assert.equal(snapshot.artworkUrl, "https://img.example/photo.jpg");
  assert.equal(snapshot.providerId, "vk");
  assert.equal(snapshot.providerTrackId, "474499160:456632213");
  assert.equal(isVkTrackPath(snapshot.path), true);
  assert.equal(isVkSnapshot(snapshot), true);
  assert.equal(JSON.stringify(snapshot).includes("vkuseraudio"), false);
});

test("vk track falls back to artists list and tolerates missing optional fields", () => {
  const minimal = {
    ...dto,
    id: "1:2",
    title: "  Track  ",
    artist: null,
    artists: [{ id: null, name: "Artist A" }, { id: null, name: "Artist B" }],
    album: null,
    duration_sec: null,
    artwork_url: null,
    has_lyrics: null,
    explicit: null,
    can_resolve_stream: false,
  };
  const snapshot = vkTrackToSnapshot(minimal);
  assert.equal(snapshot.path, "vk:1:2");
  assert.equal(snapshot.title, "Track");
  assert.equal(snapshot.artist, "Artist A, Artist B");
  assert.equal(snapshot.album, null);
  assert.equal(snapshot.durationMs, null);
  assert.equal(snapshot.artworkUrl, null);
  assert.equal(vkTrackPath(dto), "vk:474499160:456632213");
});

test("queue preserves remote metadata in shared queue snapshot", () => {
  const snapshot = vkTrackToSnapshot(dto);
  const local = {
    id: "local-1",
    path: "/music/local.mp3",
    title: "Local",
    artist: "Local Artist",
  };
  const env = {
    random: () => 0.5,
    nowMs: () => 1000,
    makeId: () => "item",
  };
  let state = createQueueState();
  state = enqueue(state, [local, snapshot], "library", {
    ...env,
    makeId: (() => {
      let i = 0;
      return () => `q${++i}`;
    })(),
  });
  assert.equal(state.items.length, 2);
  assert.equal(state.items[1].track.providerId, "vk");
  assert.equal(state.items[1].track.providerTrackId, "474499160:456632213");
  assert.equal(state.items[1].track.album, "Night Visions");
  assert.equal(state.items[1].track.durationMs, 188000);
  assert.equal(state.items[0].track.providerId, undefined);
});
