// D7.2 — Playlists UX, management and persistence regression tests.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import {
  formatTotalDuration,
  playlistTotalDurationMs,
  sortResolvedPlaylistEntries,
} from "../../src/player/playlist-view.ts";
import {
  addTrackToPlaylist,
  createPlaylist,
  emptyPlaylistsDocument,
  moveEntry,
  removeEntry,
} from "../../src/player/playlists.ts";
import { createPlaylistsController } from "../../src/player/playlist-controller.ts";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const read = (rel) => readFileSync(path.join(root, rel), "utf8");
const appSource = read("src/App.tsx");
const addDialog = read("src/ui/components/PlaylistAddTracksDialog.tsx");
const appCss = read("src/App.css");

const entry = (entryId, track) => ({ entryId, trackId: track?.id ?? entryId, track });

test("D7 playlist sort: manual order, title, artist, duration and missing last", () => {
  const entries = [
    entry("e1", { id: "t1", path: "/m/b.mp3", title: "Beta", artist: "Zed", durationMs: 200_000 }),
    entry("e2", null),
    entry("e3", { id: "t3", path: "/m/a.mp3", title: "Alpha", artist: "Amy", durationMs: 90_000 }),
    entry("e4", { id: "t4", path: "/m/c.mp3", title: "Gamma", artist: "Amy", durationMs: null }),
  ];
  assert.deepEqual(
    sortResolvedPlaylistEntries(entries, "manual").map((item) => item.entryId),
    ["e1", "e2", "e3", "e4"],
  );
  assert.deepEqual(
    sortResolvedPlaylistEntries(entries, "title").map((item) => item.entryId),
    ["e3", "e1", "e4", "e2"],
  );
  assert.deepEqual(
    sortResolvedPlaylistEntries(entries, "artist").map((item) => item.entryId),
    ["e3", "e4", "e1", "e2"],
  );
  assert.deepEqual(
    sortResolvedPlaylistEntries(entries, "duration").map((item) => item.entryId),
    ["e3", "e1", "e4", "e2"],
  );
  // Source array is never mutated.
  assert.deepEqual(entries.map((item) => item.entryId), ["e1", "e2", "e3", "e4"]);
});

test("D7 playlist total duration ignores unknown/missing tracks and formats h:mm:ss", () => {
  const total = playlistTotalDurationMs([
    entry("e1", { id: "a", path: "/a", title: "A", artist: "X", durationMs: 65_000 }),
    entry("e2", { id: "b", path: "/b", title: "B", artist: "X", durationMs: null }),
    entry("e3", null),
    entry("e4", { id: "c", path: "/c", title: "C", artist: "X", durationMs: 3_600_000 }),
  ]);
  assert.equal(total, 3_665_000);
  assert.equal(formatTotalDuration(total), "1:01:05");
  assert.equal(formatTotalDuration(65_000), "1:05");
  assert.equal(formatTotalDuration(0), "—");
  assert.equal(formatTotalDuration(Number.NaN), "—");
});

test("D7 playlist controller preserves CRUD reorder and restart hydration", async () => {
  let stored = emptyPlaylistsDocument();
  const calls = [];
  const makeTransport = () => {
    let counter = 0;
    return {
      invoke: async (command, args) => {
        calls.push(command);
        if (command === "playlists_get") {
          return { status: "loaded", document: JSON.parse(JSON.stringify(stored)) };
        }
        if (command === "playlists_set") {
          stored = JSON.parse(JSON.stringify(args.document));
          return null;
        }
        return null;
      },
      onError: () => {},
      onNotice: () => {},
      onLoadStateChange: () => {},
      onStateChange: () => {},
    };
  };
  let controller = createPlaylistsController(makeTransport());
  await controller.load();
  const created = await controller.create("Road Trip", "For the road");
  assert.ok(created);
  await controller.addTrack(created.id, "track-a");
  await controller.addTrack(created.id, "track-b");
  await controller.addTrack(created.id, "track-c");
  let state = controller.getState();
  let playlist = state.playlists[0];
  assert.equal(playlist.entries.length, 3);
  const secondEntry = playlist.entries[1].entryId;
  controller.moveEntryIn(playlist.id, secondEntry, -1);
  await new Promise((resolve) => setTimeout(resolve, 0));
  state = controller.getState();
  playlist = state.playlists[0];
  assert.deepEqual(
    playlist.entries.map((e) => e.trackId),
    ["track-b", "track-a", "track-c"],
  );
  controller.removeEntryFrom(playlist.id, playlist.entries[0].entryId);
  await new Promise((resolve) => setTimeout(resolve, 0));
  await controller.rename(playlist.id, "Road Trip 2", "Updated");
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(stored.playlists[0].name, "Road Trip 2");

  // Simulate application restart: a fresh controller hydrates the persisted doc.
  const restarted = createPlaylistsController(makeTransport());
  await restarted.load();
  assert.equal(restarted.getState().playlists.length, 1);
  assert.equal(restarted.getState().playlists[0].name, "Road Trip 2");
  assert.equal(restarted.getState().playlists[0].description, "Updated");
  assert.deepEqual(
    restarted.getState().playlists[0].entries.map((e) => e.trackId),
    ["track-a", "track-c"],
  );
  // Delete still only touches the playlist document.
  await restarted.remove(restarted.getState().playlists[0].id);
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(stored.playlists.length, 0);
});

test("D7 pure playlist model supports duplicate entries and missing entries safely", () => {
  const env = { nowMs: () => 100, makeId: (() => { let c = 0; return () => `id-${++c}`; })() };
  let doc = emptyPlaylistsDocument();
  doc = createPlaylist(doc, "Mix", null, env).state;
  doc = addTrackToPlaylist(doc, "id-1", "missing", env).state;
  doc = addTrackToPlaylist(doc, "id-1", "missing", env).state;
  assert.equal(doc.playlists[0].entries.length, 2);
  const [first] = doc.playlists[0].entries;
  doc = removeEntry(doc, "id-1", first.entryId, env);
  assert.equal(doc.playlists[0].entries.length, 1);
  assert.equal(doc.playlists[0].entries[0].trackId, "missing");
  assert.equal(moveEntry(doc, "id-1", doc.playlists[0].entries[0].entryId, -1, env), doc);
});

test("D7 Playlist UI exposes overview, hero, actions, sort and add-tracks flow", () => {
  const detailStart = appSource.indexOf("function PlaylistDetail(");
  const detailEnd = appSource.indexOf("function App(");
  const detail = appSource.slice(detailStart, detailEnd);
  assert.match(detail, /PlaylistArtwork/);
  assert.match(detail, /ИГРАТЬ ВСЁ/);
  assert.match(detail, /СЛУЧАЙНО/);
  assert.match(detail, /ДОБАВИТЬ ТРЕКИ/);
  assert.match(detail, /В ОЧЕРЕДЬ/);
  assert.match(detail, /ИЗМЕНИТЬ/);
  assert.match(detail, /УДАЛИТЬ/);
  assert.match(detail, /sortResolvedPlaylistEntries/);
  assert.match(detail, /playlistTotalDurationMs/);
  assert.match(detail, /formatTotalDuration/);
  assert.match(detail, /СОРТИРОВКА/);
  assert.match(detail, /ПЛЕЙЛИСТ ПУСТ/);
  assert.match(detail, /НЕДОСТУПЕН/);
  assert.match(detail, /label="Remove from playlist"/);
  assert.match(detail, /label="Move up"/);
  assert.match(detail, /label="Play next"/);
  // Actions do not disappear for missing entries (existing accessibility contract).
  assert.match(detail, /onClick=\{\(\) => props\.onEntryRemove\(entry\.entryId\)\}/);

  // Overview: cards, artwork, count/duration, sort, loading/error/empty CTA.
  assert.match(appSource, /className="playlist-grid"/);
  assert.match(appSource, /className="playlist-card"/);
  assert.match(appSource, /className="playlist-card-name"/);
  assert.match(appSource, /className="playlist-card-meta"/);
  assert.match(appSource, /playlistOverviewSort/);
  assert.match(appSource, /СОРТИРОВКА/);
  assert.match(appSource, /ЗАГРУЖАЕМ ПЛЕЙЛИСТЫ…/);
  assert.match(appSource, /ПЛЕЙЛИСТОВ ПОКА НЕТ/);
  assert.match(appSource, /setPlaylistModal\(\{ mode: "create" \}\)/);
  assert.match(appSource, /handlePlaylistShuffle/);
  assert.match(appSource, /setPlaylistAddTracksId/);

  // Add-tracks dialog uses the D4 Dialog/Button primitives and allows multiple adds.
  assert.match(addDialog, /<Dialog/);
  assert.match(addDialog, /<Button/);
  assert.match(addDialog, /Поиск треков для добавления в плейлист/);
  assert.match(addDialog, /onAdd\(track\.id\)/);
  assert.match(addDialog, /ДОБАВЛЕНО/);
  assert.match(addDialog, /ГОТОВО/);
  assert.doesNotMatch(addDialog, /window\.confirm\(/);
});

test("D7 playlist CSS has card/hero/dialog styles, compact density and responsive rules", () => {
  assert.match(appCss, /\.playlist-artwork\s*\{/);
  assert.match(appCss, /\.playlist-grid\s*\{/);
  assert.match(appCss, /\.playlist-hero\s*\{/);
  assert.match(appCss, /\.playlist-sort-switch\s*\{/);
  assert.match(appCss, /\[data-density="compact"\] \.playlists-layer \.playlist-track-row/);
  assert.match(appCss, /\.playlist-add-row\s*\{/);
  assert.match(appCss, /@media \(max-width: 640px\)[\s\S]*?\.playlist-hero-art/);
});
