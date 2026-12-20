// D5 — Main Shell architecture tests: AppShell, Sidebar, Topbar, Persistent
// Player, Queue Panel, sidebar persistence and shell/CSS integration.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import {
  SIDEBAR_STORAGE_KEY,
  loadSidebarCollapsed,
  saveSidebarCollapsed,
} from "../../src/ui/shell/sidebar-storage.ts";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const read = (rel) => readFileSync(path.join(root, rel), "utf8");
const appSource = read("src/App.tsx");
const appCss = read("src/App.css");
const shellCss = read("src/styles/shell.css");
const shellSource = read("src/ui/shell/AppShell.tsx");
const sidebarSource = read("src/ui/shell/Sidebar.tsx");
const topbarSource = read("src/ui/shell/Topbar.tsx");
const playerSource = read("src/ui/shell/PersistentPlayer.tsx");
const queueSource = read("src/ui/shell/QueuePanel.tsx");
const visualizerSource = read("src/visualizer.ts");

test("1. AppShell is a pure layout container with sidebar/topbar/main/player/queue/overlays", () => {
  assert.match(shellSource, /export interface AppShellProps/);
  assert.match(shellSource, /className="app-shell"/);
  assert.match(shellSource, /data-sidebar=\{sidebarCollapsed \? "collapsed" : "expanded"\}/);
  assert.match(shellSource, /\{sidebar\}/);
  assert.match(shellSource, /className="shell-main"/);
  assert.match(shellSource, /\{background\}/);
  assert.match(shellSource, /\{topbar\}/);
  assert.match(shellSource, /<main className="stage shell-content">\{children\}<\/main>/);
  assert.match(shellSource, /\{player\}/);
  assert.match(shellSource, /\{queuePanel\}/);
  assert.match(shellSource, /\{overlays\}/);
  // No playback/library/queue business logic leaked into AppShell.
  assert.doesNotMatch(shellSource, /invoke\(|queueController|packed|setLibrary|setMode|setQueue/);
});

test("2. App uses the shell and renders each persistent element exactly once", () => {
  assert.match(appSource, /className=\{`app app-shell-root mode-\$\{mode\}`\}/);
  assert.match(appSource, /data-sidebar=\{sidebarCollapsed \? "collapsed" : "expanded"\}/);
  assert.equal((appSource.match(/<AppShell/g) ?? []).length, 1);
  assert.equal((appSource.match(/<Sidebar/g) ?? []).length, 1);
  assert.equal((appSource.match(/<Topbar/g) ?? []).length, 1);
  assert.equal((appSource.match(/<PersistentPlayer/g) ?? []).length, 1);
  assert.equal((appSource.match(/<QueuePanel/g) ?? []).length, 1);
  assert.equal((appSource.match(/<footer className="dock">/g) ?? []).length, 0);
  assert.equal((playerSource.match(/<footer className="dock"/g) ?? []).length, 1);
  assert.match(appSource, /import "\.\/styles\/shell\.css";/);
  // Old hamburger navigation and queue-overlay state are retired.
  assert.doesNotMatch(appSource, /nav-menu-toggle|navMenuOpen|nav-menu-wrap/);
  assert.doesNotMatch(appSource, /activePanel === "queue"/);
  assert.match(appSource, /const \[queueOpen, setQueueOpen\] = useState\(false\)/);
  assert.match(appSource, /const toggleQueue = useCallback/);
});

test("3. Sidebar: persistent nav, active section, collapse, tooltips, settings not duplicated", () => {
  assert.match(sidebarSource, /export type ShellNavView/);
  for (const id of ["player", "library", "playlists", "lyrics", "kinetic"]) {
    assert.ok(sidebarSource.includes(`id: "${id}"`), `missing nav item ${id}`);
  }
  assert.doesNotMatch(sidebarSource, /id: "queue"/);
  assert.match(sidebarSource, /aria-label="Основная навигация"/);
  assert.match(sidebarSource, /aria-current=\{active \? "page" : undefined\}/);
  assert.match(sidebarSource, /aria-expanded=\{!collapsed\}/);
  assert.match(sidebarSource, /<Tooltip key=\{item.id\}/);
  assert.match(sidebarSource, /<Tooltip content=\{toggleLabel\}/);
  assert.match(sidebarSource, /className="sidebar-label"/);
  assert.match(sidebarSource, /className="brand sidebar-brand"/);
  assert.match(shellCss, /\.shell-sidebar\s*\{/);
  assert.match(shellCss, /\[data-sidebar="collapsed"\] \.shell-sidebar \.sidebar-label/);
  assert.match(shellCss, /--shell-sidebar-width:\s*232px/);
  assert.match(shellCss, /--shell-sidebar-width:\s*72px/);
});

test("4. Sidebar collapsed state persists safely", () => {
  const data = new Map();
  const storage = {
    getItem: (key) => (data.has(key) ? data.get(key) : null),
    setItem: (key, value) => data.set(key, String(value)),
  };
  assert.equal(loadSidebarCollapsed(storage), false);
  assert.equal(saveSidebarCollapsed(true, storage), true);
  assert.equal(loadSidebarCollapsed(storage), true);
  assert.ok(data.get(SIDEBAR_STORAGE_KEY));
  storage.setItem(SIDEBAR_STORAGE_KEY, "{bad json");
  assert.equal(loadSidebarCollapsed(storage), false);
  storage.setItem(SIDEBAR_STORAGE_KEY, JSON.stringify({ collapsed: "yes" }));
  assert.equal(loadSidebarCollapsed(storage), false);
  assert.equal(loadSidebarCollapsed(null), false);
  assert.equal(saveSidebarCollapsed(true, null), false);
});

test("5. Topbar: compact section title, Queue and Settings actions", () => {
  assert.match(topbarSource, /className="shell-topbar"/);
  assert.match(topbarSource, /<h1>\{title\}<\/h1>/);
  assert.match(topbarSource, /subtitle/);
  assert.match(topbarSource, /label=\{queueOpen \? "Закрыть очередь" : "Открыть очередь"\}/);
  assert.match(topbarSource, /label="Настройки"/);
  assert.match(topbarSource, /aria-pressed=\{queueOpen\}/);
  assert.match(topbarSource, /aria-pressed=\{settingsOpen\}/);
  assert.match(topbarSource, /<IconButton/);
  assert.match(appSource, /activeView === "kinetic" \? undefined : \(/);
  assert.match(appSource, /onToggleQueue=\{toggleQueue\}/);
  assert.match(appSource, /onToggleSettings=/);
  assert.match(shellCss, /\.shell-topbar\s*\{/);
  assert.match(shellCss, /height:\s*var\(--shell-topbar-height\)/);
});

test("6. Persistent Player is the single dock on every screen and uses existing state", () => {
  assert.match(playerSource, /export interface PersistentPlayerProps/);
  assert.match(playerSource, /className="dock"/);
  assert.match(playerSource, /className="transport"/);
  assert.match(playerSource, /className="progress-wrap"/);
  assert.match(playerSource, /onTogglePlay/);
  assert.match(playerSource, /onSeekClick/);
  assert.match(playerSource, /onChangeVolume/);
  assert.match(playerSource, /onQueueToggle/);
  assert.match(playerSource, /aria-pressed=\{queueOpen\}/);
  // App still owns the single Player Core handlers and refs passed to the dock.
  assert.match(appSource, /progressRef=\{progressRef\}/);
  assert.match(appSource, /timeRef=\{timeRef\}/);
  assert.match(appSource, /onTogglePlay=\{togglePlay\}/);
  assert.match(appSource, /onSeekClick=\{handleSeekClick\}/);
  assert.match(appSource, /onChangeVolume=\{changeVolume\}/);
  assert.match(appSource, /onToggleShuffle=\{\(\) => queueControllerRef\.current\?\.toggleShuffleMode\(\)\}/);
  // No second playback state: shell files never create AudioFrame/PlaybackStatus state.
  for (const source of [playerSource, shellSource, topbarSource, sidebarSource, queueSource]) {
    assert.doesNotMatch(source, /useState<PlaybackStatus|useState<ActiveLoad|createQueueController|useQueueState/);
  }
});

test("7. Queue Panel: right slide-over with Escape, focus restore, preserved state and actions", () => {
  assert.match(queueSource, /className=\{open \? "queue-panel open" : "queue-panel"\}/);
  assert.match(queueSource, /aria-label="Очередь"/);
  assert.match(queueSource, /aria-hidden=\{!open\}/);
  assert.match(queueSource, /tabIndex=\{-1\}/);
  assert.match(queueSource, /event\.key === "Escape"/);
  assert.match(queueSource, /previousFocusRef/);
  assert.match(queueSource, /panelRef\.current\?\.focus\(\)/);
  assert.match(queueSource, /previousFocusRef\.current\?\.focus\?\.\(\)/);
  assert.match(queueSource, /onClear/);
  assert.match(queueSource, /onPlayItem/);
  assert.match(queueSource, /onMoveUp/);
  assert.match(queueSource, /onMoveDown/);
  assert.match(queueSource, /onRemove/);
  assert.match(appSource, /queueState=\{queueUiState\}/);
  assert.match(appSource, /rows=\{queueRows\}/);
  assert.match(appSource, /onClose=\{\(\) => setQueueOpen\(false\)\}/);
  assert.match(shellCss, /\.queue-panel\s*\{/);
  assert.match(shellCss, /transform:\s*translateX\(calc\(100% \+ 16px\)\)/);
  assert.match(shellCss, /\.queue-panel\.open\s*\{/);
  assert.match(shellCss, /bottom:\s*92px/);
  assert.match(appSource, /if \(queueOpen\) \{\s*setQueueOpen\(false\);\s*return;\s*\}/);
});

test("8. Main content keeps all existing screens mounted/hidden and KINETIC exits via Sidebar", () => {
  assert.match(appSource, /hidden=\{activePanel !== "library"\}/);
  assert.match(appSource, /hidden=\{activePanel !== "playlists"\}/);
  assert.match(appSource, /hidden=\{activePanel !== "settings"\}/);
  assert.match(appSource, /activeView === "kinetic" \? undefined/);
  assert.match(appSource, /<SettingsPanel/);
  assert.match(appSource, /onNavigate=\{handleNavigate\}/);
  assert.match(appSource, /applyMode\(view\)/);
  assert.match(appSource, /className="kinetic-chrome-actions"/);
  assert.match(appSource, /label="Настройки"/);
  assert.match(appSource, /label=\{queueOpen \? "Закрыть очередь" : "Открыть очередь"\}/);
});

test("9. Shell layout is responsive and does not change Canvas/KINETIC rendering logic", () => {
  assert.match(shellCss, /@media \(max-width: 1180px\)/);
  assert.match(shellCss, /@media \(max-width: 1024px\)/);
  assert.match(shellCss, /@media \(max-width: 780px\)/);
  assert.match(shellCss, /\.app-shell \.dock\s*\{[\s\S]*?left:\s*calc\(var\(--shell-sidebar-width\) \+ 16px\)/);
  assert.match(shellCss, /\.app-shell \.stage\s*\{/);
  assert.match(shellCss, /\.app-shell \.visual-canvas\s*\{/);
  // Canvas now observes its own CSS box so shell/sidebar changes resize it without reload.
  assert.match(visualizerSource, /ResizeObserver/);
  assert.match(visualizerSource, /resizeObserver\.observe\(canvas\)/);
  assert.match(visualizerSource, /resizeObserver\?\.disconnect\(\)/);
  // Old standalone visual mode switch CSS/tests remain untouched; new shell uses Sidebar.
  assert.match(appCss, /\.topbar\s*\{[\s\S]*?pointer-events:\s*none/);
  assert.match(appCss, /\.dock\s*\{/);
});
