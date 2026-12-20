// D9 polish regression — navigation roots, accessible controls, hit targets,
// and token-only visual surfaces.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const read = (rel) => readFileSync(path.join(root, rel), "utf8");
const app = read("src/App.tsx");
const workspace = read("src/ui/creative/CreativeWorkspace.tsx");
const appCss = read("src/App.css");
const settingsCss = read("src/styles/settings.css");
const creativeCss = read("src/styles/creative.css");

function lastRuleBody(css, selector) {
  let from = 0;
  let body = null;
  while (true) {
    const at = css.indexOf(`\n${selector} {`, from);
    if (at === -1) break;
    const open = css.indexOf("{", at);
    const end = css.indexOf("}", open);
    body = css.slice(open + 1, end);
    from = end + 1;
  }
  assert.ok(body !== null, `rule ${selector} must exist`);
  return body;
}

test("1. clicking the active Library/Playlists sidebar item returns to root", () => {
  assert.match(
    app,
    /if \(view === "library"\) \{\s*\/\/ Clicking the already-active section[\s\S]*?if \(activePanel === "library"\) \{\s*setOpenAlbumKey\(null\);\s*setOpenArtistKey\(null\);/,
  );
  assert.match(
    app,
    /if \(view === "playlists"\) \{\s*if \(activePanel === "playlists"\) \{\s*setOpenPlaylistId\(null\);\s*setAddToPlaylistTrackId\(null\);/,
  );
  assert.match(app, /\}, \[activePanel(?:, applyMode)?\]\);/);
});

test("2. Creative Studio inputs expose accessible names and a focusable scroll region", () => {
  for (const label of [
    "Выбрать цвет палитры",
    "HEX цвет палитры",
    "Атмосфера и свет",
    "Свечение активного слова",
    "Уменьшить движение",
  ]) {
    assert.match(workspace, new RegExp(`aria-label="${label}"`), `missing aria-label ${label}`);
  }
  assert.match(workspace, /className="creative-workspace-scroll"\s+tabIndex=\{0\}\s+aria-label="Параметры творческой студии"/);
  assert.match(creativeCss, /\.creative-workspace-scroll:focus-visible\s*\{[\s\S]*?outline:\s*2px solid var\(--color-focus\)/);
});

test("3. interactive hit targets meet the D9 minimum without changing the visual size", () => {
  assert.match(lastRuleBody(appCss, ".progress-track"), /height:\s*24px/);
  assert.match(
    lastRuleBody(appCss, ".progress-track::before"),
    /top:\s*50%[\s\S]*?height:\s*3px[\s\S]*?translateY\(-50%\)/,
  );
  assert.match(lastRuleBody(appCss, ".progress-fill"), /top:\s*50%[\s\S]*?height:\s*3px/);
  assert.match(lastRuleBody(appCss, ".library-folder-remove"), /width:\s*24px;[\s\S]*?height:\s*24px/);
  assert.match(lastRuleBody(appCss, ".library-sort-button"), /min-height:\s*24px/);
  assert.match(
    lastRuleBody(appCss, ".library-row-main-button"),
    /align-self:\s*stretch;[\s\S]*?justify-content:\s*center/,
  );
  assert.match(lastRuleBody(appCss, ".source-switch"), /min-height:\s*26px/);
  assert.match(lastRuleBody(creativeCss, ".creative-slider input[type=\"range\"]"), /height:\s*24px/);
  assert.match(lastRuleBody(creativeCss, ".creative-color-picker"), /width:\s*32px;[\s\S]*?height:\s*32px/);
  assert.match(lastRuleBody(creativeCss, ".creative-toggle input"), /width:\s*20px;[\s\S]*?height:\s*20px/);
});

test("4. player, settings previews and album placeholder stay token-only", () => {
  for (const [name, css] of [["App.css", appCss], ["settings.css", settingsCss]]) {
    const withoutComments = css.replace(/\/\*[\s\S]*?\*\//g, "");
    assert.equal(
      /#[0-9a-fA-F]{3,8}\b|rgba?\(/.test(withoutComments),
      false,
      `${name} must not contain hardcoded colors outside tokens/themes`,
    );
  }
  assert.match(appCss, /linear-gradient\(135deg, var\(--color-accent-deep\), var\(--color-accent\) 52%, var\(--kay-color-ice-400\)\)/);
  assert.match(settingsCss, /\.settings-theme-preview\.light\s*\{\s*background:\s*var\(--kay-color-violet-50\)/);
  assert.match(appCss, /inset 0 1px 0 var\(--color-app-sheen\)/);
});
