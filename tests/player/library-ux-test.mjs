// D6 — Library UX regression tests: search, sorting, categories, track table,
// album detail, states, density and token-only styling.

import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const read = (rel) => readFileSync(path.join(root, rel), "utf8");
const appSource = read("src/App.tsx");
const appCss = read("src/App.css");
const tokensCss = read("src/styles/tokens.css");
const libraryStorage = read("src/ui/library-view-storage.ts");
const libraryModel = read("src/player/library.ts");
const artistModel = read("src/player/artist-groups.ts");

test("1. Library toolbar: search, clear, Escape, tabs and persisted prefs", () => {
  assert.match(appSource, /loadLibraryViewPrefs\(\)/);
  assert.match(appSource, /saveLibraryViewPrefs\(\{/);
  assert.match(appSource, /className="library-toolbar"/);
  assert.match(appSource, /ref=\{librarySearchRef\}/);
  assert.match(appSource, /placeholder="Трек, исполнитель или альбом"/);
  assert.match(appSource, /aria-label="Поиск по библиотеке"/);
  assert.match(appSource, /if \(event\.key === "Escape" && libraryQuery\)/);
  assert.match(appSource, /className="library-search-clear"/);
  assert.match(appSource, /label="Очистить поиск"/);
  assert.match(appSource, /librarySearchRef\.current\?\.focus\(\)/);
  // Categories are real model-backed views, no invented favourites.
  for (const label of ["ТРЕКИ", "АЛЬБОМЫ", "ИСПОЛНИТЕЛИ"]) {
    assert.ok(
      new RegExp(`>\\s*${label}\\s*<`).test(appSource),
      `missing tab ${label}`,
    );
  }
  assert.doesNotMatch(appSource, /Избранное|FAVORITES/);
  assert.match(libraryStorage, /kay_library_view_v2/);
  // Search/clear lives inside the toolbar so the layout doesn't jump.
  assert.match(appCss, /\.library-search-clear\s*\{[\s\S]*?position:\s*absolute/);
});

test("2. Sorting: title/artist/album/duration headers with direction indicator", () => {
  for (const key of ["title", "artist", "album", "duration"]) {
    assert.ok(
      appSource.includes(`renderLibrarySortButton("${key}"`),
      `missing sort button ${key}`,
    );
  }
  assert.match(appSource, /librarySortDirection === "asc" \? "↑" : "↓"/);
  assert.match(appSource, /aria-pressed=\{active\}/);
  assert.match(appSource, /Сортировка: \$\{label\}/);
  assert.match(appSource, /defaultSortDirection\(key\)/);
  for (const key of ["title", "artist", "album", "duration", "recent"]) {
    assert.ok(libraryModel.includes(`| "${key}"`), `missing sort key ${key}`);
  }
});

test("3. Track table: columns, truncation, current state and accessible row actions", () => {
  assert.match(appSource, /className="library-table"/);
  assert.match(appSource, /library-table-head/);
  assert.match(appSource, /renderLibraryTableHead\(true\)/);
  assert.match(appSource, /className="library-cell-artist"/);
  assert.match(appSource, /library-cell-album/);
  assert.match(appSource, /className="library-cell-duration"/);
  assert.match(appSource, /className="library-row-sub"/);
  assert.match(appSource, /aria-current=\{current \? "true" : undefined\}/);
  assert.match(appSource, /className="library-art-eq"/);
  assert.match(appSource, /className="library-art-play"/);
  assert.match(appSource, /Сейчас играет/);
  // Row actions use IconButton + tooltip (no native title duplicate).
  const rowActions = appSource.slice(
    appSource.indexOf("const renderLibraryTrackRow"),
    appSource.indexOf("const handleCreatePlaylist"),
  );
  assert.ok((rowActions.match(/<IconButton/g) ?? []).length >= 3);
  for (const tooltip of ["СЛЕДУЮЩИМ", "В ОЧЕРЕДЬ", "В ПЛЕЙЛИСТ"]) {
    assert.ok(rowActions.includes(`tooltip="${tooltip}"`), `missing ${tooltip}`);
  }
  // Long titles truncate via CSS, not clipping the row.
  assert.match(appCss, /\.library-row-title\s*\{[\s\S]*?text-overflow:\s*ellipsis/);
  // Actions appear on hover/focus-within (not a permanent button bar).
  assert.match(
    appCss,
    /\.lib-track \.library-row-side\s*\{[\s\S]*?opacity:\s*0/,
  );
  assert.match(
    appCss,
    /\.library-row\.lib-track:hover \.library-row-side,[\s\S]*?opacity:\s*1/,
  );
  assert.match(appCss, /@media \(hover: none\)[\s\S]*?\.lib-track \.library-row-side\s*\{[\s\S]*?opacity:\s*1/);
});

test("4. Library states: loading, empty, error, no search results, scanning", () => {
  assert.match(appSource, /const \[libraryLoaded, setLibraryLoaded\] = useState\(false\)/);
  assert.match(appSource, /setLibraryLoaded\(true\)/);
  assert.match(appSource, /ЗАГРУЖАЕМ БИБЛИОТЕКУ…/);
  assert.match(appSource, /title="БИБЛИОТЕКА ПУСТА"/);
  assert.match(appSource, /title="НИЧЕГО НЕ НАЙДЕНО"/);
  assert.match(appSource, /title="НЕ УДАЛОСЬ ЗАГРУЗИТЬ БИБЛИОТЕКУ"/);
  assert.match(appSource, /СБРОСИТЬ ПОИСК/);
  assert.match(appSource, /className="library-notice"/);
  assert.match(appSource, /className="library-notice error"/);
  assert.match(appSource, /className="library-spinner"/);
  assert.match(appCss, /\.library-empty\.compact/);
  // Missing album/duration metadata has an explicit placeholder.
  assert.match(appSource, /const albumLabel = display\.album \?\? "—"/);
});

test("5. Albums and Album Detail keep album-only context and play in place", () => {
  assert.match(appSource, /className="album-grid"/);
  assert.match(appSource, /className="album-card"/);
  assert.match(appSource, /ИГРАТЬ АЛЬБОМ/);
  assert.match(appSource, /toTrackSnapshots\(openAlbumTracks\)/);
  assert.match(appSource, /label="Назад к альбомам"/);
  assert.match(appSource, /setOpenAlbumKey\(null\)/);
  // Library playback stays in the Library so now-playing state is visible;
  // no setActivePanel(null) inside the library playback handlers.
  const playBlock = appSource.slice(
    appSource.indexOf("const playTrackInContext"),
    appSource.indexOf("const addToQueue"),
  );
  assert.doesNotMatch(playBlock, /setActivePanel\(null\)/);
  const playAllBlock = appSource.slice(
    appSource.indexOf("const playAllLibrary"),
    appSource.indexOf("// ---------- Player Core P3: playlists"),
  );
  assert.doesNotMatch(playAllBlock, /setActivePanel\(null\)/);
  // Album artwork fallback map is built from the full library (search-safe).
  assert.match(appSource, /buildArtworkByAlbum\(allAlbumCollections\.albums\)/);
});

test("6. Artists category uses real metadata and album/artist detail navigation", () => {
  assert.match(appSource, /buildArtistCollections\(providerFilteredTracks\)/);
  assert.match(artistModel, /displayTrack\(track\)\.artist/);
  assert.match(artistModel, /UNKNOWN ARTIST/);
  assert.match(appSource, /className="artist-grid"/);
  assert.match(appSource, /className="artist-card"/);
  assert.match(appSource, /ИСПОЛНИТЕЛЬ/);
  assert.match(appSource, /label="Назад к исполнителям"/);
  assert.match(appSource, /className="artist-albums"/);
});

test("7. Density: Compact really shrinks rows (padding, gap and artwork)", () => {
  assert.match(
    tokensCss,
    /\[data-density="compact"\]\s+\.library-layer:not\(\.playlists-layer\):not\(\.queue-layer\)\s*\{[\s\S]*?--density-row-padding-y:\s*7px[\s\S]*?--density-row-padding-x:\s*14px[\s\S]*?--density-row-gap:\s*12px[\s\S]*?--density-artwork-size:\s*30px/,
  );
  assert.match(appCss, /\.library-row-art\s*\{[\s\S]*?width:\s*var\(--density-artwork-size\)[\s\S]*?height:\s*var\(--density-artwork-size\)/);
  assert.match(appCss, /\[data-density="compact"\] \.lib-track \.library-row-action/);
});

test("8. CSS/token audit: all var() references resolve and D6 blocks stay token-only", () => {
  const styleDir = path.join(root, "src/styles");
  const cssFiles = [
    path.join(root, "src/App.css"),
    ...readdirSync(styleDir).map((name) => path.join(styleDir, name)),
  ];
  const allCss = cssFiles.map((file) => readFileSync(file, "utf8")).join("\n");
  const defined = new Set(
    [...allCss.matchAll(/(--[a-z0-9-]+)\s*:/gi)].map((m) => m[1]),
  );
  const used = new Set(
    [...allCss.matchAll(/var\((--[a-z0-9-]+)/gi)].map((m) => m[1]),
  );
  const missing = [...used].filter((name) => !defined.has(name));
  assert.deepEqual(missing, [], `undefined CSS variables: ${missing.join(", ")}`);

  const libraryCss = appCss.slice(
    appCss.indexOf(".library-layer {"),
    appCss.indexOf("/* ---- P2: queue panel"),
  );
  const albumCss = appCss.slice(
    appCss.indexOf("/* ---- P4/D6"),
    appCss.indexOf("/* D3 — Settings"),
  );
  for (const [name, block] of [
    ["library", libraryCss],
    ["album", albumCss],
  ]) {
    assert.doesNotMatch(
      block,
      /#[0-9a-fA-F]{3,8}\b|rgba?\(/,
      `${name} CSS must use semantic tokens only`,
    );
  }
  assert.match(libraryCss, /box-shadow:\s*var\(--shadow-card\)/);
});

test("9. Reduced motion covers new library animations", () => {
  assert.match(
    appCss,
    /@media \(prefers-reduced-motion: reduce\)[\s\S]*?\.library-spinner[\s\S]*?\.library-art-eq i/,
  );
});
