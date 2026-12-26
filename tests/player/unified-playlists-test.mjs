// Unified playlist presentation tests: sources, honest dates, sorting.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  filterUnifiedPlaylists,
  formatPlaylistDate,
  localPlaylistToUnified,
  playlistSourceLabel,
  sortUnifiedPlaylists,
  soundcloudPlaylistToUnified,
  vkPlaylistToUnified,
} from "../../src/player/unified-playlists.ts";

const local = (overrides = {}) => ({
  id: "local-1",
  name: "Local Mix",
  description: null,
  entries: [{ entryId: "e1", trackId: "t1" }],
  createdAtMs: 1000,
  updatedAtMs: 2000,
  ...overrides,
});

const vk = (overrides = {}) => ({
  id: "vk:1:2",
  provider_id: "vk",
  owner_id: 1,
  playlist_id: 2,
  title: "VK Mix",
  description: "desc",
  kind: "playlist",
  cover_url: "https://example.invalid/cover.jpg",
  year: null,
  genres: [],
  track_count: 5,
  followers: 0,
  plays: 0,
  created_at_sec: 3000,
  updated_at_sec: 4000,
  is_following: true,
  is_owned: false,
  original_owner_id: null,
  original_playlist_id: null,
  can_edit: false,
  can_delete: false,
  available: true,
  added_at_ms: 5000,
  synced_at_ms: 6000,
  tracks_synced_at_ms: null,
  tracks_complete: true,
  tracks: [],
  ...overrides,
});

const sc = (overrides = {}) => ({
  id: "999",
  urn: "soundcloud:playlists:999",
  title: "SC Mix",
  description: null,
  owner_name: "owner",
  owner_id: "665853089",
  is_album: false,
  track_count: 7,
  duration_ms: null,
  genre: null,
  release_date: null,
  artwork_url: "https://example.invalid/sc.jpg",
  permalink_url: null,
  tracks: [],
  ...overrides,
});

test("playlist sources stay distinct and carry source badges", () => {
  const all = [
    localPlaylistToUnified(local()),
    vkPlaylistToUnified(vk()),
    soundcloudPlaylistToUnified(sc(), "665853089"),
  ];
  assert.deepEqual(all.map((p) => p.source), ["local", "vk", "soundcloud"]);
  assert.deepEqual(all.map((p) => playlistSourceLabel(p.source)), [
    "LOCAL",
    "VK",
    "SOUNDCLOUD",
  ]);
  assert.equal(filterUnifiedPlaylists(all, "vk").length, 1);
  assert.equal(filterUnifiedPlaylists(all, "all").length, 3);
  assert.equal(all[0].id, "local-1");
  assert.equal(all[1].id, "vk:1:2");
  assert.equal(all[2].id, "sc:playlist:999");
});

test("date semantics: VK uses real VK/KAY timestamps, SoundCloud stays unknown", () => {
  const vkUnified = vkPlaylistToUnified(vk());
  assert.equal(vkUnified.addedAtMs, 5000);
  assert.equal(vkUnified.createdAtMs, 3000 * 1000);
  assert.equal(vkUnified.updatedAtMs, 4000 * 1000);
  const scUnified = soundcloudPlaylistToUnified(sc(), "665853089");
  assert.equal(scUnified.addedAtMs, null);
  assert.equal(scUnified.createdAtMs, null);
  assert.equal(scUnified.updatedAtMs, null);
  assert.equal(formatPlaylistDate(null), "—");
});

test("capabilities follow source/provider support", () => {
  const vkOwned = vkPlaylistToUnified(vk({ can_edit: true, can_delete: true }));
  assert.equal(vkOwned.capabilities.edit, true);
  assert.equal(vkOwned.capabilities.delete, true);
  const vkForeign = vkPlaylistToUnified(vk());
  assert.equal(vkForeign.capabilities.edit, false);
  assert.equal(vkForeign.capabilities.delete, false);
  const scOwn = soundcloudPlaylistToUnified(sc(), "665853089");
  assert.equal(scOwn.capabilities.delete, true);
  assert.equal(scOwn.capabilities.edit, false);
  assert.equal(scOwn.capabilities.addTracks, false);
  const scOther = soundcloudPlaylistToUnified(sc(), "other");
  assert.equal(scOther.capabilities.delete, false);
  assert.equal(scOther.capabilities.play, true);
});

test("playlist sorting separates added/updated dates and keeps unknown last", () => {
  const items = [
    localPlaylistToUnified(local({ id: "a", name: "A", createdAtMs: 1000, updatedAtMs: 9000 })),
    localPlaylistToUnified(local({ id: "b", name: "B", createdAtMs: 3000, updatedAtMs: 2000 })),
    soundcloudPlaylistToUnified(sc(), "665853089"),
  ];
  const byAddedDesc = sortUnifiedPlaylists(items, "added_desc");
  assert.deepEqual(byAddedDesc.map((p) => p.id), ["b", "a", "sc:playlist:999"]);
  const byAddedAsc = sortUnifiedPlaylists(items, "added_asc");
  assert.deepEqual(byAddedAsc.map((p) => p.id), ["a", "b", "sc:playlist:999"]);
  const byUpdatedDesc = sortUnifiedPlaylists(items, "updated_desc");
  assert.deepEqual(byUpdatedDesc.map((p) => p.id), ["a", "b", "sc:playlist:999"]);
  const byTitleDesc = sortUnifiedPlaylists(items, "title_desc");
  assert.deepEqual(byTitleDesc.map((p) => p.name), ["SC Mix", "B", "A"]);
});
