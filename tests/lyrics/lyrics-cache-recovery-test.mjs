import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { installStorage, MemoryStorage } from "./test-helpers.mjs";
import {
  addCacheEntry,
  clearAllCache,
  generateCacheKey,
  getCacheEntry,
  getAllCacheEntries,
  hasUsableLyricsContent,
  isStale,
  MAX_CACHE_ENTRIES,
  CACHE_SCHEMA_VERSION,
  CACHE_STORAGE_KEY,
  LEGACY_CACHE_STORAGE_KEY,
} from "../../src/lyrics/lyrics-cache.ts";

let storage;

beforeEach(() => {
  storage = installStorage(new MemoryStorage());
});

const FUTURE = () => Date.now() + 60 * 60 * 1000;

test("poisoned legacy entry (empty plain/lines) is never returned as a cache hit", () => {
  const trackName = "Poisoned Track";
  const key = generateCacheKey({ trackName });
  const legacyBlob = JSON.stringify({
    [key]: {
      data: { plain: "", lines: [], instrumental: false },
      expiry: FUTURE(),
      source: "LRCLIB",
      syncType: "line-level",
      retrievedAt: Date.now(),
    },
  });
  storage.setItem(LEGACY_CACHE_STORAGE_KEY, legacyBlob);

  assert.equal(getCacheEntry(key), null);
  assert.equal(storage.getItem(LEGACY_CACHE_STORAGE_KEY), legacyBlob);
  assert.equal(storage.getItem(CACHE_STORAGE_KEY), null);
});

test("valid legacy entry with real lyrics is migrated and readable", () => {
  const trackName = "Legacy Song";
  const key = generateCacheKey({ trackName });
  const data = { plain: "Legacy lyrics line", lines: [], instrumental: false };
  storage.setItem(
    LEGACY_CACHE_STORAGE_KEY,
    JSON.stringify({
      [key]: {
        data,
        expiry: FUTURE(),
        source: "LRCLIB",
        syncType: "line-level",
        retrievedAt: Date.now(),
      },
    }),
  );

  const entry = getCacheEntry(key);
  assert.equal(entry?.data.plain, "Legacy lyrics line");

  const migrated = JSON.parse(storage.getItem(CACHE_STORAGE_KEY));
  assert.equal(migrated[key].version, CACHE_SCHEMA_VERSION);
  assert.equal(migrated[key].data.plain, "Legacy lyrics line");
});

test("empty or instrumental-only payloads are refused by addCacheEntry", () => {
  const key = generateCacheKey({ trackName: "Empty Song" });

  assert.equal(addCacheEntry(key, { plain: "", lines: [] }, "LRCLIB", "line-level"), false);
  assert.equal(
    addCacheEntry(key, { plain: "   ", lines: [{ text: "  " }] }, "LRCLIB", "line-level"),
    false,
  );
  assert.equal(
    addCacheEntry(key, { plain: "", lines: [], instrumental: true }, "LRCLIB", "line-level"),
    false,
  );
  assert.equal(storage.getItem(CACHE_STORAGE_KEY), null);
});

test("lines-only payload with finite timestamps is usable and cacheable", () => {
  const key = generateCacheKey({ trackName: "Lines Only" });
  const data = {
    plain: "",
    lines: [
      { text: "line one", startTime: 0 },
      { text: "line two", startTime: 1.5 },
    ],
  };

  assert.equal(hasUsableLyricsContent(data), true);
  assert.equal(addCacheEntry(key, data, "LRCLIB", "line-level"), true);
  assert.deepEqual(getCacheEntry(key)?.data.lines.map((line) => line.text), ["line one", "line two"]);
});

test("timed lines with missing or invalid start times are not usable without plain text", () => {
  assert.equal(hasUsableLyricsContent({ plain: "", lines: [{ text: "no time" }] }), false);
  assert.equal(
    hasUsableLyricsContent({ plain: "", lines: [{ text: "nan", startTime: Number.NaN }] }),
    false,
  );
  assert.equal(
    hasUsableLyricsContent({ plain: "", lines: [{ text: "infinite", startTime: Number.POSITIVE_INFINITY }] }),
    false,
  );
  assert.equal(
    hasUsableLyricsContent({ plain: "", lines: [{ text: "negative", startTime: -1 }] }),
    false,
  );
  assert.equal(
    hasUsableLyricsContent({ plain: "plain fallback", lines: [{ text: "invalid", startTime: Number.NaN }] }),
    true,
  );
});

test("expired entries are rejected and removed", () => {
  const key = generateCacheKey({ trackName: "Expired Song" });
  addCacheEntry(key, { plain: "Old lyrics", lines: [] }, "LRCLIB", "line-level");

  const stored = JSON.parse(storage.getItem(CACHE_STORAGE_KEY));
  stored[key].expiry = Date.now() - 1000;
  storage.setItem(CACHE_STORAGE_KEY, JSON.stringify(stored));

  assert.equal(getCacheEntry(key), null);
  assert.equal(getAllCacheEntries().has(key), false);
});

test("isStale uses an absolute expiry timestamp", () => {
  assert.equal(isStale({ expiry: Date.now() + 1000 }), false);
  assert.equal(isStale({ expiry: Date.now() - 1000 }), true);
  assert.equal(isStale({ expiry: 0 }), true);
  assert.equal(isStale(null), true);
});

test("cache is capped at MAX_CACHE_ENTRIES", () => {
  for (let i = 0; i < MAX_CACHE_ENTRIES + 5; i += 1) {
    addCacheEntry(
      generateCacheKey({ trackName: `Song ${i}` }),
      { plain: `Lyrics ${i}`, lines: [] },
      "LRCLIB",
      "line-level",
    );
  }
  assert.equal(getAllCacheEntries().size, MAX_CACHE_ENTRIES);
});

test("clearAllCache removes current, legacy and orphaned entries", () => {
  addCacheEntry(generateCacheKey({ trackName: "Current Song" }), { plain: "x" }, "LRCLIB", "line-level");
  storage.setItem(LEGACY_CACHE_STORAGE_KEY, JSON.stringify({ legacy: { data: {} } }));
  storage.setItem("kay_lyrics_orphan", "{}");

  clearAllCache();

  assert.equal(storage.getItem(CACHE_STORAGE_KEY), null);
  assert.equal(storage.getItem(LEGACY_CACHE_STORAGE_KEY), null);
  assert.equal(storage.getItem("kay_lyrics_orphan"), null);
});
