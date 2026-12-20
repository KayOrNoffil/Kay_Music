import assert from "node:assert/strict";
import { test } from "node:test";
import {
  resolveLyricsDisplay,
  shouldApplyLookupResult,
} from "../../src/lyrics/lyrics-display.ts";

test("successful lookup with plain lyrics resolves to FOUND (never IDLE)", () => {
  const display = resolveLyricsDisplay({
    status: "success",
    data: { plain: "Is this the real life?" },
  });
  assert.equal(display.state, "FOUND");
  assert.equal(display.plain, "Is this the real life?");
  assert.equal(display.lines.length, 0);
  assert.equal(display.hasTimestamps, false);
  assert.equal(display.instrumental, false);
  assert.notEqual(display.state, "IDLE");
});

test("successful lookup with timed lines resolves to FOUND with sanitized lines", () => {
  const display = resolveLyricsDisplay({
    status: "success",
    data: {
      plain: "",
      lines: [
        { text: " line one ", startTime: 0, endTime: 1.5 },
        { text: "line two", startTime: 1.5, endTime: Number.NaN },
        { text: "", startTime: 2 },
        { text: "invalid", startTime: Number.NaN },
      ],
    },
  });
  assert.equal(display.state, "FOUND");
  assert.equal(display.plain, "line one\nline two");
  assert.deepEqual(display.lines, [
    { text: "line one", startTime: 0, endTime: 1.5 },
    { text: "line two", startTime: 1.5 },
  ]);
  assert.equal(display.hasTimestamps, true);
});

test("plain lyrics fallback survives invalid timed lines", () => {
  const display = resolveLyricsDisplay({
    status: "success",
    data: {
      plain: "Plain fallback",
      lines: [
        { text: "invalid", startTime: Number.NaN },
        { text: "also invalid", startTime: -1 },
      ],
    },
  });
  assert.equal(display.state, "FOUND");
  assert.equal(display.plain, "Plain fallback");
  assert.equal(display.lines.length, 0);
  assert.equal(display.hasTimestamps, false);
});

test("successful lookup without usable lyrics resolves to NOT_FOUND", () => {
  for (const data of [undefined, { plain: "", lines: [] }, { plain: "   ", lines: [{ text: " " }] }]) {
    const display = resolveLyricsDisplay({ status: "success", data });
    assert.equal(display.state, "NOT_FOUND");
    assert.equal(display.plain, "");
  }
});

test("cached poisoned payload is not displayed as FOUND", () => {
  const display = resolveLyricsDisplay({
    status: "cached",
    data: { plain: "", lines: [] },
  });
  assert.equal(display.state, "NOT_FOUND");
});

test("cached payload with real lyrics resolves to FOUND", () => {
  const display = resolveLyricsDisplay({
    status: "cached",
    data: { plain: "Cached lyrics", lines: [] },
  });
  assert.equal(display.state, "FOUND");
  assert.equal(display.plain, "Cached lyrics");
});

test("instrumental result maps to INSTRUMENTAL", () => {
  const display = resolveLyricsDisplay({
    status: "success",
    data: { plain: "", lines: [], instrumental: true },
  });
  assert.equal(display.state, "INSTRUMENTAL");
  assert.equal(display.instrumental, true);
  assert.equal(display.hasTimestamps, false);
  assert.equal(display.lines.length, 0);
});

test("not_found and error results map explicitly", () => {
  assert.equal(resolveLyricsDisplay({ status: "not_found" }).state, "NOT_FOUND");
  assert.equal(resolveLyricsDisplay({ status: "error" }).state, "ERROR");
});

test("stale lookup guard rejects disposed, non-LIVE, changed and missing paths", () => {
  const base = {
    disposed: false,
    requestedPath: "/music/a.mp3",
    currentPath: "/music/a.mp3",
    activeSource: "LIVE",
  };

  assert.equal(shouldApplyLookupResult(base), true);
  assert.equal(shouldApplyLookupResult({ ...base, disposed: true }), false);
  assert.equal(shouldApplyLookupResult({ ...base, activeSource: "DEMO" }), false);
  assert.equal(shouldApplyLookupResult({ ...base, currentPath: "/music/b.mp3" }), false);
  assert.equal(shouldApplyLookupResult({ ...base, requestedPath: null }), false);
});
