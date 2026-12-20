// Player Core P3.0 — playlist model tests (pure, deterministic env).

import assert from "node:assert/strict";
import { test } from "node:test";
import {
  addTrackToPlaylist,
  createPlaylist,
  createPlaylist as createPl,
  deletePlaylist,
  emptyPlaylistsDocument,
  moveEntry,
  PLAYLISTS_SCHEMA_VERSION,
  removeEntry,
  renamePlaylist,
  resolvePlaylistEntries,
  sortPlaylists,
  validatePlaylistDescription,
  validatePlaylistName,
} from "../../src/player/playlists.ts";

function makeEnv() {
  let counter = 0;
  let clock = 1000;
  return {
    nowMs: () => (clock += 10),
    makeId: () => {
      counter += 1;
      return counter <= 100 ? `id-${counter}` : `pl-id-${counter}`;
    },
    ids: { get count() { return counter; } },
  };
}

function libraryMap() {
  const map = new Map();
  for (const name of ["a", "b", "c"]) {
    map.set(`track-${name}`, {
      path: `/m/${name}.mp3`,
      title: name.toUpperCase(),
      artist: "ARTIST",
      durationMs: 180000,
    });
  }
  return map;
}

test("create validates the name (trim, reject empty)", () => {
  const env = makeEnv();
  const empty = emptyPlaylistsDocument();
  const bad = createPlaylist(empty, "   ", null, env);
  assert.equal(bad.playlist, null);
  assert.ok(bad.error);
  const good = createPlaylist(empty, "  My Mix  ", null, env);
  assert.equal(good.playlist.name, "My Mix");
  assert.equal(good.state.playlists.length, 1);
});

test("create produces stable unique ids and timestamps", () => {
  const env = makeEnv();
  const { state } = createPlaylist(emptyPlaylistsDocument(), "Mix", null, env);
  const pl = state.playlists[0];
  assert.equal(pl.id, "id-1");
  assert.equal(pl.createdAtMs, 1010);
  assert.equal(pl.updatedAtMs, 1010);
  assert.deepEqual(pl.entries, []);
});

test("add track appends entries; duplicates are separate entries", () => {
  const env = makeEnv();
  let doc = emptyPlaylistsDocument();
  doc = createPlaylist(doc, "Mix", null, env).state;
  doc = addTrackToPlaylist(doc, "id-1", "track-a", env).state;
  doc = addTrackToPlaylist(doc, "id-1", "track-a", env).state;
  doc = addTrackToPlaylist(doc, "id-1", "track-b", env).state;
  const pl = doc.playlists[0];
  assert.equal(pl.entries.length, 3);
  assert.equal(pl.entries[0].trackId, "track-a");
  assert.notEqual(pl.entries[0].entryId, pl.entries[1].entryId);
  assert.equal(pl.entries[2].trackId, "track-b");
});

test("remove targets the entry, not the track id", () => {
  const env = makeEnv();
  let doc = emptyPlaylistsDocument();
  doc = createPlaylist(doc, "Mix", null, env).state;
  doc = addTrackToPlaylist(doc, "id-1", "track-a", env).state;
  doc = addTrackToPlaylist(doc, "id-1", "track-a", env).state;
  doc = removeEntry(doc, "id-1", "id-2", env);
  const pl = doc.playlists[0];
  assert.equal(pl.entries.length, 1);
  assert.equal(pl.entries[0].entryId, "id-3"); // the OTHER duplicate stays
  assert.equal(pl.entries[0].trackId, "track-a");
});

test("move reorders entries ±1 and never crosses bounds", () => {
  const env = makeEnv();
  let doc = emptyPlaylistsDocument();
  doc = createPlaylist(doc, "Mix", null, env).state;
  for (const t of ["track-a", "track-b", "track-c"]) {
    doc = addTrackToPlaylist(doc, "id-1", t, env).state;
  }
  doc = moveEntry(doc, "id-1", "id-4", -1, env); // c before b
  assert.deepEqual(
    doc.playlists[0].entries.map((e) => e.trackId),
    ["track-a", "track-c", "track-b"],
  );
  const unchanged = moveEntry(doc, "id-1", "id-2", -1, env); // already first
  assert.equal(unchanged, doc);
});

test("rename updates name/description and updatedAt, keeps the id", () => {
  const env = makeEnv();
  let doc = emptyPlaylistsDocument();
  doc = createPlaylist(doc, "Mix", "desc", env).state;
  const renamed = renamePlaylist(doc, "id-1", "New Name", "new desc", env);
  const pl = renamed.state.playlists[0];
  assert.equal(pl.id, "id-1");
  assert.equal(pl.name, "New Name");
  assert.equal(pl.description, "new desc");
  assert.ok(pl.updatedAtMs > pl.createdAtMs);
  const missing = renamePlaylist(doc, "nope", "X", null, env);
  assert.ok(missing.error);
});

test("delete removes only the playlist", () => {
  const env = makeEnv();
  let doc = emptyPlaylistsDocument();
  doc = createPlaylist(doc, "One", null, env).state;
  doc = createPlaylist(doc, "Two", null, env).state;
  doc = deletePlaylist(doc, "id-1");
  assert.equal(doc.playlists.length, 1);
  assert.equal(doc.playlists[0].name, "Two");
  assert.equal(deletePlaylist(doc, "nope"), doc); // no-op same instance
});

test("missing library tracks do not crash and stay referenced", () => {
  const env = makeEnv();
  let doc = emptyPlaylistsDocument();
  doc = createPlaylist(doc, "Mix", null, env).state;
  doc = addTrackToPlaylist(doc, "id-1", "track-a", env).state;
  doc = addTrackToPlaylist(doc, "id-1", "track-ghost", env).state;
  const resolved = resolvePlaylistEntries(doc.playlists[0], libraryMap());
  assert.equal(resolved[0].track.title, "A");
  assert.equal(resolved[1].track, null); // missing, still referenced
  assert.equal(resolved[1].trackId, "track-ghost");
});

test("description validation trims and bounds", () => {
  assert.equal(validatePlaylistDescription("  hi  "), "hi");
  assert.equal(validatePlaylistDescription("   "), null);
  const long = "x".repeat(600);
  assert.equal(validatePlaylistDescription(long).length, 500);
  const longName = "y".repeat(300);
  assert.equal(validatePlaylistName(longName).length, 120);
});

test("sorting by name / recent / created is stable and non-mutating", () => {
  const env = makeEnv();
  let doc = emptyPlaylistsDocument();
  doc = createPlaylist(doc, "Zed", null, env).state;
  doc = createPlaylist(doc, "Alpha", null, env).state;
  doc = createPlaylist(doc, "Mid", null, env).state;
  const byName = sortPlaylists(doc.playlists, "name").map((p) => p.name);
  assert.deepEqual(byName, ["Alpha", "Mid", "Zed"]);
  const byRecent = sortPlaylists(doc.playlists, "recent").map((p) => p.name);
  assert.deepEqual(byRecent, ["Mid", "Alpha", "Zed"]); // newest first
  const byCreated = sortPlaylists(doc.playlists, "created").map((p) => p.name);
  assert.deepEqual(byCreated, ["Zed", "Alpha", "Mid"]);
  assert.equal(doc.playlists.length, 3); // source untouched
});

test("schema version constant matches the persistence contract", () => {
  assert.equal(PLAYLISTS_SCHEMA_VERSION, 1);
  assert.equal(emptyPlaylistsDocument().schemaVersion, 1);
});
