// D8 — Persistence adapter for Creative Mode settings.
// Separate from kay_appearance_v1 so Everyday appearance stays untouched.

import {
  CREATIVE_STORAGE_KEY,
  createDefaultCreativeSettings,
  sanitizeCreativeSettings,
  type CreativeSettings,
} from "./creative-settings.ts";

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

export function loadCreativeSettings(
  storage?: StorageLike | null,
): CreativeSettings {
  const target = resolveStorage(storage);
  if (!target) {
    return createDefaultCreativeSettings();
  }
  try {
    const raw = target.getItem(CREATIVE_STORAGE_KEY);
    if (!raw) {
      return createDefaultCreativeSettings();
    }
    return sanitizeCreativeSettings(JSON.parse(raw));
  } catch {
    return createDefaultCreativeSettings();
  }
}

export function saveCreativeSettings(
  settings: CreativeSettings,
  storage?: StorageLike | null,
): boolean {
  const target = resolveStorage(storage);
  if (!target) {
    return false;
  }
  try {
    const safe = sanitizeCreativeSettings(settings);
    target.setItem(CREATIVE_STORAGE_KEY, JSON.stringify(safe));
    return true;
  } catch {
    return false;
  }
}
