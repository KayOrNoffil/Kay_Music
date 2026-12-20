import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { beforeEach, test } from "node:test";
import { fileURLToPath } from "node:url";
import { rolldown } from "rolldown";
import { installStorage, jsonResponse, MemoryStorage } from "./test-helpers.mjs";
import {
  CACHE_STORAGE_KEY,
  generateCacheKey,
} from "../../src/lyrics/lyrics-cache.ts";

const root = path.resolve(fileURLToPath(new URL("../..", import.meta.url)));
const entryDir = mkdtempSync(path.join(root, ".lyrics-client-sync-test-"));
const entryPath = path.join(entryDir, "entry.ts");
writeFileSync(
  entryPath,
  [
    `export { performLyricsLookup } from ${JSON.stringify(path.join(root, "src/lyrics/lyrics-lookup.service.ts"))};`,
    `export { LRCLIBClient } from ${JSON.stringify(path.join(root, "src/lyrics/lrclib-client.ts"))};`,
  ].join("\n"),
);

let output;
try {
  const bundle = await rolldown({ input: entryPath, logLevel: "silent" });
  ({ output } = await bundle.generate({ format: "esm" }));
  await bundle.close();
} finally {
  rmSync(entryDir, { recursive: true, force: true });
}

assert.equal(output.length, 1, "expected a self-contained bundle");
const dataUrl = `data:text/javascript;base64,${Buffer.from(output[0].code).toString("base64")}`;
const { performLyricsLookup, LRCLIBClient } = await import(dataUrl);

let storage;
let fetchCalls;
let responses;

const makeClient = () => new LRCLIBClient({ rateLimitIntervalMs: 0 });

const readCachedData = (trackName) => {
  const raw = storage.getItem(CACHE_STORAGE_KEY);
  if (!raw) return undefined;
  return JSON.parse(raw)[generateCacheKey({ trackName })]?.data;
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

test("mapping preserves API plain lyrics and finite synced lines", async () => {
  responses.push({
    track_name: "Synthetic Song",
    artist_name: "Test Artist",
    album_name: "Synthetic Album",
    duration: 180,
    plainLyrics: "Synthetic plain words",
    syncedLyrics: [
      "[00:00.00]Synthetic one",
      "[00:01.25]Synthetic two",
      "[00:01.25]Synthetic two",
      "[00:03.00]Synthetic three",
    ].join("\n"),
    instrumental: false,
    hasWordSync: true,
    lyricsfile: { lines: [] },
  });

  const result = await makeClient().lookup({
    trackName: "Synthetic Song",
    artistName: "Test Artist",
    albumName: "Synthetic Album",
    durationMs: 180000,
  });

  assert.equal(result.status, "found");
  assert.equal(result.data.plain, "Synthetic plain words");
  assert.deepEqual(
    result.data.lines.map((line) => [line.text, line.startTime, line.endTime]),
    [
      ["Synthetic one", 0, 1.25],
      ["Synthetic two", 1.25, 3],
      ["Synthetic three", 3, undefined],
    ],
  );
  for (const line of result.data.lines) {
    assert.equal(Number.isFinite(line.startTime), true);
    if (line.endTime !== undefined) assert.equal(Number.isFinite(line.endTime), true);
  }
  assert.equal(result.data.hasWordSync, false);
  assert.equal(result.data.lyricsfile, undefined);
});

test("mapping derives plain lyrics when only synced lyrics are available", async () => {
  responses.push({
    track_name: "Synced Only",
    artist_name: "Test Artist",
    plainLyrics: "",
    syncedLyrics: "[00:00.00]Synthetic alpha\n[00:02.50]Synthetic beta",
    instrumental: false,
    duration: 60,
  });

  const result = await makeClient().lookup({
    trackName: "Synced Only",
    artistName: "Test Artist",
  });

  assert.equal(result.status, "found");
  assert.equal(result.data.plain, "Synthetic alpha\nSynthetic beta");
  assert.deepEqual(
    result.data.lines.map((line) => [line.text, line.startTime]),
    [
      ["Synthetic alpha", 0],
      ["Synthetic beta", 2.5],
    ],
  );
});

test("mapping falls back to plain lyrics when synced content has no timestamps", async () => {
  responses.push({
    track_name: "Untimed Sync",
    artist_name: "Test Artist",
    plainLyrics: "Synthetic fallback plain",
    syncedLyrics: "synthetic text without timestamps",
    instrumental: false,
    duration: 60,
  });

  const result = await makeClient().lookup({
    trackName: "Untimed Sync",
    artistName: "Test Artist",
  });

  assert.equal(result.status, "found");
  assert.equal(result.data.plain, "Synthetic fallback plain");
  assert.equal(result.data.lines.length, 0);
  assert.equal(result.data.hasWordSync, false);
});

test("lookup service caches synced lines and serves them without a second request", async () => {
  const trackName = "Synthetic Cache Song";
  responses.push([
    {
      track_name: trackName,
      artist_name: "Test Artist",
      plainLyrics: "",
      syncedLyrics: "[00:00.00]Synthetic cache line\n[00:05.00]Synthetic cache next",
      instrumental: false,
      duration: 120,
    },
  ]);

  const first = await performLyricsLookup(makeClient(), trackName, undefined);
  assert.equal(first.status, "success");
  assert.equal(fetchCalls.length, 1);

  const cached = readCachedData(trackName);
  assert.deepEqual(
    cached.lines.map((line) => [line.text, line.startTime]),
    [
      ["Synthetic cache line", 0],
      ["Synthetic cache next", 5],
    ],
  );

  const second = await performLyricsLookup(makeClient(), trackName, undefined);
  assert.equal(second.status, "cached");
  assert.equal(fetchCalls.length, 1);
});
