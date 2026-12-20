// Motion Polish Phase 1 — regression tests for fast mode switches, reduced
// motion coverage, dialog presence, and selective popover/toast motion.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const read = (rel) => readFileSync(path.join(root, rel), "utf8");
const app = read("src/App.tsx");
const appCss = read("src/App.css");
const shellCss = read("src/styles/shell.css");
const settingsCss = read("src/styles/settings.css");
const creativeCss = read("src/styles/creative.css");
const dialog = read("src/ui/components/Dialog.tsx");
const presence = read("src/ui/components/Presence.tsx");
const packageJson = JSON.parse(read("package.json"));

function lastReducedMotionBlock(css) {
  const marker = "@media (prefers-reduced-motion: reduce)";
  const at = css.lastIndexOf(marker);
  assert.notEqual(at, -1, "reduced-motion block missing");
  const open = css.indexOf("{", at);
  let depth = 1;
  let end = open;
  while (depth > 0) {
    end += 1;
    if (css[end] === "{") depth += 1;
    if (css[end] === "}") depth -= 1;
  }
  return css.slice(open + 1, end);
}

test("1. mode switching uses short base timing, long first entrance, instant keyboard", () => {
  assert.match(app, /data-mode-transition=\{modeTransition\}/);
  assert.match(app, /useState<\s*"initial" \| "quick" \| "instant"/);
  assert.match(app, /origin === "keyboard" \? "instant" : "quick"/);
  assert.match(app, /applyMode\("player", "keyboard"\)/);
  assert.match(app, /applyMode\("lyrics", "keyboard"\)/);
  assert.match(app, /applyMode\("kinetic", "keyboard"\)/);
  assert.match(app, /applyMode\(view\)/);

  const modeLayer = appCss.slice(
    appCss.indexOf(".mode-layer {"),
    appCss.indexOf("}", appCss.indexOf(".mode-layer {")),
  );
  assert.match(modeLayer, /animation:\s*layerIn var\(--duration-base\) var\(--ease-emphasized\) both/);
  const trackCard = appCss.slice(
    appCss.indexOf(".track-card {"),
    appCss.indexOf("}", appCss.indexOf(".track-card {")),
  );
  assert.match(trackCard, /animation:\s*layerIn var\(--duration-base\) var\(--ease-emphasized\) both/);
  assert.match(
    appCss,
    /\.app\[data-mode-transition="initial"\] \.mode-layer\s*\{\s*animation-duration:\s*var\(--duration-layer\)/,
  );
  assert.match(
    appCss,
    /\.app\[data-mode-transition="initial"\] \.track-card\s*\{\s*animation-duration:\s*var\(--duration-layer-slow\)/,
  );
  assert.match(
    appCss,
    /\.app\[data-mode-transition="instant"\] \.mode-layer,\s*\.app\[data-mode-transition="instant"\] \.track-card\s*\{\s*animation:\s*none;/,
  );
});

test("2. reduced motion covers shell, cards, dialogs, popovers, toasts and Creative", () => {
  const appReduced = lastReducedMotionBlock(appCss);
  for (const selector of [
    ".mode-layer",
    ".track-card",
    ".library-spinner",
    ".library-art-eq i",
    ".library-now",
    ".toast",
    ".toast.leaving",
    ".queue-add-menu",
    ".modal-backdrop",
    ".modal-card",
    ".artist-card",
    ".album-card",
    ".playlist-card",
    ".volume-popover",
    ".queue-panel",
  ]) {
    if ([".queue-panel"].includes(selector)) continue;
    assert.ok(appReduced.includes(selector), `App.css reduced block missing ${selector}`);
  }
  assert.match(appReduced, /animation:\s*none/);
  assert.match(appReduced, /transition:\s*none/);

  const shellReduced = lastReducedMotionBlock(shellCss);
  for (const selector of [
    ".shell-sidebar",
    ".shell-main",
    ".queue-panel",
    ".queue-panel.open",
    ".sidebar-item",
    ".shell-icon-button",
  ]) {
    assert.ok(shellReduced.includes(selector), `shell.css reduced block missing ${selector}`);
  }
  const settingsReduced = lastReducedMotionBlock(settingsCss);
  assert.match(settingsReduced, /\.settings-option-card/);
  assert.match(settingsReduced, /\.settings-preset-inner/);
  const creativeReduced = lastReducedMotionBlock(creativeCss);
  assert.match(creativeReduced, /\.creative-workspace/);
  assert.match(creativeReduced, /\.experience-switch-button/);
  assert.match(creativeReduced, /\.creative-preset-card/);
});

test("3. dialog presence keeps focus management and blocks closing input", () => {
  assert.match(presence, /export const PRESENCE_EXIT_MS = 160/);
  assert.match(presence, /prefersReducedMotion\(\)/);
  assert.match(presence, /data-state=\{closing \? "closing" : "open"\}/);
  assert.match(presence, /lastChildrenRef/);
  assert.match(presence, /sessionRef/);
  assert.match(dialog, /useDialogPresence\(\)/);
  assert.match(dialog, /focusRestoredRef/);
  assert.match(dialog, /if \(closing\) \{\s*event\.preventDefault\(\);\s*event\.stopPropagation\(\);/);
  assert.match(dialog, /aria-hidden=\{closing \? true : undefined\}/);
  assert.match(dialog, /data-state=\{closing \? "closing" : "open"\}/);
  assert.match(dialog, /previousFocusRef\.current\?\.focus\?\.\(\)/);
  assert.match(dialog, /role="dialog"/);
  assert.match(dialog, /aria-modal="true"/);

  const wrap = (name) =>
    new RegExp(`<Presence open=\\{${name}[^}]*\\}>\\s*\\{[\\s\\S]*?\\{[\\s\\S]*?${name} \\? \\(`, "m");
  assert.match(app, /import \{ Presence \} from "\.\/ui\/components\/Presence"/);
  assert.match(app, /<Presence open=\{addTracksPlaylist !== null\}>/);
  assert.match(app, /<Presence open=\{lyricsCandidatesOpen\}>/);
  assert.match(app, /<Presence open=\{playlistModal !== null\}>/);
  assert.match(app, /<Presence open=\{confirmRequest !== null\}>/);
  void wrap;

  for (const [name, open, component] of [
    ["addTracksPlaylist", "addTracksPlaylist", "PlaylistAddTracksDialog"],
    ["lyricsCandidatesOpen", "lyricsCandidatesOpen", "LyricsCandidatesDialog"],
    ["playlistModal", "playlistModal", "PlaylistModal"],
    ["confirmRequest", "confirmRequest", "ConfirmDialog"],
  ]) {
    const start = app.indexOf(`<Presence open={${open} !== null}>`);
    const alt = app.indexOf(`<Presence open={${open}}>`);
    const at = start !== -1 ? start : alt;
    assert.notEqual(at, -1, `Presence wrapper missing for ${name}`);
    const block = app.slice(at, app.indexOf("</Presence>", at) + 10);
    assert.ok(block.includes(`<${component}`), `${component} must be wrapped in Presence`);
  }

  assert.match(appCss, /\.presence-root,\s*\.presence-session\s*\{\s*display:\s*contents;/);
  assert.match(appCss, /\.presence-root\[data-state="closing"\]\s*\{\s*pointer-events:\s*none;/);
  assert.match(appCss, /@keyframes modal-card-in\s*\{[\s\S]*?opacity:\s*0;[\s\S]*?transform:\s*scale\(0\.97\)/);
  assert.match(appCss, /\.modal-card\s*\{[\s\S]*?animation:\s*modal-card-in var\(--duration-base\)/);
  assert.match(appCss, /\.presence-root\[data-state="closing"\] \.modal-card\s*\{\s*animation:\s*modal-card-out var\(--duration-quick\)/);
  assert.doesNotMatch(
    appCss.slice(appCss.indexOf("@keyframes modal-backdrop-in"), appCss.indexOf("/* ---- P4/D6")),
    /backdrop-filter|blur\(/,
    "modal keyframes must not animate blur",
  );
});

test("4. selective popover/toast motion and no new runtime dependency", () => {
  assert.match(appCss, /@keyframes popover-in/);
  assert.match(appCss, /\.queue-add-menu\s*\{[\s\S]*?animation:\s*popover-in var\(--duration-quick\)/);
  assert.match(appCss, /\.add-to-playlist-popover\s*\{[\s\S]*?animation:\s*popover-in var\(--duration-quick\)/);
  assert.match(appCss, /\.toast\s*\{[\s\S]*?animation:\s*toast-in var\(--duration-quick\)/);
  assert.match(appCss, /\.toast\.leaving\s*\{\s*animation:\s*toast-out var\(--duration-quick\)/);
  assert.match(appCss, /@keyframes toast-out/);
  assert.match(app, /TOAST_EXIT_MS = 160/);
  assert.match(app, /prefersReducedMotion\(\)/);
  assert.match(app, /className=\{toast\.leaving \? "toast leaving" : "toast"\}/);

  const deps = Object.keys(packageJson.dependencies ?? {});
  for (const forbidden of ["motion", "framer-motion", "animejs", "lottie-web", "three", "konva"]) {
    assert.ok(!deps.includes(forbidden), `unexpected runtime dependency ${forbidden}`);
  }
  assert.deepEqual(deps.sort(), [
    "@tauri-apps/api",
    "@tauri-apps/plugin-dialog",
    "@tauri-apps/plugin-opener",
    "react",
    "react-dom",
  ].sort());
});

test("5. Escape closes the topmost popover without dismissing its panel", () => {
  assert.match(
    app,
    /if \(addToPlaylistTrackId !== null\) \{\s*setAddToPlaylistTrackId\(null\);\s*return;\s*\}/,
  );
  assert.match(
    app,
    /if \(volumePinned\) \{\s*setVolumePinned\(false\);\s*return;\s*\}/,
  );
  assert.match(app, /addToPlaylistTrackId,\s*volumePinned,/);
});

