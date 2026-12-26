// LRCLIB matching improvements + artist alias/transliteration regression tests.
// Uses the real LRCLIB record 6771753 ("Wolves" / Kanye West) fixture captured
// from https://lrclib.net/api/get/6771753.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { rolldown } from "rolldown";
import { jsonResponse } from "./test-helpers.mjs";
import { matchArtistNames } from "../../src/lyrics/artist-matching.ts";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const fixture = JSON.parse(
  readFileSync(
    path.join(root, "tests/lyrics/fixtures/lrclib-6771753.json"),
    "utf8",
  ),
);

const entryDir = mkdtempSync(path.join(tmpdir(), "kay-lrclib-match2-"));
const entryPath = path.join(entryDir, "entry.ts");
writeFileSync(
  entryPath,
  [
    `export { LRCLIBClient, evaluateSearchCandidateMatch, buildLyricsCandidates, titleVersionInfo, selectBestSearchResult } from ${JSON.stringify(path.join(root, "src/lyrics/lrclib-client.ts"))};`,
  ].join("\n"),
);
const bundle = await rolldown({ input: entryPath, logLevel: "silent" });
const { output } = await bundle.generate({ format: "esm" });
await bundle.close();
rmSync(entryDir, { recursive: true, force: true });
const dataUrl = `data:text/javascript;base64,${Buffer.from(output[0].code).toString("base64")}`;
const {
  LRCLIBClient,
  evaluateSearchCandidateMatch,
  buildLyricsCandidates,
  selectBestSearchResult,
} = await import(dataUrl);

const song = (overrides = {}) => ({
  id: 1001,
  trackName: "Song",
  artistName: "Artist",
  albumName: null,
  duration: 180,
  plainLyrics: "line one\nline two",
  syncedLyrics: "[00:00.00]line one\n[00:10.00]line two",
  ...overrides,
});

test("exact match of real LRCLIB record 6771753 (Wolves / Kanye West)", () => {
  const options = {
    trackName: "Wolves",
    artistName: "Kanye West",
    durationMs: 302000,
  };
  const evaluation = evaluateSearchCandidateMatch(options, fixture);
  assert.equal(evaluation.matched, true);
  assert.equal(evaluation.titleQuality, "exact");
  assert.equal(evaluation.artistMatchQuality, "exact");
  assert.equal(evaluation.confidence, "confident");

  const candidates = buildLyricsCandidates(options, [fixture]);
  assert.equal(candidates.length, 1);
  assert.equal(candidates[0].lrclibId, "6771753");
  assert.equal(candidates[0].status, "recommended");
  assert.equal(candidates[0].syncType, "line");
  assert.equal(candidates[0].data.data ? true : Boolean(candidates[0].data), true);
  assert.ok(candidates[0].data.plain.includes("Lost out, beat up"));
  assert.ok(candidates[0].data.lines.length > 0);
});

test("record 6771753 matches even when the local title has edition words", () => {
  for (const title of [
    "Wolves (Official Video)",
    "Wolves (Official Audio)",
    "Wolves (Lyrics)",
    "Kanye West - Wolves",
  ]) {
    const request =
      title.startsWith("Kanye West - ")
        ? { trackName: "Wolves", artistName: "Kanye West", durationMs: 302000 }
        : { trackName: title, artistName: "Kanye West", durationMs: 302000 };
    const evaluation = evaluateSearchCandidateMatch(request, fixture);
    assert.equal(evaluation.matched, true, `${title} should match record 6771753`);
  }
  // Reproduce the former "title-mismatch" failure: the edition words used to
  // stay in the base title and fail the prefix gate (1 response token < 50% of 3).
  const oldFailure = evaluateSearchCandidateMatch(
    { trackName: "Wolves (Official Video)", artistName: "Kanye West", durationMs: 302000 },
    fixture,
  );
  assert.equal(oldFailure.titleQuality, "exact");
});

test("edition words are cleaned from the LRCLIB query (Wolves Official Video)", async () => {
  const calls = [];
  globalThis.fetch = async (url) => {
    const raw = String(url);
    calls.push(raw);
    const parsed = new URL(raw);
    if (parsed.pathname === "/api/get") {
      return new Response("", { status: 404 });
    }
    const titleParam = (
      parsed.searchParams.get("track_name") ??
      parsed.searchParams.get("q") ??
      ""
    ).toLowerCase();
    if (titleParam === "wolves" || titleParam === "wolves kanye west") {
      return jsonResponse(fixture);
    }
    return jsonResponse([]);
  };
  const client = new LRCLIBClient({ rateLimitIntervalMs: 0 });
  const result = await client.lookup({
    trackName: "Wolves (Official Video)",
    artistName: "Kanye West",
    durationMs: 302000,
  });
  assert.equal(result.status, "found");
  assert.ok(result.data.plain.includes("Lost out, beat up"));
  assert.ok(
    calls.some((url) => {
      const parsed = new URL(url);
      return parsed.searchParams.get("track_name")?.toLowerCase() === "wolves";
    }),
    `expected clean base-title query, got ${calls.join(" | ")}`,
  );
});

test("Wolves and To the Wolves are not automatically the same title", () => {
  const options = {
    trackName: "To the Wolves",
    artistName: "Kanye West",
    durationMs: 302000,
  };
  const evaluation = evaluateSearchCandidateMatch(options, fixture);
  assert.equal(evaluation.matched, false);
  assert.equal(evaluation.reason, "title-mismatch");

  const reverse = evaluateSearchCandidateMatch(
    { trackName: "Wolves", artistName: "Kanye West", durationMs: 302000 },
    song({ trackName: "To the Wolves", artistName: "Kanye West", duration: 302 }),
  );
  assert.equal(reverse.matched, false);
});

test("punctuation and spacing differences still match", () => {
  const evaluation = evaluateSearchCandidateMatch(
    { trackName: "Don’t Stop!", artistName: "Artist", durationMs: 180000 },
    song({ trackName: "Dont Stop", artistName: "ARTIST", duration: 180 }),
  );
  assert.equal(evaluation.matched, true);
  assert.equal(evaluation.titleQuality, "exact");
});

test("edition/version labels: Official Video / Audio / Remastered accepted, Live rejected", () => {
  const base = { trackName: "Song", artistName: "Artist", durationMs: 180000 };
  for (const variant of [
    "Song (Official Video)",
    "Song (Official Audio)",
    "Song (2011 Remaster)",
    "Song [Lyrics]",
  ]) {
    const evaluation = evaluateSearchCandidateMatch(
      base,
      song({ trackName: variant, duration: 180 }),
    );
    assert.equal(evaluation.matched, true, `${variant} should match`);
  }
  const live = evaluateSearchCandidateMatch(
    base,
    song({ trackName: "Song (Live)", duration: 180 }),
  );
  assert.equal(live.matched, false);
  assert.equal(live.reason, "version-mismatch");
});

test("same title with a different artist is rejected", () => {
  const evaluation = evaluateSearchCandidateMatch(
    { trackName: "Stronger", artistName: "Kanye West", durationMs: 180000 },
    song({ trackName: "Stronger", artistName: "Britney Spears", duration: 180 }),
  );
  assert.equal(evaluation.matched, false);
  assert.equal(evaluation.reason, "artist-mismatch");
});

test("same artist but different song is rejected", () => {
  const evaluation = evaluateSearchCandidateMatch(
    { trackName: "Stronger", artistName: "Kanye West", durationMs: 180000 },
    song({ trackName: "Runaway", artistName: "Kanye West", duration: 180 }),
  );
  assert.equal(evaluation.matched, false);
  assert.equal(evaluation.reason, "title-mismatch");
  assert.equal(evaluation.potential, false);
});

test("duration agreement is part of the gate and the score", () => {
  const request = { trackName: "Song", artistName: "Artist", durationMs: 180000 };
  const near = evaluateSearchCandidateMatch(request, song({ duration: 181.5 }));
  const far = evaluateSearchCandidateMatch(request, song({ duration: 200 }));
  assert.equal(near.matched, true);
  assert.equal(far.matched, false);
  assert.equal(far.reason, "duration-mismatch");
  const exact = evaluateSearchCandidateMatch(request, song({ duration: 180 }));
  const partial = evaluateSearchCandidateMatch(request, song({ duration: 185 }));
  assert.equal(partial.matched, true);
  assert.ok(exact.score > partial.score);
});

test("fuzzy title match is allowed only with strong artist+duration support", () => {
  const options = { trackName: "Stronger", artistName: "Kanye West", durationMs: 286000 };
  const typo = song({ trackName: "Strongerr", artistName: "Kanye West", duration: 286 });
  const evaluation = evaluateSearchCandidateMatch(options, typo);
  assert.equal(evaluation.matched, true);
  assert.equal(evaluation.titleQuality, "fuzzy");

  const wrongArtist = evaluateSearchCandidateMatch(options, {
    ...typo,
    artistName: "Someone Else",
  });
  assert.equal(wrongArtist.matched, false);
  assert.equal(wrongArtist.reason, "artist-mismatch");
});

test("including feat./ft. artist metadata matches the primary artist", () => {
  const request = {
    trackName: "Song",
    artistName: "Kanye West feat. Post Malone",
    durationMs: 180000,
  };
  const evaluation = evaluateSearchCandidateMatch(
    request,
    song({ trackName: "Song", artistName: "Kanye West", duration: 180 }),
  );
  assert.equal(evaluation.matched, true);
  assert.equal(evaluation.artistMatchQuality, "primary");
});

test("manual review: rejected/review candidates keep preview text and can be fetched by ID", async () => {
  const options = {
    trackName: "Completely Different",
    artistName: "Kanye West",
    durationMs: 302000,
  };
  const candidates = buildLyricsCandidates(options, [fixture]);
  assert.equal(candidates.length, 1);
  assert.equal(candidates[0].data, undefined);
  assert.ok(candidates[0].manualLyrics.length > 0);
  assert.ok(["review", "rejected"].includes(candidates[0].status));

  // A title-only mismatch by the same artist is a potential review candidate.
  const review = buildLyricsCandidates(
    { trackName: "To the Wolves", artistName: "Kanye West", durationMs: 302000 },
    [fixture],
  );
  assert.equal(review[0].status, "review");
  assert.equal(review[0].reason, "title-mismatch");
  assert.equal(review[0].data, undefined);
  assert.ok(review[0].manualLyrics.includes("Lost out, beat up"));

  // Direct fetch by ID uses /api/get/<id>, not a title search.
  const calls = [];
  globalThis.fetch = async (url) => {
    calls.push(String(url));
    return jsonResponse(fixture);
  };
  const client = new LRCLIBClient({ rateLimitIntervalMs: 0 });
  const direct = await client.getById("6771753");
  assert.equal(direct.status, "found");
  assert.equal(direct.data.trackId, "6771753");
  assert.ok(direct.data.plain.includes("Lost out, beat up"));
  assert.ok(direct.data.lines.length > 0);
  assert.equal(calls.length, 1);
  assert.match(calls[0], /\/api\/get\/6771753$/);
  // plainLyrics and syncedLyrics both reached the mapped result.
  assert.ok(direct.data.plain.length > 100);
  assert.ok(direct.data.lines[0].startTime >= 0);
});

test("ambiguous search results stay in the candidate list for manual choice", () => {
  const options = { trackName: "Song", artistName: "Artist", durationMs: 180000 };
  const a = song({ id: 1, trackName: "Song", artistName: "Artist", plainLyrics: "A" });
  const b = song({ id: 2, trackName: "Song", artistName: "Artist", plainLyrics: "B" });
  const best = selectBestSearchResult(options, [a, b]);
  assert.equal(best.status, "not_found");
  assert.equal(best.reason, "ambiguous-candidates");
  const candidates = buildLyricsCandidates(options, [a, b]);
  assert.equal(candidates.length, 2);
  assert.equal(candidates.some((c) => c.status === "recommended"), true);
  assert.equal(candidates.every((c) => c.data || c.manualLyrics), true);
});

// ---- Artist aliases & transliteration (Fix 2) ----

test("artist transliteration: Агата Кристи ↔ Agata Kristi", () => {
  for (const [a, b] of [
    ["Агата Кристи", "Agata Kristi"],
    ["АГАТА КРИСТИ", "agata kristi"],
    ["Агата Кристи", "Agata  Kristi!"],
  ]) {
    const r = matchArtistNames(a, b);
    assert.equal(r.confident, true, `${a} vs ${b}`);
    assert.ok(["exact", "alias", "primary"].includes(r.quality));
  }
});

test("artist aliases: Глюкоза ↔ Glukoza / Gluk'oZa / Глюк'оза", () => {
  for (const [a, b] of [
    ["Глюкоза", "Glukoza"],
    ["Глюкоза", "Gluk'oZa"],
    ["Глюк'оза", "Glukoza"],
    ["глюк'оза", "GLUK'OZA"],
  ]) {
    const r = matchArtistNames(a, b);
    assert.equal(r.confident, true, `${a} vs ${b}`);
  }
});

test("multi-artist and feat./featuring forms match across order/separators", () => {
  assert.equal(
    matchArtistNames("Кино, Машина Времени", "Машина Времени / Кино").confident,
    true,
  );
  assert.equal(
    matchArtistNames("Kanye West feat. Post Malone", "Kanye West").confident,
    true,
  );
  assert.equal(
    matchArtistNames(
      "Kanye West ft. Post Malone",
      "Kanye West featuring Post Malone",
    ).confident,
    true,
  );
});

test("similar transliterations of different artists are not confident matches", () => {
  for (const [a, b] of [
    ["Глюкоза", "Глюк"],
    ["Агата Кристи", "Агата"],
    ["Agata Kristi", "Agata K"],
    ["Glukoza", "Glukozza Band"],
  ]) {
    const r = matchArtistNames(a, b);
    assert.equal(r.confident, false, `${a} vs ${b} must not be confident`);
  }
});

test("same song title by different artists stays rejected even with transliteration", () => {
  const evaluation = evaluateSearchCandidateMatch(
    { trackName: "Как на войне", artistName: "Агата Кристи", durationMs: 240000 },
    {
      ...song({ trackName: "Как на войне", duration: 240 }),
      artistName: "Глюкоза",
    },
  );
  assert.equal(evaluation.matched, false);
  assert.equal(evaluation.reason, "artist-mismatch");
});

test("Russian/transliterated artist regression reaches an automatic match", () => {
  const agata = evaluateSearchCandidateMatch(
    { trackName: "Как на войне", artistName: "Агата Кристи", durationMs: 240000 },
    {
      ...song({ trackName: "Как на войне", duration: 240 }),
      artistName: "Agata Kristi",
    },
  );
  assert.equal(agata.matched, true);
  assert.equal(agata.confidence, "confident");

  const glukoza = evaluateSearchCandidateMatch(
    { trackName: "Невеста", artistName: "Глюкоза", durationMs: 200000 },
    {
      ...song({ trackName: "Невеста", duration: 200 }),
      artistName: "Gluk'oZa",
    },
  );
  assert.equal(glukoza.matched, true);
  assert.equal(glukoza.confidence, "confident");
});
