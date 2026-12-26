// Unified library presentation layer tests: sources, filtering, honest dates.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  LIBRARY_SOURCES,
  countTracksBySource,
  filterTracksBySource,
  soundcloudTrackToStoredTrack,
  trackAddedAtMs,
  trackSource,
} from "../../src/player/unified-library.ts";
import { displayTrack, filterAndSortTracks } from "../../src/player/library.ts";

const localTrack = (id, added, title = `Local ${id}`) => ({
  id,
  path: `/music/${id}.flac`,
  size_bytes: 100,
  extension: "flac",
  source_folder: "/music",
  added_at_ms: added,
  duration_ms: 1000,
  title,
  artist: "Artist",
  album: "Album",
});
const vkTrack = (id, added, title = `VK ${id}`) => ({
  id: `vk:${id}`,
  path: `vk:${id}`,
  size_bytes: 0,
  extension: "VK",
  source_folder: "vk",
  added_at_ms: added,
  duration_ms: 1000,
  title,
  artist: "Artist",
  album: "Album",
  providerId: "vk",
});
const scTrack = {
  id: "123",
  urn: "soundcloud:tracks:123",
  title: "SC Track",
  artist: "SC Artist",
  uploader_name: "uploader",
  uploader_id: "u1",
  album: null,
  duration_ms: 5000,
  playable_duration_ms: 5000,
  is_preview: false,
  streamable: true,
  policy: null,
  monetization_model: null,
  access: null,
  genre: null,
  description: null,
  tags: [],
  release_date: null,
  release_year: null,
  created_at: "2020-01-01T00:00:00Z",
  artwork_url: null,
  permalink_url: null,
  isrc: null,
  explicit: false,
  stats: null,
  can_resolve_stream: true,
  unavailable_reason: null,
};

test("sources are classified without mixing IDs", () => {
  const local = localTrack("a", 100);
  const vk = vkTrack("1:2", 200);
  const sc = soundcloudTrackToStoredTrack(scTrack);
  assert.equal(trackSource(local), "local");
  assert.equal(trackSource(vk), "vk");
  assert.equal(trackSource(sc), "soundcloud");
  assert.equal(sc.path, "sc:123");
  assert.equal(sc.providerId, "soundcloud");
  assert.equal(displayTrack(sc).format, "SC");
  assert.deepEqual(
    LIBRARY_SOURCES.map((s) => s.id),
    ["local", "vk", "soundcloud"],
  );
});

test("source filter returns only that provider and all returns everything", () => {
  const all = [
    localTrack("a", 100),
    vkTrack("1:2", 200),
    soundcloudTrackToStoredTrack(scTrack),
  ];
  assert.equal(filterTracksBySource(all, "all").length, 3);
  assert.equal(filterTracksBySource(all, "local").length, 1);
  assert.equal(filterTracksBySource(all, "vk").length, 1);
  assert.equal(filterTracksBySource(all, "soundcloud").length, 1);
  assert.deepEqual(countTracksBySource(all), {
    all: 3,
    local: 1,
    vk: 1,
    soundcloud: 1,
  });
});

test("added dates are never replaced with provider release dates", () => {
  const sc = soundcloudTrackToStoredTrack(scTrack);
  assert.equal(sc.added_at_ms, 0);
  assert.equal(trackAddedAtMs(sc), null);
  assert.equal(trackAddedAtMs(localTrack("a", 12345)), 12345);
  assert.equal(trackAddedAtMs(vkTrack("1:2", 999)), 999);
});

test("recent sorting puts unknown KAY-added dates last in both directions", () => {
  const local = localTrack("a", 200, "A local");
  const vk = vkTrack("1:2", 100, "B vk");
  const sc = soundcloudTrackToStoredTrack(scTrack);
  const merged = [sc, local, vk];
  const desc = filterAndSortTracks(merged, "", "recent", "desc");
  assert.deepEqual(desc.map((t) => t.id), [local.id, vk.id, sc.id]);
  const asc = filterAndSortTracks(merged, "", "recent", "asc");
  assert.deepEqual(asc.map((t) => t.id), [vk.id, local.id, sc.id]);
});

test("library search matches SoundCloud library entries and respects source", () => {
  const all = [
    localTrack("a", 100, "Alpha"),
    soundcloudTrackToStoredTrack(scTrack),
  ];
  const scOnly = filterTracksBySource(all, "soundcloud");
  const found = filterAndSortTracks(scOnly, "sc track", "recent", "desc");
  assert.equal(found.length, 1);
  assert.equal(found[0].id, "sc:123");
  const none = filterAndSortTracks(
    filterTracksBySource(all, "local"),
    "sc track",
    "recent",
    "desc",
  );
  assert.equal(none.length, 0);
});
