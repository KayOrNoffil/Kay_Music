// D4 — Shared UI primitives: buttons, icon buttons, tooltip, dialog, confirm,
// section header, empty state and real usage in the app.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { buttonClassName } from "../../src/ui/components/button-classes.ts";
import {
  clampTooltipPosition,
  TOOLTIP_SHOW_DELAY_MS,
} from "../../src/ui/components/tooltip-position.ts";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const read = (rel) => readFileSync(path.join(root, rel), "utf8");
const appSource = read("src/App.tsx");
const settingsSource = read("src/ui/SettingsPanel.tsx");
const componentsCss = read("src/styles/components.css");
const tokensCss = read("src/styles/tokens.css");
const buttonSource = read("src/ui/components/Button.tsx");
const iconButtonSource = read("src/ui/components/IconButton.tsx");
const tooltipSource = read("src/ui/components/Tooltip.tsx");
const dialogSource = read("src/ui/components/Dialog.tsx");
const playlistModalSource = read("src/ui/components/PlaylistModal.tsx");
const confirmDialogSource = read("src/ui/components/ConfirmDialog.tsx");
const sectionHeaderSource = read("src/ui/components/SectionHeader.tsx");
const emptyStateSource = read("src/ui/components/EmptyState.tsx");
const queuePanelSource = read("src/ui/shell/QueuePanel.tsx");

test("1. Button maps variants/sizes to tokenized classes and defaults to type=button", () => {
  assert.equal(buttonClassName("primary", "md"), "kay-button");
  assert.equal(buttonClassName("ghost", "md"), "kay-button ghost");
  assert.equal(buttonClassName("danger", "md"), "kay-button ghost danger");
  assert.equal(buttonClassName("secondary", "md"), "kay-button secondary");
  assert.equal(buttonClassName("primary", "sm", "settings-apply"), "kay-button kay-button-sm settings-apply");
  assert.match(buttonSource, /type = "button"/);
  assert.match(buttonSource, /ButtonHTMLAttributes<HTMLButtonElement>/);
  assert.match(buttonSource, /ButtonHTMLAttributes<HTMLButtonElement>/);
  assert.match(read("src/App.css"), /\.kay-button:disabled/);
  // CSS uses tokens and preserves the existing button styling renamed from library-button.
  assert.match(componentsCss, /\.kay-button-sm\s*\{/);
  assert.match(componentsCss, /\.kay-button\.secondary\s*\{/);
  assert.match(componentsCss, /\.kay-button\.secondary[\s\S]*?--color-surface-secondary/);
  assert.match(read("src/App.css"), /\.kay-button \{/);
  assert.doesNotMatch(componentsCss, /#[0-9a-fA-F]{3,8}|rgba?\(/);
});

test("2. Tooltip clamps/flips inside viewport and has accessible delay/focus behavior", () => {
  const viewport = { width: 1000, height: 800 };
  const size = { width: 100, height: 30 };
  const centered = clampTooltipPosition(
    { centerX: 500, top: 300, bottom: 340 },
    size,
    viewport,
  );
  assert.deepEqual(centered, { left: 450, top: 262, side: "top" });

  const leftEdge = clampTooltipPosition(
    { centerX: 10, top: 300, bottom: 340 },
    size,
    viewport,
  );
  assert.equal(leftEdge.left, 8);
  assert.equal(leftEdge.side, "top");

  const rightEdge = clampTooltipPosition(
    { centerX: 995, top: 300, bottom: 340 },
    size,
    viewport,
  );
  assert.equal(rightEdge.left, 892);

  const nearTop = clampTooltipPosition(
    { centerX: 500, top: 4, bottom: 34 },
    size,
    viewport,
  );
  assert.equal(nearTop.side, "bottom");
  assert.ok(nearTop.top >= 8);

  const nearBottom = clampTooltipPosition(
    { centerX: 500, top: 770, bottom: 795 },
    size,
    viewport,
    "bottom",
  );
  assert.equal(nearBottom.side, "top");
  assert.ok(nearBottom.top + size.height <= viewport.height - 8);

  assert.equal(TOOLTIP_SHOW_DELAY_MS, 450);
  assert.match(tooltipSource, /role="tooltip"/);
  assert.match(tooltipSource, /createPortal/);
  assert.match(tooltipSource, /onFocusCapture=\{show\}/);
  assert.match(tooltipSource, /onBlurCapture=\{hide\}/);
  assert.match(tooltipSource, /event\.key === "Escape"/);
  assert.match(componentsCss, /\.kay-tooltip[\s\S]*pointer-events:\s*none/);
  assert.match(componentsCss, /\.kay-tooltip[\s\S]*z-index:\s*var\(--z-tooltip\)/);
  assert.match(tokensCss, /--z-tooltip:\s*100/);
});

test("3. IconButton requires an accessible label and avoids duplicate native title", () => {
  assert.match(iconButtonSource, /Omit<ButtonHTMLAttributes<HTMLButtonElement>, "aria-label" \| "title">/);
  assert.match(iconButtonSource, /label: string/);
  assert.match(iconButtonSource, /aria-label=\{label\}/);
  assert.match(iconButtonSource, /<Tooltip content=\{tooltip\}/);
  assert.match(iconButtonSource, /type = "button"/);
  assert.match(iconButtonSource, /ButtonHTMLAttributes<HTMLButtonElement>/);
  assert.match(componentsCss, /\.kay-icon-button\s*\{/);
  // Migrated IconButtons never pass native title alongside custom tooltip.
  const iconTags = [...appSource.matchAll(/<IconButton[\s\S]*?>/g)].map((m) => m[0]);
  assert.ok(iconTags.length >= 10);
  for (const tag of iconTags) {
    assert.doesNotMatch(tag, /\btitle=/, `IconButton must use tooltip prop, got: ${tag.slice(0, 80)}`);
  }
});

test("4. Dialog owns focus trap, restore, Escape and backdrop close", () => {
  assert.match(dialogSource, /role="dialog"/);
  assert.match(dialogSource, /aria-modal="true"/);
  assert.match(dialogSource, /aria-labelledby=\{labelledBy\}/);
  assert.match(dialogSource, /previousFocusRef/);
  assert.match(dialogSource, /nextFocusIndex\(/);
  assert.match(dialogSource, /event\.key === "Escape"/);
  assert.match(dialogSource, /event\.key === "Tab"/);
  assert.match(dialogSource, /event\.target === event\.currentTarget/);
  assert.match(dialogSource, /initialFocusRef/);
  assert.match(dialogSource, /previousFocusRef\.current\?\.focus\?\.\(\)/);
  assert.match(dialogSource, /selectInitialFocus/);
});

test("5. PlaylistModal preserves dirty-close, Enter=newline, form submit and focus behavior", () => {
  assert.match(playlistModalSource, /<Dialog/);
  assert.match(playlistModalSource, /initialFocusRef=\{nameRef\}/);
  assert.match(playlistModalSource, /selectInitialFocus/);
  assert.match(playlistModalSource, /Закрыть без сохранения/);
  assert.match(playlistModalSource, /resolveModalEnterBehavior\("TEXTAREA"\) === "newline"/);
  assert.match(playlistModalSource, /<form[\s\S]*onSubmit=\{\(event\) => \{\s*event\.preventDefault\(\);\s*void submit\(\);/);
  assert.match(playlistModalSource, /type="submit"/);
  assert.match(playlistModalSource, /double-click protection/);
  assert.match(playlistModalSource, /ВВЕДИТЕ НАЗВАНИЕ ПЛЕЙЛИСТА/);
  assert.match(playlistModalSource, /<Button variant="ghost"/);
});

test("6. ConfirmDialog uses Dialog + Buttons and replaces native window.confirm", () => {
  assert.match(confirmDialogSource, /<Dialog labelledBy=\{titleId\}/);
  assert.match(confirmDialogSource, /<Button variant="ghost"/);
  assert.match(confirmDialogSource, /variant=\{danger \? "danger" : "primary"\}/);
  assert.match(confirmDialogSource, /role|aria|useId\(\)/);
  // Native confirm remains only for the playlist modal dirty-close contract.
  const appConfirms = appSource.match(/window\.confirm\(/g) ?? [];
  assert.equal(appConfirms.length, 0);
  assert.equal((playlistModalSource.match(/window\.confirm\(/g) ?? []).length, 1);
  assert.match(appSource, /<ConfirmDialog/);
  assert.match(appSource, /requestConfirm\(/);
});

test("7. SectionHeader and EmptyState are real, used primitives", () => {
  assert.match(sectionHeaderSource, /className=\{className \? `library-head \$\{className\}` : "library-head"\}/);
  assert.match(sectionHeaderSource, /<p className="eyebrow">/);
  assert.match(sectionHeaderSource, /<h2/);
  assert.match(sectionHeaderSource, /library-actions/);
  assert.match(emptyStateSource, /className=\{className \? `library-empty \$\{className\}` : "library-empty"\}/);
  assert.match(emptyStateSource, /library-empty-title/);
  assert.match(emptyStateSource, /library-empty-copy/);
  const shellContent = `${appSource}\n${queuePanelSource}`;
  assert.ok((shellContent.match(/<SectionHeader/g) ?? []).length >= 2);
  assert.ok((shellContent.match(/<EmptyState/g) ?? []).length >= 4);
});

test("8. Migration is real: shared components are used and legacy duplicated buttons removed", () => {
  assert.match(appSource, /import \{ Button \} from "\.\/ui\/components\/Button"/);
  assert.match(appSource, /import \{ IconButton \} from "\.\/ui\/components\/IconButton"/);
  assert.match(appSource, /import \{ ConfirmDialog \} from "\.\/ui\/components\/ConfirmDialog"/);
  assert.match(appSource, /import \{ PlaylistModal \} from "\.\/ui\/components\/PlaylistModal"/);
  assert.match(appSource, /import \{ SectionHeader \} from "\.\/ui\/components\/SectionHeader"/);
  assert.match(appSource, /import \{ EmptyState \} from "\.\/ui\/components\/EmptyState"/);
  assert.match(settingsSource, /import \{ Button \} from "\.\/components\/Button"/);
  assert.doesNotMatch(appSource, /library-button/);
  assert.doesNotMatch(settingsSource, /library-button/);
  assert.ok((appSource.match(/<Button/g) ?? []).length >= 10);
  assert.ok((appSource.match(/<IconButton/g) ?? []).length >= 10);
  assert.ok((settingsSource.match(/<Button/g) ?? []).length >= 3);
  assert.match(appSource, /import "\.\/styles\/components\.css";/);
  assert.doesNotMatch(appSource, /className="library-empty"/);
});
