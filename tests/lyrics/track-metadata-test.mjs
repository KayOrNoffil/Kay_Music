// K2.8.5 — track metadata resolution tests.
// Filename parser (dashes, feat., extensions, non-standard names) and the
// ID3-first merge priority.

import assert from "node:assert/strict";
import { test } from "node:test";
import {
  parseTrackFilename,
  resolveTrackMetadata,
  simplifySearchTitle,
  stripAudioExtension,
} from "../../src/lyrics/track-metadata.ts";

test("filename parser splits on the first spaced hyphen-minus", () => {
  const parsed = parseTrackFilename("Мот - Не Бруклин (feat. Lyriq).mp3");
  assert.equal(parsed.artist, "Мот");
  assert.equal(parsed.title, "Не Бруклин (feat. Lyriq)");
});

test("filename parser supports en dash and em dash separators", () => {
  assert.deepEqual(parseTrackFilename("Григорий Лепс – Я поднимаю руки.mp3"), {
    artist: "Григорий Лепс",
    title: "Я поднимаю руки",
  });
  assert.deepEqual(parseTrackFilename("Arizona Zervas — Roxxxane.mp3"), {
    artist: "Arizona Zervas",
    title: "Roxxxane",
  });
});

test("only the first separator splits; later dashes stay in the title", () => {
  const parsed = parseTrackFilename("KAY - Stay - Original Mix.mp3");
  assert.equal(parsed.artist, "KAY");
  assert.equal(parsed.title, "Stay - Original Mix");
});

test("dashes inside words are not separators", () => {
  assert.deepEqual(parseTrackFilename("Power-Up Anthem.mp3"), {
    artist: null,
    title: "Power-Up Anthem",
  });
  assert.deepEqual(parseTrackFilename("Кино-Группа - Песня.mp3"), {
    artist: "Кино-Группа",
    title: "Песня",
  });
});

test("whitespace around the separator is normalised", () => {
  assert.deepEqual(parseTrackFilename("  Мот   -    Не Бруклин  .mp3"), {
    artist: "Мот",
    title: "Не Бруклин",
  });
});

test("the extension is stripped; unknown extensions are kept as text", () => {
  assert.equal(stripAudioExtension("Song.MP3"), "Song");
  assert.equal(stripAudioExtension("Song.flac"), "Song");
  assert.equal(stripAudioExtension("My.Song.Title.mp3"), "My.Song.Title");
  assert.equal(stripAudioExtension("Archive.zip"), "Archive.zip");
});

test("a filename without a separator yields no artist", () => {
  assert.deepEqual(parseTrackFilename("Roxxxane.mp3"), {
    artist: null,
    title: "Roxxxane",
  });
  assert.deepEqual(parseTrackFilename("just a song name"), {
    artist: null,
    title: "just a song name",
  });
});

test("several artists stay in the artist field untouched", () => {
  const parsed = parseTrackFilename("Мот, LYRIQ & Джарахов - Не Бруклин.mp3");
  assert.equal(parsed.artist, "Мот, LYRIQ & Джарахов");
  assert.equal(parsed.title, "Не Бруклин");
});

test("feat. and ft. markers stay in the title", () => {
  assert.equal(
    parseTrackFilename("A - B (feat. C).mp3").title,
    "B (feat. C)",
  );
  assert.equal(parseTrackFilename("A - B ft. C.mp3").title, "B ft. C");
});

test("degenerate filenames do not produce empty fields", () => {
  // "- Title.mp3": an empty artist part falls back to a bare title
  assert.deepEqual(parseTrackFilename("- Title.mp3"), {
    artist: null,
    title: "- Title",
  });
  assert.deepEqual(parseTrackFilename(".mp3"), { artist: null, title: ".mp3" });
  assert.deepEqual(parseTrackFilename(""), { artist: null, title: "" });
});

// ---------------------------------------------------------------------------
// resolveTrackMetadata: ID3 first, filename only fills the gaps
// ---------------------------------------------------------------------------

test("full ID3 metadata wins over the filename", () => {
  const resolved = resolveTrackMetadata({
    filename: "Wrong Name - Wrong Song.mp3",
    id3Artist: "Мот",
    id3Title: "Не Бруклин",
  });
  assert.equal(resolved.artist, "Мот");
  assert.equal(resolved.title, "Не Бруклин");
  assert.equal(resolved.artistSource, "id3");
  assert.equal(resolved.titleSource, "id3");
});

test("an ID3 artist is not lost when the title is missing", () => {
  const resolved = resolveTrackMetadata({
    filename: "Мот - Не Бруклин (feat. Lyriq).mp3",
    id3Artist: "Мот",
  });
  assert.equal(resolved.artist, "Мот");
  assert.equal(resolved.artistSource, "id3");
  assert.equal(resolved.title, "Не Бруклин (feat. Lyriq)");
  assert.equal(resolved.titleSource, "filename");
});

test("an ID3 title is not lost when the artist is missing", () => {
  const resolved = resolveTrackMetadata({
    filename: "Мот - Не Бруклин.mp3",
    id3Title: "Не Бруклин",
  });
  assert.equal(resolved.artist, "Мот");
  assert.equal(resolved.artistSource, "filename");
  assert.equal(resolved.title, "Не Бруклин");
  assert.equal(resolved.titleSource, "id3");
});

test("empty ID3 values are treated as absent", () => {
  const resolved = resolveTrackMetadata({
    filename: "Arizona Zervas - Roxxxane.mp3",
    id3Artist: "   ",
    id3Title: "",
  });
  assert.equal(resolved.artist, "Arizona Zervas");
  assert.equal(resolved.title, "Roxxxane");
  assert.equal(resolved.artistSource, "filename");
});

test("completely empty ID3 tags behave like no tags", () => {
  const meta = resolveTrackMetadata({
    filename: "Arizona Zervas - Roxxxane.mp3",
    id3Artist: null,
    id3Title: null,
  });
  assert.equal(meta.artist, "Arizona Zervas"); // filename fallback fills it
  assert.equal(meta.title, "Roxxxane");
  assert.equal(meta.artistSource, "filename");
  assert.equal(meta.titleSource, "filename");
  assert.equal(meta.album, null);
  assert.equal(meta.year, null);
});

test("null ID3 fields are ignored, not stringified", () => {
  const resolved = resolveTrackMetadata({
    filename: "Мот - Не Бруклин.mp3",
    id3Artist: null,
    id3Title: null,
  });
  assert.equal(resolved.artist, "Мот");
  assert.equal(resolved.title, "Не Бруклин");
});

// ---------------------------------------------------------------------------
// simplifySearchTitle: the query variant that LRCLIB actually indexes
// ---------------------------------------------------------------------------

test("feat. and guest brackets are removed for the search query", () => {
  assert.equal(simplifySearchTitle("Не Бруклин (feat. Lyriq)"), "Не Бруклин");
  assert.equal(simplifySearchTitle("Song (ft. Somebody)"), "Song");
  assert.equal(simplifySearchTitle("Song (with Others)"), "Song");
});

test("the simplified title keeps everything that is not a guest marker", () => {
  assert.equal(simplifySearchTitle("Не Бруклин"), "Не Бруклин");
  assert.equal(simplifySearchTitle("Stay (Live)"), "Stay (Live)");
});

test("a title that is only a guest marker keeps its original text", () => {
  assert.equal(simplifySearchTitle("(feat. X)"), "(feat. X)");
});

test("P4.2 resolution: tags win, filename only fills gaps, nothing invented", () => {
  const tagged = resolveTrackMetadata({
    filename: "Wrong Name.mp3",
    id3Artist: "Real Artist",
    id3Title: "Real Title (feat. X)",
    id3Album: "Real Album",
    id3AlbumArtist: "Album Artist",
    id3Year: 2021,
    id3Genre: "Synthwave",
    id3TrackNumber: 3,
    id3DiscNumber: 1,
    id3DurationMs: 123456,
  });
  assert.equal(tagged.artist, "Real Artist");
  assert.equal(tagged.title, "Real Title (feat. X)"); // feat. preserved
  assert.equal(tagged.album, "Real Album");
  assert.equal(tagged.albumArtist, "Album Artist"); // not confused with artist
  assert.equal(tagged.year, 2021);
  assert.equal(tagged.genre, "Synthwave");
  assert.equal(tagged.trackNumber, 3);
  assert.equal(tagged.durationMs, 123456);
});

test("P4.2 resolution: partial tags keep filename fallback for the gaps", () => {
  const partial = resolveTrackMetadata({
    filename: "Мот - Не Бруклин.mp3",
    id3Title: "Не Бруклин",
    id3Artist: null,
    id3Album: null,
  });
  assert.equal(partial.title, "Не Бруклин"); // tag wins over filename title
  assert.equal(partial.artist, "Мот"); // filename fills the missing artist
  assert.equal(partial.artistSource, "filename");
  assert.equal(partial.album, null); // never invented
  assert.equal(partial.albumArtist, null);
  assert.equal(partial.year, null);
});

test("P4.2 resolution: junk numeric tags become null", () => {
  const junk = resolveTrackMetadata({
    filename: "song.mp3",
    id3Year: 0,
    id3TrackNumber: -5,
    id3DurationMs: Number.NaN,
    id3DiscNumber: 1.7,
  });
  assert.equal(junk.year, null);
  assert.equal(junk.trackNumber, null);
  assert.equal(junk.durationMs, null);
  assert.equal(junk.discNumber, 1); // positive ints are kept (Math.trunc)
});

test("P4.2 resolution: album artist never falls back to artist", () => {
  const noAlbumArtist = resolveTrackMetadata({
    filename: "A - B.mp3",
    id3Artist: "A",
    id3AlbumArtist: null,
  });
  assert.equal(noAlbumArtist.albumArtist, null);
});
