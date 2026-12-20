// Persistent lyrics cache for KAY Music M3
// Stores LRCLIB lookup results in localStorage for restoration after app restart.
// Format: { key: { data, expiry, source, syncType, retrievedAt, version } }
//
// Version 2 (runtime recovery Phase 1):
// - Uses a versioned storage key so incompatible legacy entries are never read
//   as valid hits. Legacy entries are left untouched on disk.
// - Only entries whose lyrics payload actually contains usable content may be
//   returned as cache hits. Poisoned/empty "found" entries are rejected and
//   ignored, forcing a real lookup.
// - Expiration is stored as an absolute timestamp and compared correctly.
// - Empty or malformed results are never written to the cache.

import { validateSyncedLyricsTiming } from "./lyrics-sync-validation.ts";

const CACHE_PREFIX = "kay_lyrics_";
const CACHE_STORAGE_KEY = "lyrics_cache_v2";
const LEGACY_CACHE_STORAGE_KEY = "lyrics_cache";
// Version 3 (K2.8.1): lyric entries now carry enhanced-LRC word timings. Bumping
// the version invalidates entries written before K2.8.1, which would otherwise
// keep a track in synthetic timing for the whole 7 day TTL.
// Version 4 (Batch 5 / QA-015): Unicode-safe cache keys. Old ASCII-sanitized
// keys could collide for distinct non-Latin tracks; bumping the schema makes
// ambiguous pre-v4 entries miss instead of serving wrong lyrics.
const CACHE_SCHEMA_VERSION = 4;
const CACHE_TTL_DAYS = 7; // 7 days TTL
const CACHE_TTL_MS = CACHE_TTL_DAYS * 24 * 60 * 60 * 1000;
const MAX_CACHE_ENTRIES = 50; // hard limit to prevent localStorage overflow

interface LyricsCacheEntry {
  data: any;
  /** Absolute Unix ms timestamp after which this entry is expired. */
  expiry: number;
  source: string;
  syncType: string;
  retrievedAt: number;
  version: number;
}

/** Returns true when a LyricsData payload has content that can be displayed. */
function hasUsableLyricsContent(data: any): boolean {
  if (!data || typeof data !== "object") {
    return false;
  }
  if (typeof data.plain === "string" && data.plain.trim().length > 0) {
    return true;
  }
  if (Array.isArray(data.lines)) {
    return data.lines.some(
      (line: any) =>
        line !== null &&
        typeof line === "object" &&
        typeof line.text === "string" &&
        line.text.trim().length > 0 &&
        typeof line.startTime === "number" &&
        Number.isFinite(line.startTime) &&
        line.startTime >= 0,
    );
  }
  return false;
}

/** Extract the duration (seconds) stored as the last part of a v4 cache key. */
export function durationSecondsFromCacheKey(key: string): number | null {
  const prefix = `${CACHE_PREFIX}v${CACHE_SCHEMA_VERSION}:`;
  if (typeof key !== "string" || !key.startsWith(prefix)) {
    return null;
  }
  const parts = key.slice(prefix.length).split("|");
  if (parts.length !== 5) {
    return null;
  }
  const raw = parts[4];
  if (!/^\d+$/.test(raw)) {
    return null;
  }
  const seconds = Number(raw);
  return Number.isFinite(seconds) && seconds > 0 ? seconds : null;
}

function isTimingCompatible(data: any, durationSec?: number | null): boolean {
  const lines = Array.isArray(data?.lines) ? data.lines : [];
  const validation = validateSyncedLyricsTiming(lines, durationSec ?? null);
  return validation.valid;
}

/** Schema/expiry/content envelope without timing validation. */
function isCacheEnvelopeUsable(entry: any): entry is LyricsCacheEntry {
  return (
    entry !== null &&
    typeof entry === "object" &&
    entry.version === CACHE_SCHEMA_VERSION &&
    typeof entry.expiry === "number" &&
    Number.isFinite(entry.expiry) &&
    hasUsableLyricsContent(entry.data)
  );
}

/** Returns true when an entry belongs to the current schema, has usable
 *  content and its timed lyrics fit the known duration (if any). */
function isCacheEntryUsable(
  entry: any,
  durationSec?: number | null,
): entry is LyricsCacheEntry {
  return (
    isCacheEnvelopeUsable(entry) &&
    isTimingCompatible(entry.data, durationSec)
  );
}

/** Legacy (unversioned) entries are only migrated when they are safe to reuse. */
function isLegacyEntryUsable(entry: any): boolean {
  return (
    entry !== null &&
    typeof entry === "object" &&
    typeof entry.expiry === "number" &&
    Number.isFinite(entry.expiry) &&
    !isStale(entry) &&
    hasUsableLyricsContent(entry.data) &&
    isTimingCompatible(entry.data, null)
  );
}

/**
 * Canonicalize one metadata component without lossy ASCII folding:
 * NFC normalization makes canonically equivalent Unicode strings identical,
 * lowercasing is Unicode-aware, whitespace is collapsed, and all letters /
 * digits in any script are preserved.
 */
function canonicalCachePart(value: string | null | undefined): string {
  return (value ?? "")
    .normalize("NFC")
    .trim()
    .toLowerCase()
    .replace(/\s+/gu, " ");
}

/** Generate a Unicode-safe, collision-resistant cache key from lookup options. */
function generateCacheKey(options: {
  trackName: string;
  artistName?: string;
  albumName?: string;
  durationMs?: number;
  version?: string;
}): string {
  const parts = [
    canonicalCachePart(options.trackName),
    canonicalCachePart(options.artistName),
    canonicalCachePart(options.albumName),
    canonicalCachePart(options.version),
    typeof options.durationMs === "number" &&
    Number.isFinite(options.durationMs) &&
    options.durationMs > 0
      ? String(Math.round(options.durationMs / 1000))
      : "",
  ];
  // encodeURIComponent keeps every Unicode character distinguishable inside a
  // single localStorage key and escapes the "|" separator.
  return `${CACHE_PREFIX}v${CACHE_SCHEMA_VERSION}:${parts
    .map((part) => encodeURIComponent(part))
    .join("|")}`;
}

function readStoredObject(storageKey: string): Record<string, any> | null {
  if (typeof window === "undefined") {
    return null;
  }
  try {
    const data = window.localStorage.getItem(storageKey);
    if (!data) {
      return null;
    }
    const parsed = JSON.parse(data) as Record<string, any> | null;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return null;
    }
    return parsed;
  } catch (e) {
    // Corrupt or unavailable storage: treat as empty. Never throw to callers.
    return null;
  }
}

/** Retrieve all cache entries from localStorage, migrating safe legacy entries. */
function getAllCacheEntries(): Map<string, any> {
  if (typeof window === "undefined") {
    return new Map();
  }

  const current = readStoredObject(CACHE_STORAGE_KEY);
  if (current) {
    return new Map(Object.entries(current));
  }

  // No versioned cache yet. Migrate only legacy entries that are still valid
  // and contain usable lyrics. Poisoned/empty legacy entries are ignored.
  const legacy = readStoredObject(LEGACY_CACHE_STORAGE_KEY);
  const migrated = new Map<string, any>();
  if (legacy) {
    for (const [key, entry] of Object.entries(legacy)) {
      if (!isLegacyEntryUsable(entry)) {
        continue;
      }
      migrated.set(key, {
        data: entry.data,
        expiry: entry.expiry,
        source: entry.source,
        syncType: entry.syncType,
        retrievedAt: entry.retrievedAt ?? Date.now(),
        version: CACHE_SCHEMA_VERSION,
      });
    }
  }
  if (migrated.size > 0) {
    saveCacheEntries(migrated);
  }
  return migrated;
}

/** Save cache entries to localStorage. */
function saveCacheEntries(entries: Map<string, any>): void {
  if (typeof window === "undefined") {
    return;
  }
  try {
    const trimmed = trimCacheEntries(entries);
    window.localStorage.setItem(CACHE_STORAGE_KEY, JSON.stringify(Object.fromEntries(trimmed)));
  } catch (e) {
    // localStorage might be full; ignore error
  }
}

/** Trim cache entries if exceeding max limit, keeping the newest expirations. */
function trimCacheEntries(entries: Map<string, any>): Map<string, any> {
  if (entries.size <= MAX_CACHE_ENTRIES) {
    return entries;
  }
  const sorted = [...entries].sort(
    (a, b) => (a[1]?.expiry ?? 0) - (b[1]?.expiry ?? 0),
  );
  const kept = sorted.slice(sorted.length - MAX_CACHE_ENTRIES);
  return new Map(kept);
}

/** Check if a key should be removed based on the trim list. */
function shouldRemove(key: string, sorted: [string, any][], toRemove: number): boolean {
  for (let i = 0; i < toRemove; i++) {
    if (sorted[i]?.[0] === key) {
      return true;
    }
  }
  return false;
}

/** Internal remove without re-saving (caller saves separately). */
function removeCacheEntryInternal(key: string): void {
  if (typeof window !== "undefined") {
    try {
      window.localStorage.removeItem(key);
    } catch (e) {
      // ignore
    }
  }
}

/** Clean expired entries from the cache. */
function cleanExpiredEntries(entries: Map<string, any>): Map<string, any> {
  const cleaned = new Map<string, any>();
  for (const [key, entry] of entries) {
    if (!isStale(entry)) {
      cleaned.set(key, entry);
    }
  }
  return cleaned;
}

/** Add or update a cache entry. Returns false when the payload is not cacheable
 *  or its timed lyrics are invalid for the known duration. */
function addCacheEntry(
  key: string,
  data: any,
  source: string,
  syncType: string,
  durationSec?: number | null,
): boolean {
  if (!hasUsableLyricsContent(data)) {
    return false;
  }
  const effectiveDuration =
    typeof durationSec === "number" && Number.isFinite(durationSec) && durationSec > 0
      ? durationSec
      : durationSecondsFromCacheKey(key);
  if (!isTimingCompatible(data, effectiveDuration)) {
    return false;
  }
  const entries = getAllCacheEntries();
  const now = Date.now();
  entries.set(key, {
    data,
    expiry: now + CACHE_TTL_MS,
    source,
    syncType,
    retrievedAt: now,
    version: CACHE_SCHEMA_VERSION,
  });
  saveCacheEntries(entries);
  return true;
}

/** Retrieve a cache entry. Invalid, incompatible or expired entries are rejected.
 *  A targeted entry whose timed lyrics no longer pass validation is removed
 *  individually; valid entries in the same cache are left untouched. */
function getCacheEntry(key: string): { data: any; source: string; syncType: string; expiry: number } | null {
  const entries = getAllCacheEntries();
  const entry = entries.get(key);
  if (!entry) {
    return null;
  }
  if (!isCacheEnvelopeUsable(entry)) {
    // Poisoned/empty/malformed entry: reject without treating it as a hit.
    return null;
  }
  const keyDuration = durationSecondsFromCacheKey(key);
  if (!isTimingCompatible(entry.data, keyDuration)) {
    removeCacheEntry(key);
    return null;
  }
  if (isStale(entry)) {
    removeCacheEntry(key);
    return null;
  }
  return {
    data: entry.data,
    source: entry.source,
    syncType: entry.syncType,
    expiry: entry.expiry,
  };
}

/** Check if a cache entry is stale (expired or malformed). */
function isStale(entry: { expiry?: number } | null | undefined): boolean {
  if (
    entry === null ||
    entry === undefined ||
    typeof entry.expiry !== "number" ||
    !Number.isFinite(entry.expiry)
  ) {
    return true;
  }
  return Date.now() > entry.expiry;
}

/** Remove a cache entry. */
function removeCacheEntry(key: string): void {
  const entries = getAllCacheEntries();
  entries.delete(key);
  saveCacheEntries(entries);
}

/** Clear all cache entries (current versioned cache and legacy cache). */
function clearAllCache(): void {
  if (typeof window === "undefined") {
    return;
  }
  try {
    // Also clear any orphaned per-key entries from earlier implementations.
    const keys: string[] = [];
    for (let i = 0; i < window.localStorage.length; i++) {
      const key = window.localStorage.key(i);
      if (key && key.startsWith(CACHE_PREFIX)) {
        keys.push(key);
      }
    }
    window.localStorage.removeItem(CACHE_STORAGE_KEY);
    window.localStorage.removeItem(LEGACY_CACHE_STORAGE_KEY);
    for (const key of keys) {
      try {
        window.localStorage.removeItem(key);
      } catch (e) {
        // ignore
      }
    }
  } catch (e) {
    // ignore
  }
}

/** Get valid cache entries (non-expired, current schema, usable lyrics). */
function getValidCacheEntries(): Map<string, { data: any; source: string; syncType: string }> {
  const entries = getAllCacheEntries();
  const valid = new Map<string, { data: any; source: string; syncType: string }>();

  for (const [key, entry] of entries) {
    if (
      !isCacheEntryUsable(entry, durationSecondsFromCacheKey(key)) ||
      isStale(entry)
    ) {
      continue;
    }
    valid.set(key, {
      data: entry.data,
      source: entry.source,
      syncType: entry.syncType,
    });
  }
  return valid;
}

/** Check if the cache has any valid entries. */
function hasValidCache(): boolean {
  return getValidCacheEntries().size > 0;
}

export {
  generateCacheKey,
  canonicalCachePart,
  getAllCacheEntries,
  saveCacheEntries,
  cleanExpiredEntries,
  addCacheEntry,
  getCacheEntry,
  isStale,
  removeCacheEntry,
  clearAllCache,
  hasValidCache,
  getValidCacheEntries,
  hasUsableLyricsContent,
  MAX_CACHE_ENTRIES,
  CACHE_STORAGE_KEY,
  LEGACY_CACHE_STORAGE_KEY,
  CACHE_SCHEMA_VERSION,
  trimCacheEntries,
  shouldRemove,
  removeCacheEntryInternal
};
