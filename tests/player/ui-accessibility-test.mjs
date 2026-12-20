// Batch 6 — UI & accessibility regression tests (QA-020..QA-024).

import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import ts from "typescript";

import {
  installGlobalKeydown,
  nextFocusIndex,
  resolveGlobalShortcut,
  resolveModalEnterBehavior,
} from "../../src/ui/keyboard-shortcuts.ts";
import {
  albumKeyForTrack,
  buildAlbumCollections,
  buildArtworkByAlbum,
  toTrackSnapshots,
} from "../../src/player/album-groups.ts";
import { createQueueController } from "../../src/player/queue-controller.ts";
import {
  emptyPlaylistsDocument,
  createPlaylist,
  addTrackToPlaylist,
  moveEntry,
  removeEntry,
} from "../../src/player/playlists.ts";

const storedTrack = (track) => ({
  size_bytes: 1,
  extension: "mp3",
  source_folder: "/m",
  added_at_ms: 1,
  duration_ms: null,
  ...track,
});

const projectRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../..",
);
const appPath = path.join(projectRoot, "src/App.tsx");
const appSource = readFileSync(appPath, "utf8");
const appAst = ts.createSourceFile(
  "App.tsx",
  appSource,
  ts.ScriptTarget.Latest,
  true,
  ts.ScriptKind.TSX,
);
const playlistModalSource = readFileSync(
  path.join(projectRoot, "src/ui/components/PlaylistModal.tsx"),
  "utf8",
);
const dialogSource = readFileSync(
  path.join(projectRoot, "src/ui/components/Dialog.tsx"),
  "utf8",
);
const componentDirs = [
  path.join(projectRoot, "src/ui/components"),
  path.join(projectRoot, "src/ui/shell"),
];
const componentFiles = componentDirs.flatMap((dir) =>
  readdirSync(dir)
    .filter((name) => name.endsWith(".tsx"))
    .map((name) => path.join(dir, name)),
);
const componentSources = componentFiles.map((file) => ({
  name: path.basename(file),
  source: readFileSync(file, "utf8"),
}));

function nestedButtonsIn(fileName, source) {
  const ast = ts.createSourceFile(
    fileName,
    source,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TSX,
  );
  const tagName = (node) => node.tagName?.getText(ast) ?? "";
  const nested = [];
  function visit(node, insideButton) {
    if (ts.isJsxElement(node)) {
      const isButton = tagName(node.openingElement) === "button";
      if (isButton && insideButton) {
        nested.push(ast.getLineAndCharacterOfPosition(node.getStart(ast)).line + 1);
      }
      for (const child of node.children) visit(child, insideButton || isButton);
      return;
    }
    if (ts.isJsxSelfClosingElement(node)) {
      if (tagName(node) === "button" && insideButton) {
        nested.push(ast.getLineAndCharacterOfPosition(node.getStart(ast)).line + 1);
      }
      return;
    }
    ts.forEachChild(node, (child) => visit(child, insideButton));
  }
  visit(ast, false);
  return nested;
}

test("1. no nested button elements remain in App.tsx and UI components", () => {
  for (const [name, source] of [
    ["App.tsx", appSource],
    ...componentSources.map((entry) => [entry.name, entry.source]),
  ]) {
    const nested = nestedButtonsIn(name, source);
    assert.deepEqual(nested, [], `${name}: nested <button> at lines: ${nested.join(", ")}`);
  }
});

test("2. missing playlist entry can be removed while play is disabled", () => {
  const env = {
    nowMs: () => 1000,
    makeId: (() => {
      let c = 0;
      return () => `id-${++c}`;
    })(),
  };
  let doc = emptyPlaylistsDocument();
  doc = createPlaylist(doc, "Mix", null, env).state;
  doc = addTrackToPlaylist(doc, "id-1", "missing-track", env).state;
  const entries = doc.playlists[0].entries;
  assert.equal(entries.length, 1);
  // Missing track entry has no library track; removeEntry still removes by entryId.
  const removed = removeEntry(doc, "id-1", entries[0].entryId, env);
  assert.equal(removed.playlists[0].entries.length, 0);
});

test("3. missing playlist entry can be reordered (move up/down)", () => {
  const env = {
    nowMs: () => 1000,
    makeId: (() => {
      let c = 0;
      return () => `id-${++c}`;
    })(),
  };
  let doc = emptyPlaylistsDocument();
  doc = createPlaylist(doc, "Mix", null, env).state;
  doc = addTrackToPlaylist(doc, "id-1", "missing-1", env).state;
  doc = addTrackToPlaylist(doc, "id-1", "missing-2", env).state;
  const entries = doc.playlists[0].entries;
  const moved = moveEntry(doc, "id-1", entries[1].entryId, -1, env);
  assert.deepEqual(
    moved.playlists[0].entries.map((e) => e.trackId),
    ["missing-2", "missing-1"],
  );
  // UI source: move/remove actions are not tied to entry.track availability.
  const playlistDetailStart = appSource.indexOf("function PlaylistDetail(");
  const playlistDetailEnd = appSource.indexOf("function App(");
  const detailSource = appSource.slice(playlistDetailStart, playlistDetailEnd);
  const extractButton = (labelText) => {
    const labelAt = detailSource.indexOf(`label="${labelText}"`);
    assert.notEqual(labelAt, -1, `button ${labelText} must exist`);
    const start = detailSource.lastIndexOf("<IconButton", labelAt);
    const end = detailSource.indexOf(">", detailSource.indexOf("tooltip", labelAt));
    return detailSource.slice(start, end + 1);
  };
  const removeButton = extractButton("Remove from playlist");
  assert.equal(/disabled=\{!entry\.track\}/.test(removeButton), false);
  const moveUpButton = extractButton("Move up");
  assert.equal(/entry\.track/.test(moveUpButton), false);
  assert.match(moveUpButton, /disabled=\{index === 0\}/);
});

test("4/5. Enter in description textarea means newline, not modal submit", () => {
  assert.equal(resolveModalEnterBehavior("TEXTAREA"), "newline");
  assert.equal(resolveModalEnterBehavior("textarea"), "newline");
  assert.equal(resolveModalEnterBehavior("INPUT"), "submit");
  assert.match(playlistModalSource, /resolveModalEnterBehavior\("TEXTAREA"\) === "newline"/);
  // Modal card keydown only handles Escape/Tab, never Enter submission.
  assert.equal(/event\.key === "Enter"[\s\S]{0,120}submit\(\)/.test(playlistModalSource), false);
  assert.match(playlistModalSource, /<form[\s\S]*onSubmit=\{\(event\) => \{\s*event\.preventDefault\(\);\s*void submit\(\);/);
  assert.match(playlistModalSource, /type="submit"/);
  assert.match(playlistModalSource, /Закрыть без сохранения/);
  // Focus trap + restore live in the shared Dialog base used by PlaylistModal.
  assert.match(dialogSource, /previousFocusRef\.current\?\.focus\?\.\(\)/);
  assert.match(dialogSource, /nextFocusIndex\(/);
  assert.match(dialogSource, /role="dialog"/);
  assert.match(dialogSource, /aria-modal="true"/);
  assert.match(dialogSource, /event\.key === "Escape"/);
  assert.match(playlistModalSource, /<Dialog/);
});

test("6-10. global shortcuts are suppressed in inputs, textarea, select, contentEditable and modal", () => {
  const base = { key: "1", modalOpen: false };
  assert.equal(resolveGlobalShortcut(base), "player");
  assert.equal(resolveGlobalShortcut({ ...base, key: "2" }), "lyrics");
  assert.equal(resolveGlobalShortcut({ ...base, key: "3" }), "kinetic");
  assert.equal(
    resolveGlobalShortcut({ ...base, key: " ", code: "Space" }),
    "togglePlay",
  );
  assert.equal(
    resolveGlobalShortcut({ ...base, targetTagName: "INPUT" }),
    null,
  );
  assert.equal(
    resolveGlobalShortcut({ ...base, targetTagName: "TEXTAREA" }),
    null,
  );
  assert.equal(
    resolveGlobalShortcut({ ...base, targetTagName: "SELECT" }),
    null,
  );
  assert.equal(
    resolveGlobalShortcut({ ...base, targetIsContentEditable: true }),
    null,
  );
  assert.equal(resolveGlobalShortcut({ ...base, modalOpen: true }), null);
  assert.equal(resolveGlobalShortcut({ ...base, ctrlKey: true }), null);
  assert.equal(resolveGlobalShortcut({ ...base, metaKey: true }), null);
  assert.equal(resolveGlobalShortcut({ ...base, altKey: true }), null);
  // Normal Space outside controls still toggles playback.
  assert.equal(
    resolveGlobalShortcut({ key: " ", code: "Space", modalOpen: false }),
    "togglePlay",
  );
});

test("11. global keydown registration is cleaned up and not duplicated on remount", () => {
  const listeners = new Set();
  const target = {
    addEventListener: (type, listener) => {
      assert.equal(type, "keydown");
      listeners.add(listener);
    },
    removeEventListener: (type, listener) => {
      assert.equal(type, "keydown");
      listeners.delete(listener);
    },
  };
  const handler = () => {};
  const cleanup1 = installGlobalKeydown(target, handler);
  assert.equal(listeners.size, 1);
  cleanup1();
  assert.equal(listeners.size, 0);
  cleanup1(); // idempotent
  const cleanup2 = installGlobalKeydown(target, handler);
  assert.equal(listeners.size, 1);
  cleanup2();
  assert.equal(listeners.size, 0);
  assert.equal(nextFocusIndex(0, 3, false), 1);
  assert.equal(nextFocusIndex(2, 3, false), 0);
  assert.equal(nextFocusIndex(0, 3, true), 2);
});

test("12. album track context only queues that album (Next stays inside)", () => {
  const tracks = [
    { id: "a1", path: "/m/albumA/1.mp3", title: "A1", artist: "Artist", album: "Album A" },
    { id: "a2", path: "/m/albumA/2.mp3", title: "A2", artist: "Artist", album: "Album A" },
    { id: "b1", path: "/m/albumB/1.mp3", title: "B1", artist: "Artist", album: "Album B" },
  ].map(storedTrack);
  const collections = buildAlbumCollections(tracks);
  const albumA = collections.albums.find((g) => g.album === "Album A");
  assert.ok(albumA);
  const snapshots = toTrackSnapshots(albumA.tracks);
  const loaded = [];
  const controller = createQueueController({
    loadFile: (p) => {
      loaded.push(p);
      return { ok: true, path: p, loadId: loaded.length };
    },
    restartCurrent: () => {},
  });
  // Start from second track in Album Detail: queue context is album A only.
  controller.playFromList(snapshots, "a2");
  const state = controller.getState();
  assert.deepEqual(
    state.items.map((item) => item.track.id),
    ["a2", "a1"],
  );
  assert.equal(state.items.some((item) => item.track.id === "b1"), false);
  // Confirm and Next stays within Album A (wraps only if repeat all; ends with off).
  controller.handlePlaybackStatus({
    running: true,
    source: "LIVE",
    loadId: 1,
    trackPath: "/m/albumA/2.mp3",
  });
  controller.next();
  assert.equal(loaded[loaded.length - 1], "/m/albumA/1.mp3");
  const load2 = loaded.length;
  controller.handlePlaybackStatus({
    running: true,
    source: "LIVE",
    loadId: 2,
    trackPath: "/m/albumA/1.mp3",
  });
  controller.next();
  assert.equal(loaded.length, load2, "Repeat Off at album end must not leak into Album B");
});

test("13. Play Album queues exactly the selected album", () => {
  const tracks = [
    { id: "a1", path: "/m/A/1.mp3", title: "A1", artist: "Artist", album: "A" },
    { id: "a2", path: "/m/A/2.mp3", title: "A2", artist: "Artist", album: "A" },
    { id: "b1", path: "/m/B/1.mp3", title: "B1", artist: "Artist", album: "B" },
  ].map(storedTrack);
  const collections = buildAlbumCollections(tracks);
  const albumB = collections.albums.find((g) => g.album === "B");
  const loaded = [];
  const controller = createQueueController({
    loadFile: (p) => {
      loaded.push(p);
      return { ok: true, path: p, loadId: loaded.length };
    },
    restartCurrent: () => {},
  });
  controller.playAll(toTrackSnapshots(albumB.tracks));
  assert.deepEqual(
    controller.getState().items.map((item) => item.track.id),
    ["b1"],
  );
  assert.equal(controller.getState().items.length, 1);
});

test("14. Shuffle inside Album Detail never leaves the album context", () => {
  const tracks = [
    { id: "a1", path: "/m/A/1.mp3", title: "A1", artist: "Artist", album: "A" },
    { id: "a2", path: "/m/A/2.mp3", title: "A2", artist: "Artist", album: "A" },
    { id: "a3", path: "/m/A/3.mp3", title: "A3", artist: "Artist", album: "A" },
    { id: "b1", path: "/m/B/1.mp3", title: "B1", artist: "Artist", album: "B" },
  ].map(storedTrack);
  const albumA = buildAlbumCollections(tracks).albums.find((g) => g.album === "A");
  let seed = 7;
  const env = {
    random: () => {
      seed = (seed * 1664525 + 1013904223) % 4294967296;
      return seed / 4294967296;
    },
    nowMs: () => 1000,
    makeId: (() => {
      let c = 0;
      return () => `item-${++c}`;
    })(),
  };
  const controller = createQueueController({
    loadFile: (p) => ({ ok: true, path: p, loadId: 1 }),
    restartCurrent: () => {},
    env,
  });
  controller.playAll(toTrackSnapshots(albumA.tracks));
  controller.toggleShuffleMode();
  const state = controller.getState();
  assert.equal(state.shuffle, true);
  assert.equal(state.order.length, 3);
  for (const itemId of state.order) {
    const item = state.items.find((candidate) => candidate.itemId === itemId);
    assert.ok(item.track.path.startsWith("/m/A/"));
  }
  assert.equal(controller.getState().items.some((i) => i.track.id === "b1"), false);
});

test("15. untagged tracks are not merged into one fake UNKNOWN ALBUM", () => {
  const tracks = [
    { id: "u1", path: "/m/u1.mp3", title: "Single One", artist: "Same Artist", album: null },
    { id: "u2", path: "/m/u2.mp3", title: "Single Two", artist: "Same Artist", album: null },
    { id: "a1", path: "/m/a1.mp3", title: "Al", artist: "Same Artist", album: "Real Album" },
    { id: "a2", path: "/m/a2.mp3", title: "Al2", artist: "Another", album: "Real Album" },
  ].map(storedTrack);
  const collections = buildAlbumCollections(tracks);
  assert.equal(collections.untagged.length, 2);
  assert.deepEqual(
    collections.untagged.map((t) => t.id),
    ["u1", "u2"],
  );
  assert.equal(
    collections.albums.some((g) => g.album === "UNKNOWN ALBUM"),
    false,
  );
  assert.equal(collections.albums.length, 2);
  assert.equal(albumKeyForTrack(tracks[0]), null);
  assert.equal(albumKeyForTrack(tracks[2]), "Same Artist||Real Album");
  assert.equal(collections.albums.every((g) => g.tracks.every((t) => t.album)), true);

  // Album artwork fallback map contains only real album grouping keys, with
  // actual artwork file keys as values.
  const withArt = [
    { ...tracks[2], artworkKey: "real-art.png" },
    { ...tracks[3], artworkKey: "other-art.png" },
  ];
  const albums = buildAlbumCollections(withArt).albums;
  const map = buildArtworkByAlbum(albums);
  assert.equal(map.get("Same Artist||Real Album"), "real-art.png");
  assert.equal(map.has("Same Artist||UNKNOWN ALBUM"), false);
});
