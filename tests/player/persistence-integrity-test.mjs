// Batch 3 — Playlists corruption protection / recovery regression tests.
// Models the real invoke contract (PlaylistsLoadResponse + playlists_set).

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { createPlaylistsController } from "../../src/player/playlist-controller.ts";
import { isPlaylistsDocument } from "../../src/player/playlists.ts";

function sampleDocument() {
  return {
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
  };
}

function makeHarness(overrides = {}) {
  const saved = [];
  const errors = [];
  const notices = [];
  const stateChanges = [];
  const loadStates = [];
  let loadResponse = overrides.loadResponse ?? {
    status: "empty",
    document: { schemaVersion: 1, playlists: [] },
  };
  let getError = overrides.getError ?? null;
  let saveError = overrides.saveError ?? null;
  let resetResponse = overrides.resetResponse ?? {
    backupPath: "/app/playlists.corrupt-1.json",
    document: { schemaVersion: 1, playlists: [] },
  };
  let resetError = overrides.resetError ?? null;
  const calls = [];

  const controller = createPlaylistsController({
    invoke: async (command, args) => {
      calls.push({ command, args });
      if (command === "playlists_get") {
        if (getError) {
          const error = getError;
          getError = null; // one-shot IPC error by default
          throw error;
        }
        return loadResponse;
      }
      if (command === "playlists_set") {
        if (saveError) {
          const error = saveError;
          saveError = null;
          throw error;
        }
        saved.push(args.document);
        return null;
      }
      if (command === "playlists_reset_corrupted") {
        if (resetError) {
          const error = resetError;
          resetError = null;
          throw error;
        }
        return resetResponse;
      }
      throw new Error(`unexpected command ${command}`);
    },
    onStateChange: (state) => stateChanges.push(state),
    onLoadStateChange: (state) => loadStates.push(state),
    onNotice: (message) => notices.push(message),
    onError: (message) => errors.push(message),
  });

  return {
    controller,
    saved,
    errors,
    notices,
    calls,
    loadStates,
    setLoadResponse: (value) => {
      loadResponse = value;
    },
    setSaveError: (value) => {
      saveError = value;
    },
    setGetError: (value) => {
      getError = value;
    },
  };
}

test("1. corrupted JSON response is not converted into an empty writable list", async () => {
  const h = makeHarness({
    loadResponse: {
      status: "corrupted",
      document: null,
      error: "corrupted playlists file: expected value",
      path: "/app/playlists.json",
    },
  });
  await h.controller.load();
  assert.equal(h.controller.getLoadState(), "corrupted");
  assert.equal(h.controller.getState().playlists.length, 0);
  assert.ok(h.errors.some((e) => e.includes("corrupted")));
  const created = await h.controller.create("New", null);
  assert.equal(created, null);
  assert.equal(h.saved.length, 0);
  assert.equal(h.calls.filter((c) => c.command === "playlists_set").length, 0);
});

test("2. after a read error all mutations are blocked (no playlists_set)", async () => {
  const h = makeHarness({
    loadResponse: { status: "corrupted", error: "bad json" },
  });
  await h.controller.load();
  const id = "whatever";
  assert.equal(await h.controller.create("X", null), null);
  assert.equal(await h.controller.rename(id, "Y", null), false);
  await h.controller.remove(id);
  await h.controller.addTrack(id, "track-a");
  h.controller.removeEntryFrom(id, "entry");
  h.controller.moveEntryIn(id, "entry", 1);
  assert.equal(h.saved.length, 0);
  assert.equal(h.controller.getLoadState(), "corrupted");
});

test("3. temporary IPC read error does not lose data and can recover on reload", async () => {
  const h = makeHarness({
    getError: new Error("ipc temporarily unavailable"),
    loadResponse: { status: "loaded", document: sampleDocument() },
  });
  await h.controller.load();
  assert.equal(h.controller.getLoadState(), "error");
  assert.ok(h.errors.some((e) => e.includes("temporarily unavailable")));
  // Mutations are blocked during the temporary failure.
  assert.equal(await h.controller.create("Blocked", null), null);
  assert.equal(h.saved.length, 0);
  // The next successful read restores the real document intact.
  await h.controller.load();
  assert.equal(h.controller.getLoadState(), "loaded");
  assert.equal(h.controller.getState().playlists.length, 1);
  assert.equal(h.controller.getState().playlists[0].name, "Evening");
  assert.equal(h.saved.length, 0);
});

test("4. wrong schemaVersion is corruption and blocks writes", async () => {
  const h = makeHarness({
    loadResponse: { status: "loaded", document: { schemaVersion: 99, playlists: [] } },
  });
  await h.controller.load();
  assert.equal(h.controller.getLoadState(), "corrupted");
  assert.equal(await h.controller.create("Blocked", null), null);
  assert.equal(h.saved.length, 0);
  assert.equal(isPlaylistsDocument({ schemaVersion: 99, playlists: [] }), false);
});

test("5. invalid document structure is never overwritten", async () => {
  const h = makeHarness({
    loadResponse: {
      status: "loaded",
      document: { schemaVersion: 1, playlists: [{ id: "p", name: "n" }] },
    },
  });
  await h.controller.load();
  assert.equal(h.controller.getLoadState(), "corrupted");
  assert.equal(await h.controller.create("Blocked", null), null);
  assert.equal(h.saved.length, 0);
});

test("6. valid empty and missing are distinct from corruption", async () => {
  const empty = makeHarness({
    loadResponse: { status: "empty", document: { schemaVersion: 1, playlists: [] } },
  });
  await empty.controller.load();
  assert.equal(empty.controller.getLoadState(), "empty");
  const created = await empty.controller.create("First", null);
  assert.ok(created);
  assert.equal(empty.saved.length, 1);
  assert.equal(empty.saved[0].playlists.length, 1);

  const missing = makeHarness({
    loadResponse: { status: "missing", document: { schemaVersion: 1, playlists: [] } },
  });
  await missing.controller.load();
  assert.equal(missing.controller.getLoadState(), "missing");
  const first = await missing.controller.create("Brand New", null);
  assert.ok(first);
  assert.equal(missing.saved.length, 1);
  assert.equal(missing.controller.getLoadState(), "loaded");

  const corrupt = makeHarness({
    loadResponse: { status: "corrupted", error: "bad json" },
  });
  await corrupt.controller.load();
  assert.equal(corrupt.controller.getLoadState(), "corrupted");
  assert.equal(await corrupt.controller.create("Nope", null), null);
  assert.equal(corrupt.saved.length, 0);
});

test("7. a new document is only created after confirmed missing/empty load", async () => {
  const h = makeHarness({ getError: new Error("ipc down") });
  await h.controller.load();
  assert.equal(await h.controller.create("Nope", null), null);
  assert.equal(h.saved.length, 0);
  h.setLoadResponse({ status: "missing", document: { schemaVersion: 1, playlists: [] } });
  await h.controller.load();
  const created = await h.controller.create("Now", null);
  assert.ok(created);
  assert.equal(h.saved.length, 1);
});

test("8. explicit recovery calls backend reset and does not run automatically", async () => {
  const h = makeHarness({
    loadResponse: { status: "corrupted", error: "bad json" },
    resetResponse: {
      backupPath: "/app/playlists.corrupt-123.json",
      document: { schemaVersion: 1, playlists: [] },
    },
  });
  await h.controller.load();
  assert.equal(h.controller.getLoadState(), "corrupted");
  // No reset/save happens automatically on load or blocked mutation.
  assert.equal(h.calls.filter((c) => c.command === "playlists_reset_corrupted").length, 0);
  assert.equal(await h.controller.create("Blocked", null), null);
  assert.equal(h.calls.filter((c) => c.command === "playlists_reset_corrupted").length, 0);

  const ok = await h.controller.resetCorrupted();
  assert.equal(ok, true);
  assert.equal(h.controller.getLoadState(), "empty");
  assert.ok(h.calls.some((c) => c.command === "playlists_reset_corrupted"));
  assert.ok(h.notices.some((n) => n.includes("playlists.corrupt-123.json")));
  // Recovery failure leaves corrupted state and allows no writes.
  const failed = makeHarness({
    loadResponse: { status: "corrupted", error: "bad json" },
    resetError: new Error("backup verification failed"),
  });
  await failed.controller.load();
  assert.equal(await failed.controller.resetCorrupted(), false);
  assert.equal(failed.controller.getLoadState(), "corrupted");
  assert.equal(failed.saved.length, 0);
});

test("9. write failure rolls back to previous correct state and reports error", async () => {
  const h = makeHarness({
    loadResponse: { status: "loaded", document: sampleDocument() },
  });
  await h.controller.load();
  const original = h.controller.getState();
  assert.equal(original.playlists[0].name, "Evening");
  h.setSaveError(new Error("disk full"));
  const renamed = await h.controller.rename("pl-1", "Should Fail", null);
  assert.equal(renamed, false);
  assert.ok(h.errors.some((e) => e.includes("disk full")));
  // Frontend rolled back; disk was never updated.
  assert.equal(h.controller.getState().playlists[0].name, "Evening");
  assert.equal(h.saved.length, 0);

  // Also verify create is not reported as successful when persistence fails.
  h.setSaveError(new Error("disk full again"));
  assert.equal(await h.controller.create("Failure", null), null);
  assert.equal(h.controller.getState().playlists.length, 1);
});

test("10. rapid mutations are serialized and persisted without losing the latest state", async () => {
  const h = makeHarness({
    loadResponse: { status: "empty", document: { schemaVersion: 1, playlists: [] } },
  });
  await h.controller.load();
  const a = await h.controller.create("One", null);
  const b = await h.controller.create("Two", null);
  await h.controller.addTrack(a.id, "track-a");
  await h.controller.addTrack(b.id, "track-b");
  const last = h.saved[h.saved.length - 1];
  assert.equal(last.playlists.length, 2);
  assert.equal(last.playlists.find((p) => p.id === a.id).entries.length, 1);
  assert.equal(last.playlists.find((p) => p.id === b.id).entries.length, 1);
  assert.equal(h.errors.length, 0);
});

test("11. no dangerous full-document library_set writes remain in the app", () => {
  const appSource = readFileSync(new URL("../../src/App.tsx", import.meta.url), "utf8");
  const libSource = readFileSync(
    new URL("../../src-tauri/src/lib.rs", import.meta.url),
    "utf8",
  );
  assert.equal(/invoke[^\n]*library_set(?![_a-zA-Z])/.test(appSource), false);
  assert.equal(/fn library_set\s*\(/.test(libSource), false);
  assert.match(libSource, /fn library_set_track_duration\(/);
  assert.match(libSource, /with_library_lock/);
});
