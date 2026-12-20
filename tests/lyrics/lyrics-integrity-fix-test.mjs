// Lyrics Integrity Fix (Phase 1) — regression tests.
// Realistic LRCLIB camelCase payloads, duration/sync validation, matching gates,
// cache invalidation and preservation of enhanced-LRC word timings.

import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { beforeEach, test } from "node:test";
import { fileURLToPath } from "node:url";
import { rolldown } from "rolldown";
import { installStorage, jsonResponse, MemoryStorage } from "./test-helpers.mjs";

const root = path.resolve(fileURLToPath(new URL("../..", import.meta.url)));
const entryDir = mkdtempSync(path.join(tmpdir(), "kay-lyrics-integrity-"));
const entryPath = path.join(entryDir, "entry.ts");
writeFileSync(
  entryPath,
  [
    `export { LRCLIBClient, scoreSearchCandidate, evaluateSearchCandidateMatch, selectBestSearchResult, normalizeLrclibResponse, titleVersionInfo, durationMatchToleranceSec, DURATION_MATCH_TOLERANCE_SEC } from ${JSON.stringify(path.join(root, "src/lyrics/lrclib-client.ts"))};`,
    `export { LyricsLookupService, performLyricsLookup } from ${JSON.stringify(path.join(root, "src/lyrics/lyrics-lookup.service.ts"))};`,
    `export { generateCacheKey, getCacheEntry, addCacheEntry, removeCacheEntry, CACHE_STORAGE_KEY, CACHE_SCHEMA_VERSION, durationSecondsFromCacheKey } from ${JSON.stringify(path.join(root, "src/lyrics/lyrics-cache.ts"))};`,
    `export { validateSyncedLyricsTiming, syncDurationToleranceSec } from ${JSON.stringify(path.join(root, "src/lyrics/lyrics-sync-validation.ts"))};`,
    `export { resolveLyricsDisplay } from ${JSON.stringify(path.join(root, "src/lyrics/lyrics-display.ts"))};`,
    `export { buildLyricTimeline } from ${JSON.stringify(path.join(root, "src/lyrics/lyrics-timeline.ts"))};`,
    `export { adaptLyricsForKinetic } from ${JSON.stringify(path.join(root, "src/kinetic/lyrics-adapter.ts"))};`,
  ].join("\n"),
);

const bundle = await rolldown({ input: entryPath, logLevel: "silent" });
const { output } = await bundle.generate({ format: "esm" });
await bundle.close();
rmSync(entryDir, { recursive: true, force: true });
assert.equal(output.length, 1, "expected one self-contained bundle");
const dataUrl = `data:text/javascript;base64,${Buffer.from(output[0].code).toString("base64")}`;
const {
  LRCLIBClient,
  LyricsLookupService,
  scoreSearchCandidate,
  evaluateSearchCandidateMatch,
  selectBestSearchResult,
  normalizeLrclibResponse,
  titleVersionInfo,
  durationMatchToleranceSec,
  DURATION_MATCH_TOLERANCE_SEC,
  generateCacheKey,
  getCacheEntry,
  addCacheEntry,
  removeCacheEntry,
  CACHE_STORAGE_KEY,
  CACHE_SCHEMA_VERSION,
  durationSecondsFromCacheKey,
  validateSyncedLyricsTiming,
  syncDurationToleranceSec,
  resolveLyricsDisplay,
  buildLyricTimeline,
  adaptLyricsForKinetic,
} = await import(dataUrl);

let storage;
let fetchCalls;
let route;

const makeClient = () => new LRCLIBClient({ rateLimitIntervalMs: 0 });

beforeEach(() => {
  storage = installStorage(new MemoryStorage());
  fetchCalls = [];
  route = null;
  globalThis.fetch = async (url) => {
    const raw = String(url);
    fetchCalls.push(raw);
    if (typeof route === "function") return route(raw);
    if (route instanceof Error) throw route;
    return jsonResponse(route ?? { message: "not found" }, route === null ? 404 : 200);
  };
});

const readCache = () => {
  const raw = storage.getItem(CACHE_STORAGE_KEY);
  return raw ? JSON.parse(raw) : {};
};

const lrclibSong = (overrides = {}) => ({
  id: 123456,
  name: "Song",
  trackName: "Song",
  artistName: "Artist",
  albumName: "Album",
  duration: 180,
  instrumental: false,
  hasWordSync: false,
  plainLyrics: "plain lyrics",
  syncedLyrics: "[00:00.00]line one\n[00:05.00]line two",
  ...overrides,
});

// 1. camelCase response mapping
test("1. realistic camelCase LRCLIB response maps title/artist/album and lyrics", async () => {
  route = lrclibSong({ trackName: "Mapped Track", artistName: "Mapped Artist", albumName: "Mapped Album" });
  const result = await makeClient().lookup({
    trackName: "Mapped Track",
    artistName: "Mapped Artist",
    durationMs: 180000,
  });
  assert.equal(result.status, "found");
  assert.equal(result.raw.trackName, "Mapped Track");
  assert.equal(result.raw.artistName, "Mapped Artist");
  assert.equal(result.raw.albumName, "Mapped Album");
  assert.equal(result.raw.duration, 180);
  assert.equal(result.data.plain, "plain lyrics");
  assert.equal(result.data.lines.length, 2);
  assert.equal(result.data.lines[0].startTime, 0);
  assert.equal(result.data.hasWordSync, false);

  const normalized = normalizeLrclibResponse({
    trackName: "Camel",
    artistName: "Artist",
    albumName: "Album",
    duration: 123.5,
    plainLyrics: "plain",
    syncedLyrics: null,
  });
  assert.equal(normalized.trackName, "Camel");
  assert.equal(normalized.artistName, "Artist");
  assert.equal(normalized.albumName, "Album");
  assert.equal(normalized.duration, 123.5);
  assert.equal(normalized.track_name, "Camel");

  const empty = normalizeLrclibResponse({});
  assert.equal(empty.trackName, undefined);
  assert.equal(empty.artistName, undefined);
  assert.equal(empty.albumName, undefined);
  assert.equal(empty.duration, undefined);
  assert.equal(empty.plainLyrics, undefined);
});

// 2. correct /api/get
test("2. correct /api/get with camelCase returns the matched synchronized lyrics", async () => {
  route = lrclibSong({ trackName: "Stronger", artistName: "Kanye West", duration: 286, plainLyrics: "Stronger words", syncedLyrics: "[00:30.00]Work it\n[02:30.00]Make it\n[04:30.00]Stronger" });
  const result = await makeClient().lookup({
    trackName: "Stronger",
    artistName: "Kanye West",
    durationMs: 286198,
  });
  assert.equal(result.status, "found");
  assert.equal(result.data.plain, "Stronger words");
  assert.equal(result.data.lines.length, 3);
  assert.equal(fetchCalls.length, 1);
  const url = new URL(fetchCalls[0]);
  assert.equal(url.pathname, "/api/get");
  assert.equal(url.searchParams.get("track_name"), "Stronger");
  assert.equal(url.searchParams.get("artist_name"), "Kanye West");
  assert.equal(url.searchParams.get("duration"), "286");
});

// 3. correct /api/search
test("3. /api/search chooses the correct artist/title candidate over wrong-artist duplicates", async () => {
  route = (raw) => {
    if (raw.includes("/api/get")) return jsonResponse({ message: "TrackNotFound" }, 404);
    return jsonResponse([
      lrclibSong({
        trackName: "Stronger",
        artistName: "Britney Spears",
        duration: 180,
        plainLyrics: "wrong artist lyrics",
        syncedLyrics: "[00:05.00]wrong",
      }),
      lrclibSong({
        trackName: "Stronger",
        artistName: "Kanye West",
        duration: 180.5,
        plainLyrics: "correct kanye lyrics",
        syncedLyrics: "[00:05.00]correct",
      }),
    ]);
  };
  const result = await makeClient().lookup({
    trackName: "Stronger",
    artistName: "Kanye West",
    durationMs: 180000,
  });
  assert.equal(result.status, "found");
  assert.equal(result.data.plain, "correct kanye lyrics");
  assert.equal(result.raw.artistName, "Kanye West");
});

// 4. foreign artist with the same title
test("4. foreign artist with the same title is rejected, not accepted by title alone", async () => {
  const wrong = lrclibSong({
    trackName: "Stronger",
    artistName: "Britney Spears",
    duration: 180,
    plainLyrics: "wrong artist",
    syncedLyrics: "[00:05.00]wrong",
  });
  const evaluation = evaluateSearchCandidateMatch(
    { trackName: "Stronger", artistName: "Kanye West", durationMs: 180000 },
    wrong,
  );
  assert.equal(evaluation.matched, false);
  assert.equal(evaluation.reason, "artist-mismatch");
  assert.equal(
    scoreSearchCandidate(
      { trackName: "Stronger", artistName: "Kanye West", durationMs: 180000 },
      wrong,
    ),
    Number.NEGATIVE_INFINITY,
  );

  route = (raw) => {
    if (raw.includes("/api/get")) return jsonResponse({ message: "TrackNotFound" }, 404);
    return jsonResponse([wrong]);
  };
  const result = await makeClient().lookup({
    trackName: "Stronger",
    artistName: "Kanye West",
    durationMs: 180000,
  });
  assert.equal(result.status, "not_found");
});

// 5. remix / live / alternate versions
test("5. remix/live/extended/edit/version candidates are rejected for a clean request", async () => {
  const options = { trackName: "Song", artistName: "Artist", durationMs: 180000 };
  for (const marker of ["Remix", "Live", "Extended", "Edit", "Version"]) {
    const candidate = lrclibSong({
      trackName: `Song (${marker})`,
      duration: 180,
      plainLyrics: `${marker} lyrics`,
    });
    const evaluation = evaluateSearchCandidateMatch(options, candidate);
    assert.equal(evaluation.matched, false, `${marker} must be rejected`);
    assert.equal(evaluation.reason, "version-mismatch");
  }
  const clean = lrclibSong({ trackName: "Song", duration: 180, plainLyrics: "clean" });
  const remixOptions = { trackName: "Song (Remix)", artistName: "Artist", durationMs: 180000 };
  assert.ok(scoreSearchCandidate(options, clean) > scoreSearchCandidate(options, lrclibSong({ trackName: "Song (Remix)", duration: 180 })));
  assert.ok(
    scoreSearchCandidate(remixOptions, lrclibSong({ trackName: "Song (Remix)", duration: 180 })) >
      scoreSearchCandidate(remixOptions, clean),
  );
  // Remaster keeps the same lyrics and is accepted (marker is non-content).
  assert.equal(
    evaluateSearchCandidateMatch(options, lrclibSong({ trackName: "Song (2011 Remaster)", duration: 180 })).matched,
    true,
  );
  // Punctuation/case/apostrophe differences normalize cleanly.
  assert.equal(
    evaluateSearchCandidateMatch(
      { trackName: "Don't Stop", artistName: "Artist", durationMs: 180000 },
      lrclibSong({ trackName: "Dont Stop!", artistName: "ARTIST", duration: 180 }),
    ).matched,
    true,
  );
});

// 6. small duration tolerance
test("6. small duration error is tolerated while a large one is rejected", () => {
  assert.equal(DURATION_MATCH_TOLERANCE_SEC, 2);
  assert.equal(syncDurationToleranceSec(100), 3);
  assert.ok(Math.abs(syncDurationToleranceSec(180) - 5.4) < 1e-9);
  assert.equal(syncDurationToleranceSec(1000), 10);
  assert.ok(Math.abs(durationMatchToleranceSec(180) - 5.4) < 1e-9);

  const options = { trackName: "Song", artistName: "Artist", durationMs: 180000 };
  const near = evaluateSearchCandidateMatch(options, lrclibSong({ duration: 181.5 }));
  const partial = evaluateSearchCandidateMatch(options, lrclibSong({ duration: 185 }));
  const far = evaluateSearchCandidateMatch(options, lrclibSong({ duration: 200 }));
  assert.equal(near.matched, true);
  assert.equal(partial.matched, true);
  assert.equal(far.matched, false);
  assert.equal(far.reason, "duration-mismatch");
  assert.ok(near.score > partial.score);
});

// 7. LRC with last lines beyond track duration (Stronger-like realistic fixture)
test("7. LRC with last lines beyond track duration is rejected and never cached", async () => {
  const strongerBad = {
    id: 27995337,
    name: "Stronger",
    trackName: "Stronger",
    artistName: "Kanye West",
    albumName: "Graduation",
    duration: 286.0,
    instrumental: false,
    hasWordSync: false,
    plainLyrics: "Work it, make it, do it, makes us\nHarder, better, faster, stronger",
    syncedLyrics: [
      "[00:00.06]Work it, make it, do it, makes us",
      "[02:22.00]Harder, better, faster, stronger",
      "[04:46.10]More than ever",
      "[05:05.75]Hour after hour, work is never over",
    ].join("\n"),
  };
  const options = {
    trackName: "Stronger",
    artistName: "Kanye West",
    durationMs: 286198,
  };
  assert.equal(evaluateSearchCandidateMatch(options, strongerBad).matched, true);
  const validation = validateSyncedLyricsTiming(
    [
      { text: "one", startTime: 0.06 },
      { text: "late", startTime: 305.75 },
    ],
    286.198,
  );
  assert.equal(validation.status, "invalid");
  assert.equal(validation.valid, false);
  assert.equal(validation.reason, "overrun");
  assert.ok(validation.overrunSec > 19);
  assert.equal(validation.linesBeyondTolerance, 1);

  const key = generateCacheKey({
    trackName: "Stronger",
    artistName: "Kanye West",
    durationMs: 286198,
  });
  assert.equal(durationSecondsFromCacheKey(key), 286);

  route = (raw) => {
    if (raw.includes("/api/get")) return jsonResponse(strongerBad);
    return jsonResponse([]);
  };
  const service = new LyricsLookupService(makeClient());
  const result = await service.lookup(options);
  assert.equal(result.status, "not_found");
  assert.equal(readCache()[key], undefined);
  // /api/get was rejected and the search ladder ran.
  assert.ok(fetchCalls.length >= 2, "invalid /api/get must fall through to search");

  // Last line endTime beyond the track is rejected too.
  const endOverrun = validateSyncedLyricsTiming(
    [
      { text: "one", startTime: 0 },
      { text: "last", startTime: 179, endTime: 200 },
    ],
    180,
  );
  assert.equal(endOverrun.valid, false);
  assert.equal(endOverrun.reason, "overrun");
});

// 8. correct line-level LRC
test("8. correct line-level LRC is accepted, preserved and timeline-ready", async () => {
  route = lrclibSong({
    trackName: "Line Song",
    artistName: "Line Artist",
    duration: 200,
    plainLyrics: "first line\nsecond line",
    syncedLyrics: "[00:00.00]first line\n[00:10.00]second line\n[03:00.00]last line",
  });
  const key = generateCacheKey({ trackName: "Line Song", artistName: "Line Artist", durationMs: 200000 });
  const service = new LyricsLookupService(makeClient());
  const result = await service.lookup({
    trackName: "Line Song",
    artistName: "Line Artist",
    durationMs: 200000,
  });
  assert.equal(result.status, "success");
  assert.equal(result.data.hasWordSync, false);
  assert.deepEqual(
    result.data.lines.map((line) => [line.text, line.startTime, line.endTime]),
    [
      ["first line", 0, 10],
      ["second line", 10, 180],
      ["last line", 180, undefined],
    ],
  );
  const stored = readCache()[key];
  assert.equal(stored.version, CACHE_SCHEMA_VERSION);
  assert.equal(stored.syncType, "line-level");
  assert.equal(stored.data.lines.length, 3);

  const display = resolveLyricsDisplay({ status: "success", data: result.data });
  assert.equal(display.state, "FOUND");
  assert.equal(display.hasTimestamps, true);
  assert.equal(display.lines.length, 3);
  const timeline = buildLyricTimeline({ plain: display.plain, lines: display.lines }, 200);
  assert.equal(timeline.kind, "timed");
  assert.equal(timeline.hasWordSync, false);
  assert.equal(timeline.lines.length, 3);
});

// 9. plain lyrics without timestamps
test("9. plain-only lyrics are accepted and cached without requiring timestamps", async () => {
  route = lrclibSong({
    trackName: "Plain Song",
    artistName: "Plain Artist",
    duration: 120,
    plainLyrics: "only plain words\nno timestamps at all",
    syncedLyrics: null,
  });
  const key = generateCacheKey({ trackName: "Plain Song", artistName: "Plain Artist", durationMs: 120000 });
  const service = new LyricsLookupService(makeClient());
  const result = await service.lookup({
    trackName: "Plain Song",
    artistName: "Plain Artist",
    durationMs: 120000,
  });
  assert.equal(result.status, "success");
  assert.equal(result.data.lines.length, 0);
  assert.equal(result.data.hasWordSync, false);
  assert.equal(result.data.plain, "only plain words\nno timestamps at all");
  assert.equal(readCache()[key].data.plain, "only plain words\nno timestamps at all");

  const validation = validateSyncedLyricsTiming([], 120);
  assert.equal(validation.status, "no-timings");
  assert.equal(validation.valid, true);
  assert.equal(validateSyncedLyricsTiming([], null).status, "no-timings");
  assert.equal(validateSyncedLyricsTiming([{ text: "x", startTime: 0 }], null).status, "unchecked");
});

// 10. enhanced LRC with real word timestamps
test("10. enhanced LRC preserves real word timings through lookup, cache, timeline and KINETIC", async () => {
  const enhancedSynced = [
    "[00:00.00]<00:00.00>Hello <00:01.00>world",
    "[00:02.00]<00:02.00>Second <00:02.50>line",
  ].join("\n");
  route = lrclibSong({
    trackName: "Words Song",
    artistName: "Words Artist",
    duration: 30,
    plainLyrics: "Hello world\nSecond line",
    syncedLyrics: enhancedSynced,
    hasWordSync: true,
  });
  const key = generateCacheKey({ trackName: "Words Song", artistName: "Words Artist", durationMs: 30000 });
  const service = new LyricsLookupService(makeClient());
  const result = await service.lookup({
    trackName: "Words Song",
    artistName: "Words Artist",
    durationMs: 30000,
  });
  assert.equal(result.status, "success");
  assert.equal(result.data.hasWordSync, true);
  assert.deepEqual(
    result.data.lines[0].words.map((word) => [word.text, word.startTime]),
    [
      ["Hello", 0],
      ["world", 1],
    ],
  );
  const stored = readCache()[key];
  assert.equal(stored.syncType, "word-level");
  assert.equal(stored.data.hasWordSync, true);
  assert.equal(stored.data.lines[0].words.length, 2);

  const cachedResult = await service.lookup({
    trackName: "Words Song",
    artistName: "Words Artist",
    durationMs: 30000,
  });
  assert.equal(cachedResult.status, "cached");
  assert.equal(cachedResult.data.hasWordSync, true);
  assert.equal(cachedResult.data.lines[0].words.length, 2);

  const display = resolveLyricsDisplay({ status: "cached", data: cachedResult.data });
  assert.equal(display.state, "FOUND");
  assert.equal(display.lines[0].words.length, 2);
  const timeline = buildLyricTimeline(
    { plain: display.plain, lines: display.lines },
    30,
  );
  assert.equal(timeline.hasWordSync, true);
  assert.equal(timeline.lines[0].words.length, 2);
  const kinetic = adaptLyricsForKinetic({
    source: "LIVE",
    timeline,
    activeIndex: 0,
    plainText: display.plain,
    state: "FOUND",
    trackName: "Words Song",
    artistName: "Words Artist",
    albumName: "Album",
    trackPath: "/music/words.mp3",
    loadId: 1,
    durationMs: 30000,
  });
  assert.equal(kinetic.syncMode, "LINE_SYNC");
  assert.ok(kinetic.lines[0].words.every((word) => word.source === "real"));
  assert.equal(kinetic.lines[0].words[0].startMs, 0);
});

// 11. invalid result is not cached
test("11. invalid synchronized result is never cached (even with plain fallback text)", async () => {
  const invalid = lrclibSong({
    trackName: "Bad Sync Song",
    artistName: "Bad Sync Artist",
    duration: 180,
    plainLyrics: "plain fallback exists",
    syncedLyrics: "[00:00.00]start\n[03:30.00]way past the end",
  });
  const key = generateCacheKey({
    trackName: "Bad Sync Song",
    artistName: "Bad Sync Artist",
    durationMs: 180000,
  });
  route = (raw) => {
    if (raw.includes("/api/get")) return jsonResponse(invalid);
    return jsonResponse([]);
  };
  const service = new LyricsLookupService(makeClient());
  const result = await service.lookup({
    trackName: "Bad Sync Song",
    artistName: "Bad Sync Artist",
    durationMs: 180000,
  });
  assert.equal(result.status, "not_found");
  assert.equal(readCache()[key], undefined);

  const direct = addCacheEntry(
    key,
    {
      plain: "plain fallback exists",
      lines: [
        { text: "start", startTime: 0 },
        { text: "way past", startTime: 210 },
      ],
      hasWordSync: false,
    },
    "LRCLIB",
    "line-level",
    180,
  );
  assert.equal(direct, false);
  assert.equal(readCache()[key], undefined);
  assert.equal(
    addCacheEntry(
      key,
      {
        plain: "",
        lines: [{ text: "bad", startTime: Number.NaN }],
      },
      "LRCLIB",
      "line-level",
    ),
    false,
  );
});

// 12. old cache entry does not bypass new rules, valid entries stay usable
test("12. legacy-window cache entry with invalid timings is invalidated individually", async () => {
  const badKey = generateCacheKey({
    trackName: "Stronger",
    artistName: "Kanye West",
    durationMs: 286198,
  });
  const validKey = generateCacheKey({
    trackName: "Good Song",
    artistName: "Good Artist",
    durationMs: 180000,
  });
  const future = Date.now() + 60 * 60 * 1000;
  storage.setItem(
    CACHE_STORAGE_KEY,
    JSON.stringify({
      [badKey]: {
        data: {
          plain: "Stronger cached bad",
          lines: [
            { text: "Work it", startTime: 0.06 },
            { text: "Too late", startTime: 305.75 },
          ],
          source: "LRCLIB",
          trackId: "",
          retrievedAt: Date.now(),
          cacheStatus: "fresh",
          instrumental: false,
          hasWordSync: false,
        },
        expiry: future,
        source: "LRCLIB",
        syncType: "line-level",
        retrievedAt: Date.now(),
        version: CACHE_SCHEMA_VERSION,
      },
      [validKey]: {
        data: {
          plain: "Good lyrics",
          lines: [{ text: "Good line", startTime: 1, endTime: 2 }],
          source: "LRCLIB",
          trackId: "",
          retrievedAt: Date.now(),
          cacheStatus: "fresh",
          instrumental: false,
          hasWordSync: false,
        },
        expiry: future,
        source: "LRCLIB",
        syncType: "line-level",
        retrievedAt: Date.now(),
        version: CACHE_SCHEMA_VERSION,
      },
    }),
  );

  assert.equal(getCacheEntry(badKey), null);
  assert.ok(getCacheEntry(validKey), "valid sibling cache entry must survive");
  const after = readCache();
  assert.equal(after[badKey], undefined, "invalid entry removed individually");
  assert.ok(after[validKey], "other entries were not cleared");

  // Valid entry is still served without a network request.
  const service = new LyricsLookupService(makeClient());
  const cachedValid = await service.lookup({
    trackName: "Good Song",
    artistName: "Good Artist",
    durationMs: 180000,
  });
  assert.equal(cachedValid.status, "cached");
  assert.equal(fetchCalls.length, 0);

  // Re-inject the invalid entry (e.g. from an older app run) and re-query:
  // the service must reject it and go to the network.
  storage.setItem(
    CACHE_STORAGE_KEY,
    JSON.stringify({
      [badKey]: {
        data: {
          plain: "Stronger cached bad",
          lines: [{ text: "Too late", startTime: 305.75 }],
        },
        expiry: future,
        source: "LRCLIB",
        syncType: "line-level",
        retrievedAt: Date.now(),
        version: CACHE_SCHEMA_VERSION,
      },
    }),
  );
  route = (raw) => {
    if (raw.includes("/api/get")) {
      return jsonResponse(
        lrclibSong({
          trackName: "Stronger",
          artistName: "Kanye West",
          duration: 286,
          plainLyrics: "Correct fresh lyrics",
          syncedLyrics: "[00:10.00]Correct\n[02:00.00]Fresh",
        }),
      );
    }
    return jsonResponse([]);
  };
  const fresh = await service.lookup({
    trackName: "Stronger",
    artistName: "Kanye West",
    durationMs: 286198,
  });
  assert.equal(fresh.status, "success");
  assert.equal(fresh.cached, false);
  assert.equal(fresh.data.plain, "Correct fresh lyrics");
  assert.ok(fetchCalls.length >= 1);
  assert.equal(readCache()[badKey].data.plain, "Correct fresh lyrics");
});

// Additional guards: ambiguity, missing metadata, timestamp validation details.
test("13. ambiguous equally-scored search candidates return not_found", () => {
  const options = { trackName: "Song", artistName: "Artist", durationMs: 180000 };
  const a = lrclibSong({ duration: 180, plainLyrics: "version A", syncedLyrics: "[00:00.00]A" });
  const b = lrclibSong({ duration: 180, plainLyrics: "version B", syncedLyrics: "[00:00.00]B" });
  const ambiguous = selectBestSearchResult(options, [a, b]);
  assert.equal(ambiguous.status, "not_found");
  assert.equal(ambiguous.reason, "ambiguous-candidates");
  const duplicate = selectBestSearchResult(options, [a, { ...a }]);
  assert.equal(duplicate.status, "found");
  assert.equal(duplicate.data.plain, "version A");
});

test("14. missing API metadata fields reject candidates instead of matching blindly", async () => {
  route = lrclibSong({ trackName: undefined, artistName: undefined, albumName: undefined, duration: undefined });
  const result = await makeClient().lookup({ trackName: "Song", artistName: "Artist" });
  assert.equal(result.status, "not_found");
  const evalMissingArtist = evaluateSearchCandidateMatch(
    { trackName: "Song", artistName: "Artist" },
    lrclibSong({ artistName: undefined }),
  );
  assert.equal(evalMissingArtist.matched, false);
  assert.equal(evalMissingArtist.reason, "artist-missing");
  assert.equal(titleVersionInfo("Song (Remix)").base, "song");
  assert.deepEqual(titleVersionInfo("Song (Remix)").significantMarkers, ["remix"]);
  assert.equal(titleVersionInfo("Song (2011 Remaster)").base, "song");
});

test("15. invalid timestamps and boundary tolerance are distinguished", () => {
  assert.equal(validateSyncedLyricsTiming([{ text: "x", startTime: -1 }], 100).valid, false);
  assert.equal(
    validateSyncedLyricsTiming([{ text: "x", startTime: 5, endTime: 4 }], 100).valid,
    false,
  );
  assert.equal(
    validateSyncedLyricsTiming(
      [{ text: "x", startTime: 5, words: [{ text: "x", startTime: Number.NaN }] }],
      100,
    ).valid,
    false,
  );
  // 180s track: tolerance 5.4s. 185.4 is inside, 185.5 is outside.
  assert.equal(validateSyncedLyricsTiming([{ text: "last", startTime: 185.4 }], 180).valid, true);
  assert.equal(validateSyncedLyricsTiming([{ text: "late", startTime: 185.5 }], 180).valid, false);
  // Natural early ending is always valid.
  assert.equal(validateSyncedLyricsTiming([{ text: "early", startTime: 3, endTime: 4 }], 240).valid, true);
});
