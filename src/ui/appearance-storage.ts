// D3 — Persistence adapter for appearance settings.
// Reuses the existing WebView localStorage mechanism already used for queue
// modes (kay_player_modes_v1); no user library/playlist data is touched.

import {
  createDefaultAppearance,
  sanitizeAppearance,
  type AppearanceSettings,
} from "./appearance.ts";

export const APPEARANCE_STORAGE_KEY = "kay_appearance_v1";

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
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
    // storage may be blocked by the WebView privacy settings
  }
  return null;
}

/** Load + validate settings; missing/corrupted/invalid data falls back safely. */
export function loadAppearance(
  storage?: StorageLike | null,
): AppearanceSettings {
  const target = resolveStorage(storage);
  if (!target) {
    return createDefaultAppearance();
  }
  try {
    const raw = target.getItem(APPEARANCE_STORAGE_KEY);
    if (!raw) {
      return createDefaultAppearance();
    }
    return sanitizeAppearance(JSON.parse(raw));
  } catch {
    return createDefaultAppearance();
  }
}

/** Persist validated settings; returns false when storage is unavailable. */
export function saveAppearance(
  settings: AppearanceSettings,
  storage?: StorageLike | null,
): boolean {
  const target = resolveStorage(storage);
  if (!target) {
    return false;
  }
  try {
    const safe = sanitizeAppearance(settings);
    target.setItem(APPEARANCE_STORAGE_KEY, JSON.stringify(safe));
    return true;
  } catch {
    return false;
  }
}
