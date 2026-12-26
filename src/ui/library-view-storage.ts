// D6 — Persist Library view preferences (sort key/direction and category).
// UI preference only; the library document itself stays owned by Rust.

import {
  defaultSortDirection,
  type LibrarySortDirection,
  type LibrarySortKey,
} from "../player/library.ts";

export const LIBRARY_VIEW_STORAGE_KEY = "kay_library_view_v2";
const LEGACY_LIBRARY_VIEW_STORAGE_KEY = "kay_library_view_v1";

export type LibraryViewMode = "tracks" | "albums" | "artists";

export interface LibraryViewPrefs {
  sortKey: LibrarySortKey;
  sortDirection: LibrarySortDirection;
  mode: LibraryViewMode;
}

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

const SORT_KEYS: readonly LibrarySortKey[] = [
  "title",
  "artist",
  "album",
  "duration",
  "recent",
];
const MODES: readonly LibraryViewMode[] = ["tracks", "albums", "artists"];

export function defaultLibraryViewPrefs(): LibraryViewPrefs {
  return { sortKey: "recent", sortDirection: "desc", mode: "tracks" };
}

function isSortKey(value: unknown): value is LibrarySortKey {
  return typeof value === "string" && SORT_KEYS.includes(value as LibrarySortKey);
}

function isDirection(value: unknown): value is LibrarySortDirection {
  return value === "asc" || value === "desc";
}

function isMode(value: unknown): value is LibraryViewMode {
  return typeof value === "string" && MODES.includes(value as LibraryViewMode);
}

export function sanitizeLibraryViewPrefs(input: unknown): LibraryViewPrefs {
  const fallback = defaultLibraryViewPrefs();
  if (typeof input !== "object" || input === null) {
    return fallback;
  }
  const record = input as Record<string, unknown>;
  const sortKey = isSortKey(record.sortKey) ? record.sortKey : fallback.sortKey;
  const sortDirection = isDirection(record.sortDirection)
    ? record.sortDirection
    : defaultSortDirection(sortKey);
  const mode = isMode(record.mode) ? record.mode : fallback.mode;
  return { sortKey, sortDirection, mode };
}

function resolveStorage(storage?: StorageLike | null): StorageLike | null {
  if (storage !== undefined) {
    return storage;
  }
  try {
    if (typeof window !== "undefined" && window.localStorage) {
      return window.localStorage;
    }
  } catch {
    // storage may be unavailable
  }
  return null;
}

export function loadLibraryViewPrefs(
  storage?: StorageLike | null,
): LibraryViewPrefs {
  const target = resolveStorage(storage);
  if (!target) {
    return defaultLibraryViewPrefs();
  }
  try {
    const currentRaw = target.getItem(LIBRARY_VIEW_STORAGE_KEY);
    const raw = currentRaw ?? target.getItem(LEGACY_LIBRARY_VIEW_STORAGE_KEY);
    if (!raw) {
      return defaultLibraryViewPrefs();
    }
    const parsed = sanitizeLibraryViewPrefs(JSON.parse(raw));
    // Migrate the old default (title ascending): the library now opens by
    // date added (newest first), preserving the chosen view mode.
    if (currentRaw === null) {
      return { ...parsed, sortKey: "recent", sortDirection: "desc" };
    }
    return parsed;
  } catch {
    return defaultLibraryViewPrefs();
  }
}

export function saveLibraryViewPrefs(
  prefs: LibraryViewPrefs,
  storage?: StorageLike | null,
): boolean {
  const target = resolveStorage(storage);
  if (!target) {
    return false;
  }
  try {
    target.setItem(
      LIBRARY_VIEW_STORAGE_KEY,
      JSON.stringify(sanitizeLibraryViewPrefs(prefs)),
    );
    return true;
  } catch {
    return false;
  }
}
