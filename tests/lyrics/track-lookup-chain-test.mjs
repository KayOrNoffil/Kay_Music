// K2.8.5 — LRCLIB lookup chain tests.
// Verifies the request sequence the client actually performs (URL + params),
// the structured-first / q-fallback order, empty-result fallthrough and
// HTTP error handling. Uses the same rolldown bundling pattern as the other
// lyrics tests so the real client code is exercised.

import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { beforeEach, test } from "node:test";
import { fileURLToPath } from "node:url";
import { rolldown } from "rolldown";
import { jsonResponse } from "./test-helpers.mjs";

const root = path.resolve(fileURLToPath(new URL("../..", import.meta.url)));
const entryDir = mkdtempSync(path.join(root, ".k285-client-test-"));
const entryPath = path.join(entryDir, "entry.ts");
writeFileSync(
  entryPath,
  `export { LRCLIBClient } from ${JSON.stringify(path.join(root, "src/lyrics/lrclib-client.ts"))};`,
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
const { LRCLIBClient } = await import(dataUrl);

let fetchCalls;
let route;

/** Map a request URL to a canned response, recording every call. */
const installFetch = () => {
  globalThis.fetch = async (url) => {
    const raw = String(url);
    fetchCalls.push(raw);
    if (typeof route === "function") return route(raw);
    return jsonResponse(route);
  };
};

const makeClient = () => new LRCLIBClient({ rateLimitIntervalMs: 0 });

const parseURL = (raw) => new URL(raw);

beforeEach(() => {
  fetchCalls = [];
  route = null;
  installFetch();
});

const trackFixture = {
  track_name: "Не Бруклин",
  artist_name: "МОТ",
  plainLyrics: "line one",
  syncedLyrics: "[00:01.00]line one",
  instrumental: false,
  duration: 185,
};

test("a joined Artist - Title string is never sent to LRCLIB", async () => {
  route = trackFixture;
  // App resolves metadata before lookup: title is parsed, artist is separate.
  const result = await makeClient().lookup({
    trackName: "Не Бруклин (feat. Lyriq)",
    artistName: "Мот",
  });
  assert.equal(result.status, "found");
  for (const call of fetchCalls) {
    const params = parseURL(call).searchParams;
    assert.match(params.get("q") ?? "no-q", /^(?!.*Мот - Не)/, `joined q leaked: ${call}`);
    assert.match(
      params.get("track_name") ?? "no-track",
      /^(?!.*Мот - Не)/,
      `joined track_name leaked: ${call}`,
    );
  }
});

test("a known artist queries /api/get first with clean structured fields", async () => {
  route = trackFixture;
  await makeClient().lookup({ trackName: "Не Бруклин", artistName: "Мот" });
  assert.equal(fetchCalls.length, 1, `expected one request, got ${fetchCalls.join(" | ")}`);
  const url = parseURL(fetchCalls[0]);
  assert.equal(url.pathname, "/api/get");
  assert.equal(url.searchParams.get("track_name"), "Не Бруклин");
  assert.equal(url.searchParams.get("artist_name"), "Мот");
});

test("a 404 on /api/get falls back to /api/search with the title", async () => {
  route = (raw) =>
    raw.includes("/api/get")
      ? new Response(JSON.stringify({ message: "TrackNotFound" }), { status: 404 })
      : jsonResponse(trackFixture);
  const result = await makeClient().lookup({
    trackName: "Не Бруклин (feat. Lyriq)",
    artistName: "Мот",
  });
  assert.equal(result.status, "found");
  assert.equal(fetchCalls.length, 2);
  const first = parseURL(fetchCalls[0]);
  const second = parseURL(fetchCalls[1]);
  assert.equal(first.pathname, "/api/get");
  assert.equal(second.pathname, "/api/search");
  // Structured search without q: LRCLIB applies track_name/artist_name filters.
  assert.equal(
    second.searchParams.get("track_name"),
    "Не Бруклин (feat. Lyriq)",
  );
  assert.equal(second.searchParams.get("artist_name"), "Мот");
});

test("an empty search result [] falls through to the simplified title", async () => {
  // LRCLIB only matches the indexed title: every longer query is empty.
  route = (raw) => {
    const params = parseURL(raw).searchParams;
    if (params.get("q") === "Я поднимаю руки") {
      return jsonResponse([
        {
          ...trackFixture,
          track_name: "Я поднимаю руки",
          artist_name: "Григорий Лепс",
          duration: 226,
        },
      ]);
    }
    return jsonResponse([]);
  };
  const result = await makeClient().lookup({
    trackName: "Я поднимаю руки хочу тебе сдаться",
  });
  assert.equal(result.status, "found");
  // the ladder walks the trailing words down to the indexed title
  const queries = fetchCalls.map((c) => parseURL(c).searchParams.get("q"));
  assert.equal(queries[queries.length - 1], "Я поднимаю руки");
  assert.ok(queries.length >= 4, `expected prefix ladder, got ${queries.join(" | ")}`);
});

test("no artist: the first request is /api/search, never /api/get", async () => {
  route = trackFixture;
  await makeClient().lookup({ trackName: "Roxxxane" });
  assert.equal(fetchCalls.length, 1);
  assert.equal(parseURL(fetchCalls[0]).pathname, "/api/search");
  assert.equal(parseURL(fetchCalls[0]).searchParams.get("q"), "Roxxxane");
});

test("all strategies exhausted returns not_found", async () => {
  route = (raw) =>
    raw.includes("/api/get")
      ? new Response("", { status: 404 })
      : jsonResponse([]);
  const result = await makeClient().lookup({
    trackName: "Unknown Song (feat. X)",
    artistName: "Unknown Artist",
  });
  assert.equal(result.status, "not_found");
  // get + exact search + simplified search + up to 3 prefix searches
  assert.ok(fetchCalls.length >= 3, `expected the full ladder, got ${fetchCalls.length}`);
});

test("an empty array on every strategy is not_found, not an error", async () => {
  route = [];
  const result = await makeClient().lookup({ trackName: "Missing Song" });
  assert.equal(result.status, "not_found");
});

test("HTTP 500 retries the same strategy, then reports an error", async () => {
  let calls = 0;
  route = () => {
    calls += 1;
    return new Response("boom", { status: 500 });
  };
  const result = await makeClient().lookup({ trackName: "Roxxxane" });
  assert.equal(result.status, "error");
  assert.equal(result.code, "server_error");
  assert.ok(calls >= 3, `expected retries, got ${calls}`);
  // all attempts stay on the first strategy's URL
  const paths = new Set(fetchCalls.map((c) => parseURL(c).pathname));
  assert.deepEqual([...paths], ["/api/search"]);
});

test("HTTP 404 never retries, it moves to the next strategy", async () => {
  route = () => new Response("", { status: 404 });
  await makeClient().lookup({ trackName: "Missing Song (feat. X)" });
  assert.equal(fetchCalls.length, 2, "search + simplified search");
});

test("a network failure is reported as an error, not as not_found", async () => {
  globalThis.fetch = async () => {
    throw new TypeError("fetch failed");
  };
  const result = await makeClient().lookup({ trackName: "Roxxxane" });
  assert.equal(result.status, "error");
});

test("the structured /api/get URL carries album and duration when given", async () => {
  route = trackFixture;
  await makeClient().lookup({
    trackName: "Не Бруклин",
    artistName: "Мот",
    albumName: "Не Бруклин",
    durationMs: 185000,
  });
  const params = parseURL(fetchCalls[0]).searchParams;
  assert.equal(params.get("album_name"), "Не Бруклин");
  // QA-017: LRCLIB expects seconds; milliseconds are normalized before the request.
  assert.equal(params.get("duration"), "185");
});


test("real example: Мот - Не Бруклин (feat. Lyriq) resolves via the ladder", async () => {
  route = (raw) => {
    const params = parseURL(raw).searchParams;
    if (raw.includes("/api/get")) {
      return new Response("", { status: 404 }); // LRCLIB stores no feat. title
    }
    if (params.get("track_name") === "Не Бруклин (feat. Lyriq)") {
      return jsonResponse([]);
    }
    if (params.get("track_name") === "Не Бруклин") {
      return jsonResponse([trackFixture]);
    }
    return jsonResponse([]);
  };
  const result = await makeClient().lookup({
    trackName: "Не Бруклин (feat. Lyriq)",
    artistName: "Мот",
  });
  assert.equal(result.status, "found");
  const searchCalls = fetchCalls
    .map(parseURL)
    .filter((url) => url.pathname === "/api/search");
  const last = searchCalls[searchCalls.length - 1];
  assert.equal(last.searchParams.get("track_name"), "Не Бруклин");
  assert.equal(last.searchParams.get("artist_name"), "Мот");
});

test("real example: Лепс long title resolves via the prefix ladder", async () => {
  route = (raw) => {
    const params = parseURL(raw).searchParams;
    if (raw.includes("/api/get")) return new Response("", { status: 404 });
    const q = params.get("q") ?? "";
    if (
      params.get("track_name") === "Я поднимаю руки" ||
      q === "Я поднимаю руки Григорий Лепс"
    ) {
      return jsonResponse([
        {
          ...trackFixture,
          track_name: "Я поднимаю руки",
          artist_name: "Григорий Лепс",
          duration: 226,
        },
      ]);
    }
    return jsonResponse([]);
  };
  const result = await makeClient().lookup({
    trackName: "Я поднимаю руки хочу тебе сдаться",
    artistName: "Григорий Лепс",
  });
  assert.equal(result.status, "found");
  const last = parseURL(fetchCalls[fetchCalls.length - 1]);
  const q = last.searchParams.get("q") ?? "";
  assert.ok(
    q === "Я поднимаю руки Григорий Лепс" ||
      last.searchParams.get("track_name") === "Я поднимаю руки",
    `unexpected winning request: ${fetchCalls[fetchCalls.length - 1]}`,
  );
});
