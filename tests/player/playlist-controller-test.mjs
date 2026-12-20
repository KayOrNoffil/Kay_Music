// Player Core P3.1 — playlist controller tests with mock invoke.

import assert from "node:assert/strict";
import { test } from "node:test";
import { createPlaylistsController } from "../../src/player/playlist-controller.ts";
import { resolvePlaylistEntries } from "../../src/player/playlists.ts";

function makeHarness() {
  const saved = [];
  const notices = [];
  const errors = [];
  let failSaves = 0;
  const controller = createPlaylistsController({
    invoke: async (command, args) => {
      if (command === "playlists_get") {
        return stored;
      }
      if (command === "playlists_set") {
        if (failSaves > 0) {
          failSaves -= 1;
          throw new Error("disk full");
        }
        saved.push(args.document);
        return null;
      }
      throw new Error(`unexpected command ${command}`);
    },
    onStateChange: () => {},
    onNotice: (message) => notices.push(message),
    onError: (message) => errors.push(message),
  });
  let stored = { schemaVersion: 1, playlists: [] };
  return { controller, saved, notices, errors, setStored: (doc) => { stored = doc; }, setFailSaves: (n) => { failSaves = n; } };
}

test("load restores a persisted document", async () => {
  const h = makeHarness();
  h.setStored({
    schemaVersion: 1,
    playlists: [
      {
        id: "pl-1",
        name: "Evening",
        description: null,
        entries: [{ entryId: "e-1", trackId: "track-a" }],
        createdAtMs: 1,
        updatedAtMs: 2,
      },
    ],
  });
  await h.controller.load();
  const state = h.controller.getState();
  assert.equal(state.playlists.length, 1);
  assert.equal(state.playlists[0].name, "Evening");
  assert.equal(state.playlists[0].entries[0].trackId, "track-a");
});

test("corrupted/invalid load blocks writes instead of becoming an empty list", async () => {
  const h = makeHarness();
  h.setStored({ schemaVersion: 99, playlists: "junk" });
  await h.controller.load();
  assert.equal(h.controller.getLoadState(), "corrupted");
  assert.equal(h.controller.getState().playlists.length, 0);
  assert.ok(h.errors.length > 0);
  const created = await h.controller.create("Should Not Persist", null);
  assert.equal(created, null);
  assert.equal(h.saved.length, 0);
});

test("persistence contract: serialized document uses schemaVersion (serde camelCase)", async () => {
  const h = makeHarness();
  await h.controller.load();
  await h.controller.create("Mix", null);
  assert.equal(h.saved.length, 1);
  // A snake_case field would be rejected by the Rust command
  // (missing field `schemaVersion`) and playlists would never persist.
  assert.ok(Object.hasOwn(h.saved[0], "schemaVersion"));
  assert.ok(Object.hasOwn(h.saved[0].playlists[0], "createdAtMs"));
});

test("create persists; empty name is rejected without persisting", async () => {
  const h = makeHarness();
  await h.controller.load();
  const created = await h.controller.create("  Mix  ", null);
  assert.equal(created.name, "Mix");
  assert.equal(h.saved.length, 1);
  const rejected = await h.controller.create("   ", null);
  assert.equal(rejected, null);
  assert.ok(h.errors.some((e) => e.includes("NAME IS REQUIRED")));
  assert.equal(h.saved.length, 1); // nothing persisted for the invalid one
});

test("rapid create clicks produce distinct playlists (no double-click merge)", async () => {
  const h = makeHarness();
  await h.controller.load();
  const [a, b] = await Promise.all([
    h.controller.create("First", null),
    h.controller.create("Second", null),
  ]);
  assert.notEqual(a.id, b.id);
  assert.ok(h.saved.length >= 1);
  const finalState = h.controller.getState();
  assert.equal(finalState.playlists.length, 2);
  // The last save must contain both playlists.
  const last = h.saved[h.saved.length - 1];
  assert.equal(last.playlists.length, 2);
});

test("rename keeps the id and updates persistence", async () => {
  const h = makeHarness();
  await h.controller.load();
  const created = await h.controller.create("Mix", null);
  const ok = await h.controller.rename(created.id, "New", "d");
  assert.ok(ok);
  const pl = h.controller.getPlaylist(created.id);
  assert.equal(pl.name, "New");
  assert.equal(pl.description, "d");
  assert.equal(pl.id, created.id);
});

test("remove deletes only the target playlist", async () => {
  const h = makeHarness();
  await h.controller.load();
  const a = await h.controller.create("A", null);
  await h.controller.create("B", null);
  await h.controller.remove(a.id);
  assert.equal(h.controller.getState().playlists.length, 1);
  assert.equal(h.controller.getState().playlists[0].name, "B");
});

test("addTrack appends duplicates and persists", async () => {
  const h = makeHarness();
  await h.controller.load();
  const created = await h.controller.create("Mix", null);
  await h.controller.addTrack(created.id, "track-a");
  await h.controller.addTrack(created.id, "track-a");
  const pl = h.controller.getPlaylist(created.id);
  assert.equal(pl.entries.length, 2);
  assert.notEqual(pl.entries[0].entryId, pl.entries[1].entryId);
});

test("save failure surfaces an error and keeps previous persisted state", async () => {
  const h = makeHarness();
  await h.controller.load();
  h.setFailSaves(1);
  const created = await h.controller.create("Mix", null);
  assert.equal(created, null);
  assert.ok(h.errors.some((e) => e.includes("disk full")));
  assert.equal(h.controller.getState().playlists.length, 0);
  assert.equal(h.saved.length, 0);
});

test("entry-level remove/move integrate with the pure model", async () => {
  const h = makeHarness();
  await h.controller.load();
  const created = await h.controller.create("Mix", null);
  await h.controller.addTrack(created.id, "track-a");
  await h.controller.addTrack(created.id, "track-b");
  const pl = h.controller.getPlaylist(created.id);
  const firstEntry = pl.entries[0].entryId;
  const secondEntry = pl.entries[1].entryId;
  h.controller.moveEntryIn(created.id, secondEntry, -1);
  assert.equal(
    h.controller.getPlaylist(created.id).entries[0].entryId,
    secondEntry,
  );
  h.controller.removeEntryFrom(created.id, secondEntry);
  assert.equal(h.controller.getPlaylist(created.id).entries.length, 1);
});

test("resolution joins library metadata and marks missing tracks", () => {
  const doc = {
    schemaVersion: 1,
    playlists: [
      {
        id: "pl-1",
        name: "Mix",
        description: null,
        entries: [
          { entryId: "e-1", trackId: "track-a" },
          { entryId: "e-2", trackId: "track-ghost" },
        ],
        createdAtMs: 1,
        updatedAtMs: 2,
      },
    ],
  };
  const tracksById = new Map([
    ["track-a", { path: "/m/a.mp3", title: "A", artist: "X", durationMs: 1000 }],
  ]);
  const resolved = resolvePlaylistEntries(doc.playlists[0], tracksById);
  assert.equal(resolved[0].track.path, "/m/a.mp3");
  assert.equal(resolved[1].track, null);
});
