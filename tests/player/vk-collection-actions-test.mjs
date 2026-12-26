// VK Music Actions UI contract checks (no React runtime needed).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const appSource = readFileSync(new URL("../../src/App.tsx", import.meta.url), "utf8");
const searchSource = readFileSync(
  new URL("../../src/ui/VkSearchPanel.tsx", import.meta.url),
  "utf8",
);
const libRs = readFileSync(
  new URL("../../src-tauri/src/lib.rs", import.meta.url),
  "utf8",
);

test("search UI exposes add/remove My Music actions with loading states", () => {
  assert.match(searchSource, /В МОЮ МУЗЫКУ/);
  assert.match(searchSource, /УБРАТЬ ИЗ VK/);
  assert.match(searchSource, /В МОЕЙ МУЗЫКЕ/);
  assert.match(searchSource, /ДОБАВЛЯЕМ…/);
  assert.match(searchSource, /УБИРАЕМ…/);
  assert.match(searchSource, /disabled=\{Boolean\(pending\)\}/);
  assert.match(searchSource, /vkCollectionStateFor/);
});

test("App routes add/remove via backend commands with confirmation and guards", () => {
  assert.match(appSource, /invoke<VkLibraryAddOutcomeDto>\("vk_collection_add"/);
  assert.match(appSource, /invoke<VkLibraryRemoveOutcomeDto>\(\s*"vk_collection_remove"/);
  assert.match(appSource, /requestConfirm\(\{/);
  assert.match(
    appSource,
    /Локальные файлы KAY, очередь и плейлисты не изменятся/,
  );
  assert.match(appSource, /vkActionPendingRef\.current\[key\]/);
  assert.match(appSource, /vk-collection-row-action/);
});

test("backend registers collection commands and guards actions", () => {
  assert.match(libRs, /vk_collection_state/);
  assert.match(libRs, /vk_collection_add/);
  assert.match(libRs, /vk_collection_remove/);
  assert.match(libRs, /begin_action/);
  assert.match(libRs, /finish_action/);
});
