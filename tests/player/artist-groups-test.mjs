// D6 — Library catalog artist grouping tests.

import assert from "node:assert/strict";
import { test } from "node:test";
import { buildArtistCollections } from "../../src/player/artist-groups.ts";

function track(overrides) {
  return {
    id: "t1",
    path: "/music/Artist - Song.mp3",
    size_bytes: 1024,
    extension: "mp3",
    source_folder: "/music",
    added_at_ms: 100,
    duration_ms: null,
    ...overrides,
  };
}

test("artists group from real metadata and filename fallbacks, sorted by name", () => {
  const tracks = [
    track({ id: "a1", path: "/m/one.mp3", title: "One", artist: "Zeta", album: "Z Album" }),
    track({ id: "b1", path: "/m/Mono Artist - Two.mp3" }),
    track({ id: "c1", path: "/m/three.mp3", title: "Three", artist: "alpha", album: "Alpha LP" }),
    track({ id: "c2", path: "/m/four.mp3", title: "Four", artist: "alpha", album: "Alpha LP" }),
    track({ id: "c3", path: "/m/five.mp3", title: "Five", artist: "ALPHA" }),
  ];
  const { artists } = buildArtistCollections(tracks);
  assert.deepEqual(
    artists.map((a) => a.artist),
    ["alpha", "Mono Artist", "Zeta"],
  );
  // "alpha"/"ALPHA" are the same real artist (case-insensitive grouping),
  // keeping the first display spelling and all tracks.
  assert.equal(artists[0].trackCount, 3);
  assert.deepEqual(artists[0].tracks.map((t) => t.id), ["c1", "c2", "c3"]);
  assert.equal(artists[0].albumCount, 1);
  assert.equal(artists[0].albums[0].album, "Alpha LP");
  assert.equal(artists[1].albumCount, 0);
});

test("tracks without an artist tag stay under UNKNOWN ARTIST, never invented", () => {
  const tracks = [track({ id: "u1", path: "/m/Power-Up Anthem.flac" })];
  const { artists } = buildArtistCollections(tracks);
  assert.equal(artists.length, 1);
  assert.equal(artists[0].artist, "UNKNOWN ARTIST");
  assert.equal(artists[0].albumCount, 0);
  assert.equal(artists[0].tracks.length, 1);
});

test("artist artwork comes from a real track/album artwork key, never synthetic", () => {
  const tracks = [
    track({ id: "a1", path: "/m/a.mp3", title: "A", artist: "A", album: "LP" }),
    track({ id: "a2", path: "/m/b.mp3", title: "B", artist: "A", album: "LP", artworkKey: "cover.jpg" }),
  ];
  const { artists } = buildArtistCollections(tracks);
  assert.equal(artists[0].artworkKey, "cover.jpg");
  assert.equal(buildArtistCollections([]).artists.length, 0);
});
