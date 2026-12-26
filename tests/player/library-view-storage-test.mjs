// D6 — Library view preferences (sort + category) persistence tests.

import assert from "node:assert/strict";
import { test } from "node:test";
import {
  LIBRARY_VIEW_STORAGE_KEY,
  defaultLibraryViewPrefs,
  loadLibraryViewPrefs,
  sanitizeLibraryViewPrefs,
  saveLibraryViewPrefs,
} from "../../src/ui/library-view-storage.ts";

function memoryStorage() {
  const data = new Map();
  return {
    data,
    getItem: (key) => (data.has(key) ? data.get(key) : null),
    setItem: (key, value) => data.set(key, String(value)),
  };
}

test("defaults: tracks view sorted by date added, newest first", () => {
  assert.deepEqual(defaultLibraryViewPrefs(), {
    sortKey: "recent",
    sortDirection: "desc",
    mode: "tracks",
  });
  assert.deepEqual(loadLibraryViewPrefs(null), defaultLibraryViewPrefs());
});

test("legacy title-ascending prefs migrate to date-added order preserving mode", () => {
  const storage = memoryStorage();
  storage.setItem(
    "kay_library_view_v1",
    JSON.stringify({ sortKey: "title", sortDirection: "asc", mode: "albums" }),
  );
  assert.deepEqual(loadLibraryViewPrefs(storage), {
    sortKey: "recent",
    sortDirection: "desc",
    mode: "albums",
  });
});

test("persisted preferences round-trip", () => {
  const storage = memoryStorage();
  const prefs = { sortKey: "duration", sortDirection: "desc", mode: "albums" };
  assert.equal(saveLibraryViewPrefs(prefs, storage), true);
  assert.deepEqual(loadLibraryViewPrefs(storage), prefs);
  assert.ok(storage.data.has(LIBRARY_VIEW_STORAGE_KEY));
  const artists = { sortKey: "recent", sortDirection: "asc", mode: "artists" };
  saveLibraryViewPrefs(artists, storage);
  assert.deepEqual(loadLibraryViewPrefs(storage), artists);
});

test("invalid or corrupted values fall back safely per field", () => {
  const storage = memoryStorage();
  storage.setItem(LIBRARY_VIEW_STORAGE_KEY, "{broken json");
  assert.deepEqual(loadLibraryViewPrefs(storage), defaultLibraryViewPrefs());

  assert.deepEqual(
    sanitizeLibraryViewPrefs({ sortKey: "nope", mode: "nope" }),
    defaultLibraryViewPrefs(),
  );
  // Missing direction for a valid key derives the sensible default.
  assert.deepEqual(sanitizeLibraryViewPrefs({ sortKey: "recent" }), {
    sortKey: "recent",
    sortDirection: "desc",
    mode: "tracks",
  });
  assert.deepEqual(
    sanitizeLibraryViewPrefs({ sortKey: "title", sortDirection: "sideways" }),
    { sortKey: "title", sortDirection: "asc", mode: "tracks" },
  );
  assert.deepEqual(sanitizeLibraryViewPrefs("not an object"), defaultLibraryViewPrefs());
});

test("unavailable storage never throws", () => {
  const throwing = {
    getItem() {
      throw new Error("denied");
    },
    setItem() {
      throw new Error("denied");
    },
  };
  assert.deepEqual(loadLibraryViewPrefs(throwing), defaultLibraryViewPrefs());
  assert.equal(
    saveLibraryViewPrefs(defaultLibraryViewPrefs(), throwing),
    false,
  );
});

test("saving sanitizes input before writing", () => {
  const storage = memoryStorage();
  saveLibraryViewPrefs(
    { sortKey: "bad", sortDirection: "bad", mode: "albums" },
    storage,
  );
  assert.deepEqual(loadLibraryViewPrefs(storage), {
    sortKey: "recent",
    sortDirection: "desc",
    mode: "albums",
  });
});
