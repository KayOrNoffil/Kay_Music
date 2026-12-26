// SC-06: SoundCloud personal library DTO/mapping tests.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  isSoundCloudTrackPath,
  mergeSoundCloudLibraryPage,
  soundcloudItemToSnapshot,
  soundcloudPlaylistToSnapshots,
  soundcloudTrackPath,
  soundcloudTrackToSnapshot,
} from "../../src/player/soundcloud-library.ts";
import { soundcloudItemKey } from "../../src/player/soundcloud-catalog.ts";

const track = {
  id: "2444399448",
  urn: "soundcloud:tracks:2444399448",
  title: "Test Track",
  artist: "Duy Manh",
  uploader_name: "uploader_one",
  uploader_id: "1647047558",
  album: "Test Album",
  duration_ms: 268817,
  playable_duration_ms: 268863,
  is_preview: false,
  streamable: true,
  policy: "MONETIZE",
  monetization_model: "BLACKBOX",
  access: null,
  genre: "Lofi",
  description: null,
  tags: ["lofi"],
  release_date: "2024-01-01",
  release_year: 2024,
  created_at: null,
  artwork_url: "https://i1.sndcdn.com/artworks-test-large.jpg",
  permalink_url: "https://soundcloud.com/test/track",
  isrc: null,
  explicit: false,
  stats: null,
  can_resolve_stream: true,
  unavailable_reason: null,
};

test("maps SoundCloud tracks to queue snapshots with stable sc: paths", () => {
  assert.equal(soundcloudTrackPath(track), "sc:2444399448");
  assert.equal(isSoundCloudTrackPath("sc:2444399448"), true);
  assert.equal(isSoundCloudTrackPath("vk:1:2"), false);
  const snapshot = soundcloudTrackToSnapshot(track);
  assert.equal(snapshot.path, "sc:2444399448");
  assert.equal(snapshot.id, "sc:2444399448");
  assert.equal(snapshot.providerId, "soundcloud");
  assert.equal(snapshot.providerTrackId, "2444399448");
  assert.equal(snapshot.title, "Test Track");
  assert.equal(snapshot.artist, "Duy Manh");
  assert.equal(snapshot.album, "Test Album");
  assert.equal(snapshot.durationMs, 268817);
  assert.equal(snapshot.genre, "Lofi");
  assert.equal(
    soundcloudItemToSnapshot({ result_type: "track", data: track })?.path,
    "sc:2444399448",
  );
  assert.equal(
    soundcloudItemToSnapshot({
      result_type: "user",
      data: {
        id: "1",
        urn: "soundcloud:users:1",
        username: "u",
        full_name: null,
        permalink_url: null,
        avatar_url: null,
        description: null,
        followers_count: null,
        track_count: null,
        playlist_count: null,
        city: null,
        country_code: null,
        verified: null,
      },
    }),
    null,
  );
});

test("maps playlist entries to ordered snapshots and merges pages without duplicates", () => {
  const playlist = {
    id: "352480527",
    urn: "soundcloud:playlists:352480527",
    title: "Test Playlist",
    description: null,
    owner_name: "owner",
    owner_id: "1",
    is_album: false,
    track_count: 2,
    duration_ms: 1000,
    genre: null,
    release_date: null,
    artwork_url: null,
    permalink_url: null,
    tracks: [
      { position: 0, track },
      { position: 1, track: { ...track, id: "2444399449", title: "Second" } },
    ],
  };
  const snapshots = soundcloudPlaylistToSnapshots(playlist);
  assert.deepEqual(snapshots.map((s) => s.path), ["sc:2444399448", "sc:2444399449"]);

  const first = {
    section: "liked",
    offset: 0,
    limit: 2,
    next_offset: 1,
    has_more: true,
    skipped: 0,
    items: [{ result_type: "track", data: track }],
  };
  const second = {
    section: "liked",
    offset: 1,
    limit: 2,
    next_offset: null,
    has_more: false,
    skipped: 1,
    items: [
      { result_type: "track", data: track },
      { result_type: "track", data: { ...track, id: "2444399449", title: "Second" } },
    ],
  };
  const merged = mergeSoundCloudLibraryPage(first, second, soundcloudItemKey);
  assert.equal(merged.items.length, 2);
  assert.equal(merged.skipped, 1);
  assert.equal(merged.has_more, false);
});
