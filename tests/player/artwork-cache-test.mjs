// Batch 4 — artwork cache / album fallback regression tests.

import assert from "node:assert/strict";
import { test } from "node:test";
import {
  createArtworkCache,
  resolveAlbumArtworkKey,
  visibleArtworkUrl,
} from "../../src/player/artwork-cache.ts";

test("album fallback resolves a real artwork key, never the album grouping key", () => {
  const artworkByAlbum = new Map([
    ["Artist||Album With Art", "abc123.png"],
    ["Artist||No Art", null],
  ]);
  assert.equal(
    resolveAlbumArtworkKey("Artist||Album With Art", artworkByAlbum),
    "abc123.png",
  );
  assert.equal(resolveAlbumArtworkKey("Artist||No Art", artworkByAlbum), null);
  assert.equal(resolveAlbumArtworkKey("Artist||Unknown", artworkByAlbum), null);
  assert.equal(resolveAlbumArtworkKey(null, artworkByAlbum), null);
  // The album grouping key is never returned as an artwork file key.
  assert.notEqual(
    resolveAlbumArtworkKey("Artist||Album With Art", artworkByAlbum),
    "Artist||Album With Art",
  );
});

test("track without own cover falls back to the album's artwork key", () => {
  const artworkByAlbum = new Map([["Artist||Album", "album-cover.jpg"]]);
  const trackWithoutCover = null;
  const fallback = resolveAlbumArtworkKey("Artist||Album", artworkByAlbum);
  const effectiveKey = trackWithoutCover ?? fallback;
  assert.equal(effectiveKey, "album-cover.jpg");
  assert.equal(
    visibleArtworkUrl(effectiveKey, "asset://album-cover.jpg", null),
    "asset://album-cover.jpg",
  );
  assert.equal(
    visibleArtworkUrl(null, null, null),
    null,
    "placeholder when neither track nor album has artwork",
  );
});

test("changing artwork key immediately hides the previous image", () => {
  const oldResolved = { key: "old.png", url: "asset://old.png" };
  // Same key: old resolved image is allowed.
  assert.equal(visibleArtworkUrl("old.png", null, oldResolved), "asset://old.png");
  // New key not yet resolved: must not show old image.
  assert.equal(visibleArtworkUrl("new.png", null, oldResolved), null);
  // New key resolved: shows new image.
  assert.equal(
    visibleArtworkUrl("new.png", null, { key: "new.png", url: "asset://new.png" }),
    "asset://new.png",
  );
  // Success cache for new key wins without waiting for state update.
  assert.equal(
    visibleArtworkUrl("new.png", "asset://cached-new.png", oldResolved),
    "asset://cached-new.png",
  );
});

test("successful artwork lookup is cached and concurrent identical lookups dedupe", async () => {
  let calls = 0;
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  const cache = createArtworkCache(async (key) => {
    calls += 1;
    await gate;
    return `asset://${key}`;
  });
  const p1 = cache.resolve("cover.png");
  const p2 = cache.resolve("cover.png");
  const p3 = cache.resolve("cover.png");
  assert.equal(calls, 1, "one in-flight request for identical key");
  release();
  const results = await Promise.all([p1, p2, p3]);
  assert.deepEqual(results, ["asset://cover.png", "asset://cover.png", "asset://cover.png"]);
  assert.equal(cache.getCachedUrl("cover.png"), "asset://cover.png");
  assert.equal(await cache.resolve("cover.png"), "asset://cover.png");
  assert.equal(calls, 1, "success cached, no extra lookup");
});

test("failed lookup is not cached forever and retries after TTL", async () => {
  let clock = 1000;
  let calls = 0;
  let shouldFail = true;
  const cache = createArtworkCache(
    async (key) => {
      calls += 1;
      if (shouldFail) {
        throw new Error("temporary asset failure");
      }
      return `asset://${key}`;
    },
    { now: () => clock, retryAfterMs: 5000 },
  );

  assert.equal(await cache.resolve("art.png"), null);
  assert.equal(calls, 1);
  assert.equal(cache.hasFailure("art.png"), true);
  // Within TTL: no request spam.
  assert.equal(await cache.resolve("art.png"), null);
  assert.equal(calls, 1);
  // After TTL: retry succeeds and failure entry is cleared.
  clock += 5001;
  shouldFail = false;
  assert.equal(await cache.resolve("art.png"), "asset://art.png");
  assert.equal(calls, 2);
  assert.equal(cache.hasFailure("art.png"), false);
  assert.equal(cache.getCachedUrl("art.png"), "asset://art.png");
});

test("null result is treated as a retryable failure and invalidate forces retry", async () => {
  let clock = 0;
  let calls = 0;
  let exists = false;
  const cache = createArtworkCache(
    async () => {
      calls += 1;
      return exists ? "asset://late.png" : null;
    },
    { now: () => clock, retryAfterMs: 1000 },
  );
  assert.equal(await cache.resolve("late.png"), null);
  assert.equal(calls, 1);
  exists = true;
  cache.invalidate("late.png");
  assert.equal(await cache.resolve("late.png"), "asset://late.png");
  assert.equal(calls, 2);
  cache.clear();
  assert.equal(cache.getCachedUrl("late.png"), null);
});
