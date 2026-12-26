// D7.4–D7.6 — Lyrics UX, multiple candidates, pinning, refresh and cache tests.

import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { rolldown } from "rolldown";
import { installStorage, jsonResponse, MemoryStorage } from "./test-helpers.mjs";

import {
  LYRICS_SELECTION_STORAGE_KEY,
  clearPinnedLyrics,
  getPinnedLyrics,
  loadLyricsSelection,
  lyricsTrackIdentity,
  sanitizeLyricsSelection,
  saveLyricsSelection,
  setPinnedLyrics,
} from "../../src/lyrics/lyrics-selection.ts";
import { buildLyricsRequestContext } from "../../src/lyrics/lyrics-request.ts";
import { generateCacheKey } from "../../src/lyrics/lyrics-cache.ts";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const read = (rel) => readFileSync(path.join(root, rel), "utf8");
const appSource = read("src/App.tsx");
const stageSource = read("src/lyrics/LyricsStage.tsx");
const candidatesDialog = read("src/ui/components/LyricsCandidatesDialog.tsx");
const appCss = read("src/App.css");

const entryDir = mkdtempSync(path.join(tmpdir(), "kay-d7-lyrics-"));
const entryPath = path.join(entryDir, "entry.ts");
writeFileSync(
  entryPath,
  [
    `export { LRCLIBClient, buildLyricsCandidates } from ${JSON.stringify(path.join(root, "src/lyrics/lrclib-client.ts"))};`,
  ].join("\n"),
);
const bundle = await rolldown({ input: entryPath, logLevel: "silent" });
const { output } = await bundle.generate({ format: "esm" });
await bundle.close();
rmSync(entryDir, { recursive: true, force: true });
const dataUrl = `data:text/javascript;base64,${Buffer.from(output[0].code).toString("base64")}`;
const { LRCLIBClient, buildLyricsCandidates } = await import(dataUrl);

const rawCandidate = ({
  id,
  trackName = "Stronger",
  artistName = "Kanye West",
  albumName = "Graduation",
  duration = 286,
  plainLyrics = "Work it, make it, do it, makes us\nHarder, better, faster, stronger",
  syncedLyrics = "[00:00.06]Work it, make it, do it, makes us\n[02:22.00]Harder, better, faster, stronger",
  instrumental = false,
  hasWordSync = false,
} = {}) => ({
  id,
  name: trackName,
  trackName,
  artistName,
  albumName,
  duration,
  instrumental,
  hasWordSync,
  plainLyrics,
  syncedLyrics,
});

const strongerOptions = {
  trackName: "Stronger",
  artistName: "Kanye West",
  durationMs: 286198,
};

test("D7 candidate builder applies matching/validation and marks recommended", () => {
  const enhanced = rawCandidate({
    id: 101,
    syncedLyrics:
      "[00:00.00]<00:00.00>Work <00:01.00>it\n[00:02.00]<00:02.00>Harder <00:03.00>better",
    hasWordSync: true,
  });
  const line = rawCandidate({
    id: 102,
    albumName: "Graduation Deluxe",
    plainLyrics: "Another line-level text",
    syncedLyrics: "[00:05.00]Work it\n[00:10.00]Harder better",
  });
  const wrongArtist = rawCandidate({
    id: 103,
    artistName: "Britney Spears",
    plainLyrics: "Wrong artist",
  });
  const remix = rawCandidate({
    id: 104,
    trackName: "Stronger (Remix)",
    plainLyrics: "Remix",
  });
  const badTiming = rawCandidate({
    id: 105,
    plainLyrics: "Bad timing",
    syncedLyrics: "[00:00.00]Start\n[05:05.75]Way past the end",
  });

  const candidates = buildLyricsCandidates(strongerOptions, [
    line,
    badTiming,
    wrongArtist,
    remix,
    enhanced,
  ]);
  const byId = new Map(candidates.map((item) => [item.lrclibId, item]));
  assert.equal(byId.get("101").status, "recommended");
  assert.equal(byId.get("101").syncType, "word");
  assert.equal(byId.get("101").hasWordSync, true);
  assert.equal(byId.get("101").data.hasWordSync, true);
  assert.equal(byId.get("101").data.trackId, "101");
  assert.deepEqual(byId.get("101").previewLines, ["Work it", "Harder better"]);
  assert.equal(byId.get("102").status, "valid");
  assert.equal(byId.get("102").syncType, "line");
  assert.equal(byId.get("103").status, "rejected");
  assert.equal(byId.get("103").reason, "artist-mismatch");
  assert.equal(byId.get("103").data, undefined);
  assert.equal(byId.get("104").status, "rejected");
  assert.equal(byId.get("104").reason, "version-mismatch");
  assert.equal(byId.get("105").status, "rejected");
  assert.match(byId.get("105").reason, /^invalid-sync:/);
  assert.equal(byId.get("105").data, undefined);
  assert.equal(byId.get("103").previewLines.length > 0, true);
  // Rejected candidates never carry selectable data.
  for (const item of candidates) {
    if (item.status === "rejected") {
      assert.equal(item.data, undefined);
    }
  }
});

test("D7 searchCandidates uses /api/search camelCase, caches, and supports force/abort/errors", async () => {
  const calls = [];
  let payload = [
    rawCandidate({ id: 201, trackName: "Stronger", artistName: "Kanye West" }),
    rawCandidate({ id: 202, trackName: "Stronger", artistName: "Someone Else" }),
  ];
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), init });
    return jsonResponse(payload);
  };
  const client = new LRCLIBClient({ rateLimitIntervalMs: 0, timeoutMs: 500 });
  const first = await client.searchCandidates(
    { trackName: "Stronger", artistName: "Kanye West", durationMs: 286198 },
    {},
  );
  assert.equal(first.status, "success");
  assert.equal(calls.length, 1);
  const url = new URL(calls[0].url);
  assert.equal(url.pathname, "/api/search");
  assert.equal(url.searchParams.get("track_name"), "Stronger");
  assert.equal(url.searchParams.get("artist_name"), "Kanye West");
  assert.equal(first.candidates.length, 2);
  assert.equal(first.candidates[0].status, "recommended");

  // Second non-forced call is served from the in-memory candidate cache.
  const second = await client.searchCandidates(
    { trackName: "Stronger", artistName: "Kanye West", durationMs: 286198 },
    {},
  );
  assert.equal(second.status, "success");
  assert.equal(calls.length, 1);

  // Refresh (force) bypasses the cache and re-fetches.
  const third = await client.searchCandidates(
    { trackName: "Stronger", artistName: "Kanye West", durationMs: 286198 },
    { force: true },
  );
  assert.equal(third.status, "success");
  assert.equal(calls.length, 2);

  const preAborted = new AbortController();
  preAborted.abort();
  const aborted = await client.searchCandidates(
    { trackName: "Stronger", artistName: "Kanye West" },
    { signal: preAborted.signal, force: true },
  );
  assert.equal(aborted.status, "aborted");

  // Error response is reported without caching.
  payload = [];
  globalThis.fetch = async () => jsonResponse({ message: "boom" }, 500);
  const error = await new LRCLIBClient({ rateLimitIntervalMs: 0 }).searchCandidates(
    { trackName: "Other", artistName: "Artist" },
    {},
  );
  assert.equal(error.status, "error");
  assert.match(error.error, /500/);

  // Abort during a pending request.
  const controller = new AbortController();
  globalThis.fetch = (url, init) =>
    new Promise((resolve, reject) => {
      init.signal?.addEventListener("abort", () => {
        const err = new Error("aborted");
        err.name = "AbortError";
        reject(err);
      });
    });
  const pending = new LRCLIBClient({ rateLimitIntervalMs: 0, timeoutMs: 500 }).searchCandidates(
    { trackName: "Pending", artistName: "Artist" },
    { signal: controller.signal },
  );
  controller.abort();
  const pendingResult = await pending;
  assert.equal(pendingResult.status, "aborted");
});

test("D7 lyrics pin storage persists per identity, sanitizes and clears", () => {
  const storage = new MemoryStorage();
  installStorage(storage);
  const pin = {
    lrclibId: "101",
    source: "LRCLIB",
    trackName: "Stronger",
    artistName: "Kanye West",
    albumName: "Graduation",
    durationSec: 286,
    syncType: "word",
    hasWordSync: true,
    selectedAtMs: 123456,
  };
  const identity = lyricsTrackIdentity({
    trackId: "t1",
    trackPath: "/m/stronger.mp3",
    trackName: "Stronger",
    artistName: "Kanye West",
    durationMs: 286198,
  });
  assert.equal(identity, "track:t1");
  assert.equal(setPinnedLyrics(identity, pin, storage), true);
  assert.deepEqual(getPinnedLyrics(identity, storage), pin);
  assert.ok(storage.getItem(LYRICS_SELECTION_STORAGE_KEY));

  // A fresh storage wrapper over the same data simulates app restart.
  const wrapper = {
    getItem: (key) => storage.getItem(key),
    setItem: (key, value) => storage.setItem(key, value),
  };
  assert.deepEqual(getPinnedLyrics(identity, wrapper), pin);
  assert.equal(clearPinnedLyrics(identity, wrapper), true);
  assert.equal(getPinnedLyrics(identity, wrapper), null);

  // Identity fallbacks: path, then normalized metadata.
  assert.equal(
    lyricsTrackIdentity({ trackPath: "/m/a.mp3", trackName: "A", artistName: "B" }),
    "path:/m/a.mp3",
  );
  assert.equal(
    lyricsTrackIdentity({ trackName: "  Song  ", artistName: "Artist", durationMs: 185000 }),
    lyricsTrackIdentity({ trackName: "song", artistName: "artist", durationMs: 185000 }),
  );

  // Corrupted storage and invalid pins fall back safely.
  storage.setItem(LYRICS_SELECTION_STORAGE_KEY, "{broken");
  assert.deepEqual(loadLyricsSelection(storage).pins, {});
  storage.setItem(
    LYRICS_SELECTION_STORAGE_KEY,
    JSON.stringify({
      schemaVersion: 1,
      pins: { broken: { lrclibId: "", source: "LRCLIB" } },
    }),
  );
  assert.deepEqual(loadLyricsSelection(storage).pins, {});
  assert.equal(setPinnedLyrics("", pin, storage), false);
  assert.equal(setPinnedLyrics(identity, { ...pin, lrclibId: "" }, storage), false);
  assert.equal(
    saveLyricsSelection(sanitizeLyricsSelection({ schemaVersion: 2, pins: {} }), storage),
    true,
  );
  assert.deepEqual(loadLyricsSelection(storage).pins, {});
  assert.equal(getPinnedLyrics(identity, null), null);
});

test("D7 lyrics request context resolves metadata, duration, identity and cache key", () => {
  const context = buildLyricsRequestContext({
    filename: "Kanye West - Stronger.mp3",
    track: {
      id: "t02a2a1850c7e16ca",
      path: "/music/Kanye West - Stronger.mp3",
      title: "Stronger",
      artist: "Kanye West",
      album: "Graduation",
      year: 2007,
      genre: "Hip-Hop",
      duration_ms: 286198,
    },
  });
  assert.equal(context.options.trackName, "Stronger");
  assert.equal(context.options.artistName, "Kanye West");
  assert.equal(context.options.albumName, "Graduation");
  assert.equal(context.options.durationMs, 286198);
  assert.equal(context.identity, "track:t02a2a1850c7e16ca");
  assert.equal(context.durationMs, 286198);
  assert.equal(context.trackLabel, "Stronger");
  assert.equal(context.artistLabel, "Kanye West");
  assert.equal(context.albumLabel, "Graduation");
  assert.equal(
    context.cacheKey,
    generateCacheKey({
      trackName: "Stronger",
      artistName: "Kanye West",
      albumName: "Graduation",
      durationMs: 286198,
    }),
  );

  const fallback = buildLyricsRequestContext({
    filename: "Artist - Song.mp3",
    track: null,
    liveDurationMs: 123456.7,
  });
  assert.equal(fallback.options.trackName, "Song");
  assert.equal(fallback.options.artistName, "Artist");
  assert.equal(fallback.options.durationMs, 123457);
  assert.equal(fallback.identity.startsWith("meta:"), true);
});

test("D7 LyricsStage supports manual scroll and return-to-current while staying presentational", () => {
  assert.match(stageSource, /useState\(true\)/);
  assert.match(stageSource, /autoFollowRef/);
  assert.match(stageSource, /К ТЕКУЩЕЙ СТРОКЕ/);
  assert.match(stageSource, /onWheel=\{disableAutoFollow\}/);
  assert.match(stageSource, /onTouchMove=\{disableAutoFollow\}/);
  assert.match(stageSource, /onPointerDown=/);
  assert.match(stageSource, /tabIndex=\{0\}/);
  assert.match(stageSource, /resumeAutoFollow/);
  assert.equal(stageSource.includes("lrclib"), false);
  assert.equal(stageSource.includes("invoke"), false);
  assert.equal(stageSource.includes("seek_track"), false);
});

test("D7 Lyrics screen shows metadata/sync type, candidates, refresh and pin controls", () => {
  assert.match(appSource, /lyricsSyncSummary/);
  assert.match(appSource, /WORD SYNC · ENHANCED LRC/);
  assert.match(appSource, /LINE SYNC · LRC/);
  assert.match(appSource, /PLAIN TEXT/);
  assert.match(appSource, /lyricsSourceLabel/);
  assert.match(appSource, /lyricsActiveLrclibId/);
  assert.match(appSource, /lyricsPinnedId/);
  assert.match(appSource, /className="lyrics-meta-line"/);
  assert.match(appSource, /className="lyrics-sync-badge"/);
  assert.match(appSource, /className="lyrics-source-badge"/);
  assert.match(appSource, /className="lyrics-pin-badge"/);
  assert.match(appSource, /className="lyrics-meta-album"/);
  assert.match(appSource, /ВАРИАНТЫ/);
  assert.match(appSource, /ОБНОВИТЬ ТЕКСТ/);
  assert.match(appSource, /handleSearchLyricsCandidates\(false\)/);
  assert.match(appSource, /handleSearchLyricsCandidates\(true\)/);
  assert.match(appSource, /<LyricsCandidatesDialog/);
  assert.match(appSource, /onSelect=\{handleSelectLyricsCandidate\}/);
  assert.match(appSource, /onClose=\{handleCloseLyricsCandidates\}/);
  assert.match(appSource, /onRetry=/);
  assert.match(appSource, /АВТО/);
  // Candidate dialog lists status/sync/preview and never enables rejected rows.
  assert.match(candidatesDialog, /<Dialog/);
  for (const label of ["РЕКОМЕНДУЕМ", "ПОДХОДИТ", "АЛЬТЕРНАТИВА", "НЕДОСТУПЕН"]) {
    assert.ok(candidatesDialog.includes(label), `missing candidate label ${label}`);
  }
  assert.match(candidatesDialog, /WORD SYNC/);
  assert.match(candidatesDialog, /LINE SYNC/);
  assert.match(candidatesDialog, /PLAIN TEXT/);
  assert.match(candidatesDialog, /previewLines/);
  assert.match(candidatesDialog, /disabled=\{busy\}/);
  assert.match(candidatesDialog, /ВЫБРАТЬ ВРУЧНУЮ/);
  assert.match(candidatesDialog, /manualLyrics/);
  assert.match(candidatesDialog, /ТРЕБУЕТ ПРОВЕРКИ/);
  assert.match(candidatesDialog, /ЗАКРЕПЛЁН/);
  assert.match(candidatesDialog, /АКТИВЕН/);
});

test("D7 refresh stages candidates without destroying the active lyrics/pin", () => {
  const searchStart = appSource.indexOf("const handleSearchLyricsCandidates = useCallback");
  const searchEnd = appSource.indexOf("const handleCloseLyricsCandidates", searchStart);
  const searchFn = appSource.slice(searchStart, searchEnd);
  assert.match(searchFn, /searchCandidates\(context\.options/);
  assert.match(searchFn, /force: forceRefresh/);
  assert.match(searchFn, /shouldApplyLookupResult\(/);
  assert.match(searchFn, /setLyricsCandidatesError/);
  assert.match(searchFn, /requestedPath/);
  assert.match(searchFn, /requestedLoadId/);
  // Staging a search must not touch the active timeline, plain text or pin.
  assert.doesNotMatch(searchFn, /setLyricsTimeline\(/);
  assert.doesNotMatch(searchFn, /setLyricsPlainText\(/);
  assert.doesNotMatch(searchFn, /setLyricsPinnedId\(/);
  assert.doesNotMatch(searchFn, /clearPinnedLyrics\(/);
  assert.doesNotMatch(searchFn, /removeCacheEntry\(/);
  assert.match(searchFn, /setLyricsCandidates\(/);

  const selectStart = searchEnd;
  const selectEnd = appSource.indexOf("const handleClearPinnedLyrics", selectStart);
  const selectFn = appSource.slice(selectStart, selectEnd);
  assert.match(selectFn, /getById\(/);
  assert.match(selectFn, /!candidateData/);
  assert.match(selectFn, /addCacheEntry\(/);
  assert.match(selectFn, /trackId: lrclibId/);
  assert.match(selectFn, /setPinnedLyrics\(context\.identity/);
  assert.match(selectFn, /source: "LRCLIB"/);
  assert.match(selectFn, /lrclibId,/);
  assert.match(selectFn, /setLyricsTimeline\(timeline\)/);
  assert.match(selectFn, /setLyricsPinnedId\(lrclibId\)/);
  // Pinned data is checked against the cache/candidate id and timing.
  assert.match(appSource, /pinnedData\.trackId === pinnedSelection\.lrclibId/);
  assert.match(appSource, /validateSyncedLyricsTiming\(pinnedData\.lines, durationSec\)/);
  assert.match(appSource, /clearPinnedLyrics\(context\.identity\)/);
  assert.match(appSource, /removeCacheEntry\(context\.cacheKey\)/);
  assert.match(appSource, /setLyricsReloadNonce/);
  // Candidate requests are aborted on track/load changes.
  assert.match(appSource, /lyricsCandidatesAbortRef\.current\?\.abort\(\)/);
  assert.match(appSource, /\[activeTrackPath, activeLoad\.loadId\]/);
});

test("D7 lyrics UX CSS provides metadata, dialog and responsive styles on tokens", () => {
  assert.match(appCss, /\.lyrics-top\s*\{/);
  assert.match(appCss, /\.lyrics-meta-line\s*\{/);
  assert.match(appCss, /\.lyrics-actions\s*\{/);
  assert.match(appCss, /\.lyrics-follow-button\s*\{/);
  assert.match(appCss, /\.lyrics-candidates-card\s*\{/);
  assert.match(appCss, /\.lyrics-candidate-row\s*\{/);
  assert.match(appCss, /@media \(max-width: 640px\)/);
});
