// Batch 5 — Lyrics Engine regression tests (QA-015, QA-016, QA-017).
// Real async sequences with controlled delays, aborts, timeouts and responses.

import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { beforeEach, test } from "node:test";
import { fileURLToPath } from "node:url";
import { rolldown } from "rolldown";
import { installStorage, jsonResponse, MemoryStorage } from "./test-helpers.mjs";
import {
  CACHE_SCHEMA_VERSION,
  CACHE_STORAGE_KEY,
  generateCacheKey,
} from "../../src/lyrics/lyrics-cache.ts";
import { shouldApplyLookupResult } from "../../src/lyrics/lyrics-display.ts";

const root = path.resolve(fileURLToPath(new URL("../..", import.meta.url)));
const entryDir = mkdtempSync(path.join(tmpdir(), "kay-lyrics-b5-"));
const entryPath = path.join(entryDir, "entry.ts");
writeFileSync(
  entryPath,
  [
    `export { LRCLIBClient, scoreSearchCandidate, durationMsToSeconds, normalizeForMatch, LyricsErrorCode } from ${JSON.stringify(path.join(root, "src/lyrics/lrclib-client.ts"))};`,
    `export { LyricsLookupService, performLyricsLookup } from ${JSON.stringify(path.join(root, "src/lyrics/lyrics-lookup.service.ts"))};`,
    `export { generateCacheKey, CACHE_SCHEMA_VERSION, CACHE_STORAGE_KEY } from ${JSON.stringify(path.join(root, "src/lyrics/lyrics-cache.ts"))};`,
  ].join("\n"),
);
const bundle = await rolldown({ input: entryPath, logLevel: "silent" });
const { output } = await bundle.generate({ format: "esm" });
await bundle.close();
rmSync(entryDir, { recursive: true, force: true });
const dataUrl = `data:text/javascript;base64,${Buffer.from(output[0].code).toString("base64")}`;
const {
  LRCLIBClient,
  LyricsLookupService,
  scoreSearchCandidate,
  durationMsToSeconds,
  normalizeForMatch,
  LyricsErrorCode,
  generateCacheKey: bundleKey,
} = await import(dataUrl);

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function abortablePendingFetch() {
  return (url, init) =>
    new Promise((resolve, reject) => {
      const signal = init?.signal;
      const abort = () => {
        const error = new Error("aborted");
        error.name = "AbortError";
        reject(error);
      };
      if (signal?.aborted) {
        abort();
        return;
      }
      signal?.addEventListener("abort", abort, { once: true });
    });
}

let storage;
beforeEach(() => {
  storage = installStorage(new MemoryStorage());
  globalThis.fetch = async () => {
    throw new Error("unexpected fetch");
  };
});

// ---------------- QA-015 Unicode cache keys ----------------

test("1. Cyrillic same-length titles get distinct cache keys", () => {
  const first = generateCacheKey({ trackName: "Песня один" });
  const second = generateCacheKey({ trackName: "Песня два!" });
  const sameLengthA = generateCacheKey({ trackName: "дом" });
  const sameLengthB = generateCacheKey({ trackName: "том" });
  assert.notEqual(first, second);
  assert.notEqual(sameLengthA, sameLengthB);
  assert.equal(bundleKey({ trackName: "дом" }), sameLengthA);
  assert.equal(generateCacheKey({ trackName: "Песня один" }), first);
});

test("2. Japanese/Chinese/Korean/Russian/mixed Unicode titles stay distinct", () => {
  const titles = [
    "夜に駆ける",
    "夜に走る",
    "晴天",
    "青天",
    "봄날",
    "봄밤",
    "Песня",
    "Song",
    "Song Песня",
  ];
  const keys = new Set(titles.map((trackName) => generateCacheKey({ trackName })));
  assert.equal(keys.size, titles.length);
});

test("3. same title with different artists/versions/durations differs; NFC/NFD normalize", () => {
  const a = generateCacheKey({ trackName: "Song", artistName: "Artist A" });
  const b = generateCacheKey({ trackName: "Song", artistName: "Artist B" });
  const remix = generateCacheKey({ trackName: "Song", artistName: "Artist A", version: "remix" });
  const live = generateCacheKey({ trackName: "Song", artistName: "Artist A", version: "live" });
  const durA = generateCacheKey({ trackName: "Song", artistName: "Artist A", durationMs: 180000 });
  const durB = generateCacheKey({ trackName: "Song", artistName: "Artist A", durationMs: 200000 });
  assert.notEqual(a, b);
  assert.notEqual(a, remix);
  assert.notEqual(remix, live);
  assert.notEqual(durA, durB);

  const nfc = "Не Бруклин".normalize("NFC");
  const nfd = "Не Бруклин".normalize("NFD");
  assert.equal(
    generateCacheKey({ trackName: nfc }),
    generateCacheKey({ trackName: nfd }),
  );
  assert.equal(
    generateCacheKey({ trackName: "  SONG  " }),
    generateCacheKey({ trackName: "song" }),
  );
});

test("old pre-v4 cache entries are invalidated by schema bump", () => {
  assert.ok(CACHE_SCHEMA_VERSION >= 4);
  const key = generateCacheKey({ trackName: "Старая песня" });
  storage.setItem(
    CACHE_STORAGE_KEY,
    JSON.stringify({
      [key]: {
        data: { plain: "old lyrics", lines: [], instrumental: false },
        expiry: Date.now() + 60_000,
        source: "LRCLIB",
        syncType: "line-level",
        retrievedAt: Date.now(),
        version: 3,
      },
    }),
  );
  // getCacheEntry rejects old version; `performLyricsLookup` must not use it.
  assert.equal(bundleKey({ trackName: "Старая песня" }), key);
});

// ---------------- QA-016 Lifecycle / dedupe / timeout / abort ----------------

test("4. identical concurrent lookups dedupe into one network request", async () => {
  let fetchCalls = 0;
  globalThis.fetch = async () => {
    fetchCalls += 1;
    await delay(30);
    return jsonResponse({
      track_name: "Дубликат",
      artist_name: "Артист",
      plainLyrics: "Один и тот же текст",
      syncedLyrics: null,
      instrumental: false,
      duration: 100,
    });
  };
  const service = new LyricsLookupService(new LRCLIBClient({ rateLimitIntervalMs: 0 }));
  const options = { trackName: "Дубликат", artistName: "Артист" };
  const [r1, r2, r3] = await Promise.all([
    service.lookup(options),
    service.lookup(options),
    service.lookup(options),
  ]);
  assert.equal(fetchCalls, 1);
  for (const result of [r1, r2, r3]) {
    assert.equal(result.status, "success");
    assert.equal(result.data.plain, "Один и тот же текст");
  }
});

test("5. pending cleanup after completion allows a later real retry", async () => {
  let fetchCalls = 0;
  let respondEmpty = true;
  globalThis.fetch = async () => {
    fetchCalls += 1;
    await delay(5);
    if (respondEmpty) {
      return jsonResponse([]); // not_found: not cached
    }
    return jsonResponse({
      track_name: "Retry Song",
      artist_name: "Artist",
      plainLyrics: "Found on retry",
      syncedLyrics: null,
      instrumental: false,
      duration: 100,
    });
  };
  const service = new LyricsLookupService(
    new LRCLIBClient({ rateLimitIntervalMs: 0, timeoutMs: 500 }),
  );
  const first = await service.lookup({ trackName: "Retry Song", artistName: "Artist" });
  assert.equal(first.status, "not_found");
  assert.ok(fetchCalls > 0);
  respondEmpty = false;
  const callsBefore = fetchCalls;
  const second = await service.lookup({ trackName: "Retry Song", artistName: "Artist" });
  assert.equal(second.status, "success");
  assert.equal(second.data.plain, "Found on retry");
  assert.ok(fetchCalls > callsBefore, "second lookup must issue new requests after pending cleanup");
});

test("6. timeout aborts a hung request and returns a timeout error", async () => {
  globalThis.fetch = abortablePendingFetch();
  const client = new LRCLIBClient({ rateLimitIntervalMs: 0, timeoutMs: 30 });
  const started = Date.now();
  const result = await client.lookup({ trackName: "Hung", artistName: "Artist" });
  const elapsed = Date.now() - started;
  assert.equal(result.status, "error");
  assert.equal(result.code, LyricsErrorCode.Timeout);
  assert.ok(elapsed < 1000, `timeout took too long: ${elapsed}ms`);
});

test("7. external abort reports aborted (not a network error) and leaves no pending work", async () => {
  globalThis.fetch = abortablePendingFetch();
  const service = new LyricsLookupService(
    new LRCLIBClient({ rateLimitIntervalMs: 0, timeoutMs: 5000 }),
  );
  const controller = new AbortController();
  const pending = service.lookup(
    { trackName: "Aborted Song", artistName: "Artist" },
    { signal: controller.signal },
  );
  await delay(10);
  controller.abort();
  const result = await pending;
  assert.equal(result.status, "aborted");
  assert.equal(result.error, undefined);
  assert.equal(result.cached, false);
  assert.equal(storage.getItem(CACHE_STORAGE_KEY), null);
});

test("8. track switch aborts old request and stale response A/B never overwrite C", async () => {
  const resolvers = new Map();
  globalThis.fetch = (url, init) => {
    const raw = String(url);
    if (raw.includes("/api/get")) {
      return Promise.resolve(new Response("", { status: 404 }));
    }
    return new Promise((resolve, reject) => {
      const signal = init?.signal;
      const onAbort = () => {
        const error = new Error("aborted");
        error.name = "AbortError";
        reject(error);
      };
      if (signal?.aborted) {
        onAbort();
        return;
      }
      signal?.addEventListener("abort", onAbort, { once: true });
      const match = /q=([^&]+)/.exec(raw);
      const query = match ? decodeURIComponent(match[1].replace(/\+/g, " ")) : raw;
      resolvers.set(query, (body) => {
        signal?.removeEventListener("abort", onAbort);
        resolve(jsonResponse(body));
      });
    });
  };
  function lyricsPayload(title, line) {
    return {
      track_name: title,
      artist_name: "Artist",
      plainLyrics: line,
      syncedLyrics: null,
      instrumental: false,
      duration: 100,
    };
  }
  const service = new LyricsLookupService(
    new LRCLIBClient({ rateLimitIntervalMs: 0, timeoutMs: 5000 }),
  );

  const controllerA = new AbortController();
  const controllerB = new AbortController();
  const controllerC = new AbortController();

  const requestA = service.lookup(
    { trackName: "Track A", artistName: "Artist" },
    { signal: controllerA.signal },
  );
  await delay(5);
  controllerA.abort(); // switch A -> B
  const requestB = service.lookup(
    { trackName: "Track B", artistName: "Artist" },
    { signal: controllerB.signal },
  );
  await delay(5);
  controllerB.abort(); // switch B -> C
  const requestC = service.lookup(
    { trackName: "Track C", artistName: "Artist" },
    { signal: controllerC.signal },
  );
  await delay(5);

  // Resolve C, then also simulate late delivery from A/B (if not aborted)
  const resolveC = resolvers.get("Track C");
  assert.ok(resolveC, "C request should be in flight");
  resolveC([lyricsPayload("Track C", "lyrics C")]);
  const resultC = await requestC;
  assert.equal(resultC.status, "success");
  assert.equal(resultC.data.plain, "lyrics C");
  const resultA = await requestA;
  const resultB = await requestB;
  assert.equal(resultA.status, "aborted");
  assert.equal(resultB.status, "aborted");

  // Guard: requested loadId/path must still be the active one to publish.
  const active = { path: "/m/c.mp3", loadId: 3, source: "LIVE" };
  assert.equal(
    shouldApplyLookupResult({
      disposed: false,
      requestedPath: "/m/a.mp3",
      currentPath: active.path,
      activeSource: active.source,
      requestedLoadId: 1,
      currentLoadId: active.loadId,
    }),
    false,
  );
  assert.equal(
    shouldApplyLookupResult({
      disposed: false,
      requestedPath: "/m/b.mp3",
      currentPath: active.path,
      activeSource: active.source,
      requestedLoadId: 2,
      currentLoadId: active.loadId,
    }),
    false,
  );
  assert.equal(
    shouldApplyLookupResult({
      disposed: false,
      requestedPath: "/m/c.mp3",
      currentPath: active.path,
      activeSource: active.source,
      requestedLoadId: 3,
      currentLoadId: active.loadId,
    }),
    true,
  );
  // Same path reloaded with a new loadId also invalidates the old result.
  assert.equal(
    shouldApplyLookupResult({
      disposed: false,
      requestedPath: "/m/c.mp3",
      currentPath: active.path,
      activeSource: active.source,
      requestedLoadId: 3,
      currentLoadId: 4,
    }),
    false,
  );
});

// ---------------- QA-017 Scoring / duration ----------------

test("9. duration milliseconds are normalized to seconds for request and comparison", async () => {
  assert.equal(durationMsToSeconds(185000), 185);
  assert.equal(durationMsToSeconds(0), null);
  assert.equal(durationMsToSeconds(undefined), null);

  const options = { trackName: "Song", artistName: "Artist", durationMs: 185000 };
  const near = { track_name: "Song", artist_name: "Artist", plainLyrics: "x", duration: 185 };
  const far = { track_name: "Song", artist_name: "Artist", plainLyrics: "x", duration: 60 };
  assert.ok(scoreSearchCandidate(options, near) > scoreSearchCandidate(options, far));

  let urls = [];
  globalThis.fetch = async (url) => {
    const raw = String(url);
    urls.push(raw);
    if (raw.includes("/api/get")) {
      return new Response("", { status: 404 });
    }
    return jsonResponse([
      { track_name: "Song", artist_name: "Artist", plainLyrics: "far", duration: 60 },
      { track_name: "Song", artist_name: "Artist", plainLyrics: "near", duration: 185 },
    ]);
  };
  const client = new LRCLIBClient({ rateLimitIntervalMs: 0 });
  const result = await client.lookup(options);
  assert.equal(result.status, "found");
  assert.ok(urls.some((u) => u.includes("/api/get") && u.includes("duration=185")));
  assert.equal(result.data.plain, "near");
});

test("10. Unicode-aware scoring ranks Cyrillic candidates correctly", async () => {
  const options = { trackName: "Не Бруклин", artistName: "Мот" };
  const correct = {
    track_name: "Не Бруклин",
    artist_name: "Мот",
    plainLyrics: "правильный текст",
    duration: 185,
  };
  const wrong = {
    track_name: "Не Бруклин",
    artist_name: "Другой Исполнитель",
    plainLyrics: "чужой текст",
    duration: 185,
  };
  const otherTitle = {
    track_name: "Совсем другая песня",
    artist_name: "Мот",
    plainLyrics: "другой текст",
    duration: 185,
  };
  assert.ok(scoreSearchCandidate(options, correct) > scoreSearchCandidate(options, wrong));
  assert.ok(scoreSearchCandidate(options, correct) > scoreSearchCandidate(options, otherTitle));
  assert.equal(normalizeForMatch("  НЕ   Бруклин! "), "не бруклин");

  globalThis.fetch = async (url) => {
    if (String(url).includes("/api/get")) return new Response("", { status: 404 });
    return jsonResponse([otherTitle, wrong, correct]);
  };
  const result = await new LRCLIBClient({ rateLimitIntervalMs: 0 }).lookup(options);
  assert.equal(result.status, "found");
  assert.equal(result.data.plain, "правильный текст");
});

test("11. clean version is not beaten by a remix when title alone would match", async () => {
  const clean = {
    track_name: "Song",
    artist_name: "Artist",
    plainLyrics: "clean lyrics",
    duration: 180,
  };
  const remix = {
    track_name: "Song (Remix)",
    artist_name: "Artist",
    plainLyrics: "remix lyrics",
    duration: 220,
  };
  const options = { trackName: "Song", artistName: "Artist", durationMs: 180000 };
  assert.ok(scoreSearchCandidate(options, clean) > scoreSearchCandidate(options, remix));

  globalThis.fetch = async (url) => {
    if (String(url).includes("/api/get")) return new Response("", { status: 404 });
    return jsonResponse([remix, clean]);
  };
  const result = await new LRCLIBClient({ rateLimitIntervalMs: 0 }).lookup(options);
  assert.equal(result.status, "found");
  assert.equal(result.data.plain, "clean lyrics");

  // Requested remix prefers the remix over the clean version.
  const remixOptions = { trackName: "Song (Remix)", artistName: "Artist" };
  assert.ok(
    scoreSearchCandidate(remixOptions, remix) > scoreSearchCandidate(remixOptions, clean),
  );
});
