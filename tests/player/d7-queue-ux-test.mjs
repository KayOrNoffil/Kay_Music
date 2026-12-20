// D7.3 — Queue UX (Up Next reorder/drag, play shuffled, clear confirm) tests.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import {
  createQueueState,
  enqueue,
  moveItemTo,
  selectCurrent,
} from "../../src/player/queue.ts";
import { createQueueController } from "../../src/player/queue-controller.ts";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const read = (rel) => readFileSync(path.join(root, rel), "utf8");
const queuePanel = read("src/ui/shell/QueuePanel.tsx");
const appSource = read("src/App.tsx");
const appCss = read("src/App.css");

const snap = (name) => ({
  id: `track-${name}`,
  path: `/m/${name}.mp3`,
  title: name,
  artist: "Artist",
});

function env() {
  let counter = 0;
  return {
    random: () => 0.5,
    nowMs: () => 1000,
    makeId: () => `item-${++counter}`,
  };
}

test("D7 moveItemTo reorders Up Next preserving item identities and current track", () => {
  const e = env();
  let state = enqueue(createQueueState(), [snap("a"), snap("b"), snap("c"), snap("d")], "library", e);
  state = selectCurrent(state, "item-1"); // current = a
  const currentBefore = state.currentItemId;
  // Move d (index 3) after b -> order [a, d, b, c]? target index 1 is clamped to cursor+1 = 1, final index 1 => [a,d,b,c].
  state = moveItemTo(state, "item-4", 1);
  assert.equal(state.currentItemId, currentBefore);
  assert.equal(state.cursor, 0);
  assert.deepEqual(state.order, ["item-1", "item-4", "item-2", "item-3"]);
  assert.deepEqual(state.items.map((item) => item.itemId), ["item-1", "item-4", "item-2", "item-3"]);
  // Current item itself can never be moved.
  assert.equal(moveItemTo(state, currentBefore, 3), state);
  // Moving before current is constrained to the Up Next region.
  state = moveItemTo(state, "item-3", 0);
  assert.equal(state.order[0], currentBefore);
  assert.deepEqual(state.order, ["item-1", "item-3", "item-4", "item-2"]);
});

test("D7 moveItemTo preserves duplicate track occurrences and shuffle order mirroring", () => {
  const e = env();
  let state = enqueue(createQueueState(), [snap("a"), snap("a"), snap("b")], "library", e);
  // No current item yet: any index is valid.
  state = moveItemTo(state, "item-3", 0);
  assert.deepEqual(state.order, ["item-3", "item-1", "item-2"]);
  assert.deepEqual(state.items.map((item) => item.itemId), ["item-3", "item-1", "item-2"]);
  assert.equal(state.items[0].trackId, "track-b");
  assert.equal(state.items[1].trackId, "track-a");
  assert.equal(state.items[2].trackId, "track-a");

  // Shuffle on: order changes, logical items array is untouched and current stays.
  let shuffled = enqueue(
    { ...createQueueState(), shuffle: true },
    [snap("x"), snap("y"), snap("z")],
    "library",
    e,
  );
  shuffled = selectCurrent(shuffled, "item-4");
  const itemsBefore = shuffled.items.map((item) => item.itemId);
  const next = moveItemTo(shuffled, "item-6", 2);
  assert.equal(next.currentItemId, "item-4");
  assert.equal(next.cursor, 0);
  assert.deepEqual(next.items.map((item) => item.itemId), itemsBefore);
  assert.equal(next.order[0], "item-4");
});

test("D7 queue controller exposes moveItemTo and playShuffled using Player Core", () => {
  const e = env();
  const loads = [];
  const controller = createQueueController({
    loadFile: (p) => {
      loads.push(p);
    },
    restartCurrent: () => {},
    env: e,
  });
  controller.playAll([snap("a"), snap("b"), snap("c")]);
  let state = controller.getState();
  const current = state.currentItemId;
  assert.ok(current);
  controller.moveItemTo("item-3", 1);
  state = controller.getState();
  assert.equal(state.currentItemId, current);
  assert.deepEqual(state.order, ["item-1", "item-3", "item-2"]);

  const loadsBefore = loads.length;
  controller.playShuffled([snap("x"), snap("y"), snap("z")]);
  state = controller.getState();
  assert.equal(state.shuffle, true);
  assert.equal(state.items.length, 3);
  assert.equal(state.order.length, 3);
  assert.ok(state.currentItemId);
  assert.equal(state.items.some((item) => item.itemId === state.currentItemId), true);
  assert.equal(loads.length >= loadsBefore + 1, true);
  // Current is protected from removal; clear keeps it.
  controller.removeFromQueue(state.currentItemId);
  assert.equal(controller.getState().items.length, 3);
  controller.clearQueueItems();
  assert.equal(controller.getState().items.length, 1);
  assert.equal(controller.getState().items[0].itemId, state.currentItemId);
});

test("D7 QueuePanel shows Now Playing, Up Next, drag-and-drop, add menu and confirmed clear wiring", () => {
  assert.match(queuePanel, /queue-now-playing/);
  assert.match(queuePanel, /queue-up-next/);
  assert.match(queuePanel, /СЕЙЧАС ИГРАЕТ/);
  assert.match(queuePanel, /СЕЙЧАС ИГРАЕТ/);
  assert.match(queuePanel, /draggable=\{Boolean\(onMoveItemTo\)\}/);
  assert.match(queuePanel, /onDragStart=/);
  assert.match(queuePanel, /onDragOver=/);
  assert.match(queuePanel, /onDrop=/);
  assert.match(queuePanel, /dataTransfer\.setData\("text\/plain"/);
  assert.match(queuePanel, /onMoveItemTo\(sourceId, targetIndex\)/);
  assert.match(queuePanel, /queue-modes/);
  assert.match(queuePanel, /SHUFFLE/);
  assert.match(queuePanel, /REPEAT/);
  assert.match(queuePanel, /ДОБАВИТЬ В ОЧЕРЕДЬ/);
  assert.match(queuePanel, /addOptions\.albums/);
  assert.match(queuePanel, /addOptions\.playlists/);
  assert.match(queuePanel, /onAddAlbum/);
  assert.match(queuePanel, /onAddPlaylist/);
  assert.match(queuePanel, /onOpenLibrary/);
  assert.match(queuePanel, /onOpenPlayer/);
  // Existing D5 contract remains intact.
  assert.match(queuePanel, /aria-label="Очередь"/);
  assert.match(queuePanel, /aria-hidden=\{!open\}/);
  assert.match(queuePanel, /tabIndex=\{-1\}/);
  assert.match(queuePanel, /event\.key === "Escape"/);
  assert.match(queuePanel, /onClear/);
  assert.match(queuePanel, /onPlayItem/);
  assert.match(queuePanel, /onMoveUp/);
  assert.match(queuePanel, /onMoveDown/);
  assert.match(queuePanel, /onRemove/);

  // App: Clear asks ConfirmDialog before clearing; album/playlist add wired.
  assert.match(appSource, /const handleRequestClearQueue = useCallback/);
  assert.match(appSource, /title: "ОЧИСТИТЬ ОЧЕРЕДЬ"/);
  assert.match(appSource, /queueControllerRef\.current\?\.clearQueueItems\(\)/);
  assert.match(appSource, /onClear=\{handleRequestClearQueue\}/);
  assert.match(appSource, /onMoveItemTo=/);
  assert.match(appSource, /handleAddAlbumToQueue/);
  assert.match(appSource, /handleAddPlaylistToQueueById/);
  assert.match(appSource, /queueAddOptions/);
  assert.match(appSource, /durations=\{durationsById\}/);
  assert.match(appSource, /renderArtwork=/);
  // Album detail can add the whole album to the queue.
  assert.match(appSource, /Добавлено в очередь: \$\{openAlbum\.album\}/);
  assert.match(appSource, /В ОЧЕРЕДЬ/);
  // Queue CSS for D7 surfaces.
  assert.match(appCss, /\.queue-now-card\s*\{/);
  assert.match(appCss, /\.queue-add-menu\s*\{/);
  assert.match(appCss, /\.queue-up-row\.drag-over/);
  assert.match(appCss, /\[data-density="compact"\] \.queue-row/);
});
