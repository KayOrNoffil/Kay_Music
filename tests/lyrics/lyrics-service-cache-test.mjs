import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { beforeEach, test } from "node:test";
import { fileURLToPath } from "node:url";
import { rolldown } from "rolldown";
import { installStorage, jsonResponse, MemoryStorage } from "./test-helpers.mjs";
import {
  generateCacheKey,
  CACHE_STORAGE_KEY,
  LEGACY_CACHE_STORAGE_KEY,
  CACHE_SCHEMA_VERSION,
} from "../../src/lyrics/lyrics-cache.ts";

const root = path.resolve(fileURLToPath(new URL("../..", import.meta.url)));
const entryDir = mkdtempSync(path.join(tmpdir(), "kay-lyrics-test-"));
const entryPath = path.join(entryDir, "entry.ts");
writeFileSync(
  entryPath,
  [
    `export { performLyricsLookup } from ${JSON.stringify(path.join(root, "src/lyrics/lyrics-lookup.service.ts"))};`,
    `export { LRCLIBClient } from ${JSON.stringify(path.join(root, "src/lyrics/lrclib-client.ts"))};`,
  ].join("\n"),
);

const bundle = await rolldown({ input: entryPath, logLevel: "silent" });
const { output } = await bundle.generate({ format: "esm" });
await bundle.close();
rmSync(entryDir, { recursive: true, force: true });
assert.equal(output.length, 1, "expected a self-contained bundle");
const dataUrl = `data:text/javascript;base64,${Buffer.from(output[0].code).toString("base64")}`;
const { performLyricsLookup, LRCLIBClient } = await import(dataUrl);

let storage;
let fetchCalls;
let responses;

const makeClient = () => new LRCLIBClient({ rateLimitIntervalMs: 0 });

const readV2 = () => {
  const raw = storage.getItem(CACHE_STORAGE_KEY);
  return raw ? JSON.parse(raw) : {};
};

beforeEach(() => {
  storage = installStorage(new MemoryStorage());
  fetchCalls = [];
  responses = [];
  globalThis.fetch = async (url) => {
    fetchCalls.push(String(url));
    return jsonResponse(responses.shift());
  };
});

test("poisoned legacy cache entry is bypassed and a real lookup result is cached", async () => {
  const trackName = "Poisoned Track";
  const key = generateCacheKey({ trackName });
  const legacyBlob = JSON.stringify({
    [key]: {
      data: { plain: "", lines: [], instrumental: false },
      expiry: Date.now() + 60 * 60 * 1000,
      source: "LRCLIB",
      syncType: "line-level",
      retrievedAt: Date.now(),
    },
  });
  storage.setItem(LEGACY_CACHE_STORAGE_KEY, legacyBlob);
  responses.push([
    {
      trackName,
      artistName: "Queen",
      plainLyrics: "Recovered real lyrics",
      syncedLyrics: null,
      instrumental: false,
      duration: 210,
    },
  ]);

  const result = await performLyricsLookup(makeClient(), trackName, undefined);

  assert.equal(result.status, "success");
  assert.equal(result.cached, false);
  assert.equal(result.data.plain, "Recovered real lyrics");
  assert.equal(fetchCalls.length, 1);
  assert.match(fetchCalls[0], /^https:\/\/lrclib\.net\/api\/search\?/);
  assert.equal(storage.getItem(LEGACY_CACHE_STORAGE_KEY), legacyBlob);

  const stored = readV2()[key];
  assert.equal(stored.version, CACHE_SCHEMA_VERSION);
  assert.equal(stored.data.plain, "Recovered real lyrics");
});

test("a valid versioned cache entry is served without a network call", async () => {
  const trackName = "Poisoned Track";
  const key = generateCacheKey({ trackName });
  storage.setItem(
    CACHE_STORAGE_KEY,
    JSON.stringify({
      [key]: {
        data: { plain: "Cached after recovery", lines: [], instrumental: false },
        expiry: Date.now() + 60 * 60 * 1000,
        source: "LRCLIB",
        syncType: "line-level",
        retrievedAt: Date.now(),
        // Current schema version: a literal here rots every time the cache
        // schema changes (K2.8.1 bumped it to carry word timings).
        version: CACHE_SCHEMA_VERSION,
      },
    }),
  );

  const result = await performLyricsLookup(makeClient(), trackName, undefined);

  assert.equal(result.status, "cached");
  assert.equal(result.cached, true);
  assert.equal(result.data.plain, "Cached after recovery");
  assert.equal(fetchCalls.length, 0);
});

test("an empty LRCLIB result is reported as not_found and never cached", async () => {
  const trackName = "Empty Track";
  const key = generateCacheKey({ trackName });
  responses.push([
    {
      trackName,
      artistName: "Someone",
      plainLyrics: "",
      syncedLyrics: null,
      instrumental: false,
      duration: 100,
    },
  ]);

  const result = await performLyricsLookup(makeClient(), trackName, undefined);

  assert.equal(result.status, "not_found");
  assert.equal(fetchCalls.length, 1);
  assert.equal(readV2()[key], undefined);
});

test("an instrumental result is successful but never cached as lyrics", async () => {
  const trackName = "Instrumental Track";
  const key = generateCacheKey({ trackName });
  responses.push([
    {
      trackName,
      artistName: "Someone",
      plainLyrics: "",
      syncedLyrics: null,
      instrumental: true,
      duration: 100,
    },
  ]);

  const result = await performLyricsLookup(makeClient(), trackName, undefined);

  assert.equal(result.status, "success");
  assert.equal(result.data.instrumental, true);
  assert.equal(fetchCalls.length, 1);
  assert.equal(readV2()[key], undefined);
});
