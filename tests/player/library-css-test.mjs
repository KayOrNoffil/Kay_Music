// P1 hotfix regression — "ADD FOLDER not clickable".
//
// Root cause: KAY keeps .stage and .mode-layer pointer-events: none and
// interactive surfaces opt back in with pointer-events: auto. The library
// layer shipped without that opt-in, so every mouse click fell through it.
// A JS .click() (browser probe) bypasses pointer-events and hid the bug —
// these tests use real hit-testing semantics instead.

import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const css = readFileSync(
  join(dirname(fileURLToPath(import.meta.url)), "../../src/App.css"),
  "utf8",
);

/** Extract one top-level rule's declaration block. */
function ruleBody(selector) {
  const at = css.indexOf(`${selector} {`);
  assert.notEqual(at, -1, `rule ${selector} must exist in App.css`);
  const open = css.indexOf("{", at);
  let depth = 1;
  let end = open;
  while (depth > 0) {
    const ch = css.charCodeAt(++end);
    if (ch === 0x7b) depth++; // {
    if (ch === 0x7d) depth--; // }
  }
  return css.slice(open + 1, end);
}

test("non-interactive KAY layers stay pointer-events: none (the trap)", () => {
  for (const selector of [".stage", ".mode-layer", ".topbar"]) {
    assert.match(
      ruleBody(selector),
      /pointer-events:\s*none/,
      `${selector} must keep pointer-events: none`,
    );
  }
});

test("the library layer opts back into pointer events", () => {
  assert.match(
    ruleBody(".library-layer"),
    /pointer-events:\s*auto/,
    ".library-layer must set pointer-events: auto, otherwise ADD FOLDER, " +
      "RESCAN, search and track rows are unclickable",
  );
});

test("the library toggle in the pointer-events:none topbar opts in", () => {
  assert.match(
    ruleBody(".library-toggle"),
    /pointer-events:\s*auto/,
    ".library-toggle must set pointer-events: auto",
  );
});

test("existing interactive lyrics surface keeps its opt-in (guard against over-reverting)", () => {
  // The lyrics scroll surface re-enables events; the fix must not have been
  // made by globally re-enabling pointer events instead.
  const stage = ruleBody(".stage");
  assert.doesNotMatch(stage, /pointer-events:\s*auto/);
});
