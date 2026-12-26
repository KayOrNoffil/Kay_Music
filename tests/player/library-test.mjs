// Player Core P1 — local library model tests.
// Display normalization (filename fallback via the K2.8.5 parser), search,
// sorting, duration backfill and the playback bridge into load_track.

import assert from "node:assert/strict";
import { test } from "node:test";
import {
  clipVisibleTracks,
  displayTrack,
  emptyLibraryDocument,
  folderLabel,
  filterAndSortTracks,
  formatTrackDuration,
  formatTrackSize,
  isTrackCurrent,
  librarySummary,
  playbackRequestFor,
  withTrackDuration,
} from "../../src/player/library.ts";

/**
 * StoredTrack mirrored locally: the TS type is erased at runtime, so the
 * .mjs test keeps its own structural copy.
 *
 * @typedef {object} StoredTrack
 * @property {string} id
 * @property {string} path
 * @property {number} size_bytes
 * @property {string} extension
 * @property {string} source_folder
 * @property {number} added_at_ms
 * @property {number|null} duration_ms
 */

import { parseTrackFilename } from "../../src/lyrics/track-metadata.ts";

/**
 * @param {Partial<StoredTrack>} overrides
 * @returns {StoredTrack}
 */
function track(overrides) {
  return {
    id: "t1",
    path: "/music/Artist - Song.mp3",
    size_bytes: 5 * 1024 * 1024,
    extension: "mp3",
    source_folder: "/music",
    added_at_ms: 100,
    duration_ms: null,
    ...overrides,
  };
}

test("display uses the filename parser: artist + title, feat. preserved", () => {
  const display = displayTrack(
    track({ path: "/music/Мот - Не Бруклин (feat. Lyriq).mp3" }),
  );
  assert.equal(display.title, "Не Бруклин (feat. Lyriq)");
  assert.equal(display.artist, "Мот");
  assert.equal(display.format, "MP3");
});

test("no separator in the filename: full name is the title, artist UNKNOWN", () => {
  const display = displayTrack(track({ path: "/music/Power-Up Anthem.flac" }));
  assert.equal(display.title, "Power-Up Anthem");
  assert.equal(display.artist, "UNKNOWN ARTIST");
  // The parser itself never invents an artist.
  assert.equal(parseTrackFilename("Power-Up Anthem.flac").artist, null);
});

test("durations: unknown renders as --:--, known renders m:ss", () => {
  assert.equal(formatTrackDuration(null), "--:--");
  assert.equal(formatTrackDuration(0), "--:--");
  assert.equal(formatTrackDuration(61_000), "1:01");
  assert.equal(formatTrackDuration(254_000), "4:14");
});

test("sizes render in kB/MB units", () => {
  assert.equal(formatTrackSize(512), "512 B");
  assert.equal(formatTrackSize(5 * 1024 * 1024), "5 MB");
  assert.equal(formatTrackSize(1.5 * 1024 * 1024), "1.5 MB");
});

test("search matches title and artist, case-insensitively", () => {
  const tracks = [
    track({ id: "a", path: "/m/Мот - Не Бруклин.mp3" }),
    track({ id: "b", path: "/m/arizona zervas - roxxanne.mp3" }),
  ];
  const hit = filterAndSortTracks(tracks, "arizo", "title");
  assert.equal(hit.length, 1);
  assert.equal(hit[0].id, "b");
  assert.equal(filterAndSortTracks(tracks, "бруклин", "title").length, 1);
  assert.equal(filterAndSortTracks(tracks, "  ", "title").length, 2);
});

test("sorting by title, artist and recency", () => {
  const tracks = [
    track({ id: "a", path: "/m/Beta - Two.mp3", added_at_ms: 1 }),
    track({ id: "b", path: "/m/alpha - One.mp3", added_at_ms: 3 }),
    track({ id: "c", path: "/m/Beta - One.mp3", added_at_ms: 2 }),
  ];
  const byTitle = filterAndSortTracks(tracks, "", "title").map((t) => t.id);
  assert.deepEqual(byTitle, ["b", "c", "a"]);
  const byArtist = filterAndSortTracks(tracks, "", "artist").map((t) => t.id);
  assert.deepEqual(byArtist, ["b", "c", "a"]); // alpha first, then Beta by title
  const byRecent = filterAndSortTracks(tracks, "", "recent").map((t) => t.id);
  assert.deepEqual(byRecent, ["b", "c", "a"]);
});

test("duration backfill only touches the matching track and is idempotent", () => {
  const doc = emptyLibraryDocument();
  doc.tracks = [track({ id: "a" }), track({ id: "b", path: "/m/other.mp3" })];
  const updated = withTrackDuration(doc, "/music/Artist - Song.mp3", 180_000);
  assert.equal(updated.tracks[0].duration_ms, 180_000);
  assert.equal(updated.tracks[1].duration_ms, null);
  assert.equal(updated, withTrackDuration(updated, "/music/Artist - Song.mp3", 180_000));
  // Unknown path and invalid durations are no-ops (same instance back).
  assert.equal(withTrackDuration(doc, "/m/missing.mp3", 1000), doc);
  assert.equal(withTrackDuration(doc, "/music/Artist - Song.mp3", -5), doc);
});

test("playing a library track goes through the existing load_track command", () => {
  const request = playbackRequestFor(track({ path: "/m/song.flac" }));
  assert.deepEqual(request, { command: "load_track", uri: "/m/song.flac" });
});

test("now-playing indicator matches by exact path", () => {
  assert.equal(isTrackCurrent(track(), "/music/Artist - Song.mp3"), true);
  assert.equal(isTrackCurrent(track(), "/other.mp3"), false);
  assert.equal(isTrackCurrent(track(), null), false);
});

test("summary line handles singular and plural", () => {
  const doc = emptyLibraryDocument();
  assert.equal(librarySummary(doc), "0 FOLDERS / 0 TRACKS");
  doc.folders.push({ path: "/music", added_at_ms: 1 });
  doc.tracks.push(track());
  assert.equal(librarySummary(doc), "1 FOLDER / 1 TRACK");
});

test("render limit clips huge libraries and reports the remainder", () => {
  const many = Array.from({ length: 1000 }, (_, i) =>
    track({ id: `t${i}`, path: `/m/song ${i}.mp3` }),
  );
  const clipped = clipVisibleTracks(many);
  assert.equal(clipped.visible.length, 300);
  assert.equal(clipped.total, 1000);
  assert.equal(clipped.clipped, 700);
  // A small library is not clipped at all.
  const small = clipVisibleTracks([track()]);
  assert.equal(small.visible.length, 1);
  assert.equal(small.clipped, 0);
});

test("folder chips show the folder name, not the whole path", () => {
  assert.equal(folderLabel("/home/kay/Загрузки"), "Загрузки");
  assert.equal(folderLabel("/music/"), "music");
  assert.equal(folderLabel("C:\\Music\\Pop"), "Pop");
});

// ---------- D6: extended search, sorting and localized summary ----------

import {
  defaultSortDirection,
  librarySummaryRu,
  pluralizeRu,
} from "../../src/player/library.ts";

test("D6: search matches album and does not mutate the input array", () => {
  const tracks = [
    track({ id: "a", path: "/m/One.mp3", album: "Midnight" }),
    track({ id: "b", path: "/m/Two.mp3", album: "Morning" }),
  ];
  const before = tracks.map((t) => t.id);
  const hit = filterAndSortTracks(tracks, "midnight", "title");
  assert.deepEqual(hit.map((t) => t.id), ["a"]);
  assert.deepEqual(tracks.map((t) => t.id), before);
});

test("D6: sorting by album keeps missing albums last in both directions", () => {
  const tracks = [
    track({ id: "none", path: "/m/No Album.mp3", album: null }),
    track({ id: "b", path: "/m/B.mp3", album: "Beta" }),
    track({ id: "a", path: "/m/A.mp3", album: "Alpha" }),
  ];
  assert.deepEqual(
    filterAndSortTracks(tracks, "", "album", "asc").map((t) => t.id),
    ["a", "b", "none"],
  );
  assert.deepEqual(
    filterAndSortTracks(tracks, "", "album", "desc").map((t) => t.id),
    ["b", "a", "none"],
  );
});

test("D6: sorting by duration is numeric and unknown durations stay last", () => {
  const tracks = [
    track({ id: "unknown", path: "/m/U.mp3", duration_ms: null }),
    track({ id: "long", path: "/m/L.mp3", duration_ms: 300_000 }),
    track({ id: "short", path: "/m/S.mp3", duration_ms: 60_000 }),
    track({ id: "mid", path: "/m/M.mp3", duration_ms: 180_000 }),
  ];
  assert.deepEqual(
    filterAndSortTracks(tracks, "", "duration", "asc").map((t) => t.id),
    ["short", "mid", "long", "unknown"],
  );
  assert.deepEqual(
    filterAndSortTracks(tracks, "", "duration", "desc").map((t) => t.id),
    ["long", "mid", "short", "unknown"],
  );
});

test("D6: title and artist respect explicit asc/desc direction", () => {
  const tracks = [
    track({ id: "a", path: "/m/Beta - Two.mp3" }),
    track({ id: "b", path: "/m/alpha - One.mp3" }),
    track({ id: "c", path: "/m/Beta - Three.mp3" }),
  ];
  assert.deepEqual(
    filterAndSortTracks(tracks, "", "title", "asc").map((t) => t.id),
    ["b", "c", "a"],
  );
  assert.deepEqual(
    filterAndSortTracks(tracks, "", "title", "desc").map((t) => t.id),
    ["a", "c", "b"],
  );
  assert.deepEqual(
    filterAndSortTracks(tracks, "", "artist", "desc").map((t) => t.id),
    ["c", "a", "b"],
  );
});

test("recent sort preserves VK source order when import timestamps match", () => {
  const imported = [
    {
      id: "vk:1:1",
      path: "vk:1:1",
      size_bytes: 0,
      extension: "VK",
      source_folder: "vk",
      added_at_ms: 1000,
      duration_ms: 1000,
      title: "Alpha",
      artist: "A",
      providerId: "vk",
      sourcePosition: 2,
    },
    {
      id: "vk:1:2",
      path: "vk:1:2",
      size_bytes: 0,
      extension: "VK",
      source_folder: "vk",
      added_at_ms: 1000,
      duration_ms: 1000,
      title: "Zulu",
      artist: "B",
      providerId: "vk",
      sourcePosition: 0,
    },
  ];
  assert.deepEqual(
    filterAndSortTracks(imported, "", "recent").map((track) => track.id),
    ["vk:1:2", "vk:1:1"],
  );
});

test("D6: recent sort direction is explicit and newest-first by default", () => {
  const tracks = [
    track({ id: "old", path: "/m/Old.mp3", added_at_ms: 10 }),
    track({ id: "new", path: "/m/New.mp3", added_at_ms: 30 }),
    track({ id: "mid", path: "/m/Mid.mp3", added_at_ms: 20 }),
  ];
  assert.deepEqual(
    filterAndSortTracks(tracks, "", "recent").map((t) => t.id),
    ["new", "mid", "old"],
  );
  assert.deepEqual(
    filterAndSortTracks(tracks, "", "recent", "asc").map((t) => t.id),
    ["old", "mid", "new"],
  );
  assert.equal(defaultSortDirection("recent"), "desc");
  assert.equal(defaultSortDirection("title"), "asc");
  assert.equal(defaultSortDirection("duration"), "asc");
});

test("D6: russian pluralization covers 1/2/5 and 11-14 forms", () => {
  assert.equal(pluralizeRu(1, "трек", "трека", "треков"), "1 трек");
  assert.equal(pluralizeRu(2, "трек", "трека", "треков"), "2 трека");
  assert.equal(pluralizeRu(5, "трек", "трека", "треков"), "5 треков");
  assert.equal(pluralizeRu(11, "трек", "трека", "треков"), "11 треков");
  assert.equal(pluralizeRu(21, "трек", "трека", "треков"), "21 трек");
  const doc = emptyLibraryDocument();
  doc.folders.push({ path: "/music", added_at_ms: 1 });
  doc.tracks.push(track(), track({ id: "t2", path: "/music/Two.mp3" }));
  assert.equal(librarySummaryRu(doc), "1 папка · 2 трека");
});
