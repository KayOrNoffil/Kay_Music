// D7 — Persist the user's explicitly pinned lyrics candidate per track.
// Only the candidate reference/metadata is stored here; the lyrics text lives
// once in the existing lyrics cache (lyrics_cache_v2), keyed by the track.

export const LYRICS_SELECTION_STORAGE_KEY = "kay_lyrics_selection_v1";
export const LYRICS_SELECTION_SCHEMA_VERSION = 1;
const MAX_PINNED_TRACKS = 500;

export type PinnedLyricsSyncType = "word" | "line" | "plain" | "instrumental";

export interface PinnedLyricsSelection {
  lrclibId: string;
  source: "LRCLIB";
  trackName: string;
  artistName: string;
  albumName: string | null;
  durationSec: number | null;
  syncType: PinnedLyricsSyncType;
  hasWordSync: boolean;
  selectedAtMs: number;
}

export interface LyricsSelectionDocument {
  schemaVersion: number;
  pins: Record<string, PinnedLyricsSelection>;
}

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export function emptyLyricsSelectionDocument(): LyricsSelectionDocument {
  return { schemaVersion: LYRICS_SELECTION_SCHEMA_VERSION, pins: {} };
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

function canonicalPart(value: string | null | undefined): string {
  return (value ?? "")
    .normalize("NFC")
    .trim()
    .toLowerCase()
    .replace(/\s+/gu, " ");
}

/**
 * Stable lyrics identity for a track. Prefers the Library track id, then the
 * exact path, then normalized metadata. This is only for lyrics pinning and
 * never changes or selects the audio file itself.
 */
export function lyricsTrackIdentity(options: {
  trackId?: string | null;
  trackPath?: string | null;
  trackName?: string | null;
  artistName?: string | null;
  durationMs?: number | null;
}): string {
  const trackId = (options.trackId ?? "").trim();
  if (trackId) {
    return `track:${trackId}`;
  }
  const trackPath = (options.trackPath ?? "").trim();
  if (trackPath) {
    return `path:${trackPath}`;
  }
  const duration =
    typeof options.durationMs === "number" &&
    Number.isFinite(options.durationMs) &&
    options.durationMs > 0
      ? String(Math.round(options.durationMs / 1000))
      : "";
  return `meta:${canonicalPart(options.artistName)}|${canonicalPart(options.trackName)}|${duration}`;
}

function isSyncType(value: unknown): value is PinnedLyricsSyncType {
  return value === "word" || value === "line" || value === "plain" || value === "instrumental";
}

export function sanitizePinnedLyrics(input: unknown): PinnedLyricsSelection | null {
  if (input === null || typeof input !== "object") {
    return null;
  }
  const item = input as Record<string, unknown>;
  if (
    typeof item.lrclibId !== "string" ||
    item.lrclibId.trim().length === 0 ||
    item.source !== "LRCLIB" ||
    typeof item.trackName !== "string" ||
    typeof item.artistName !== "string" ||
    !(item.albumName === null || typeof item.albumName === "string") ||
    !isSyncType(item.syncType) ||
    typeof item.hasWordSync !== "boolean" ||
    typeof item.selectedAtMs !== "number" ||
    !Number.isFinite(item.selectedAtMs)
  ) {
    return null;
  }
  const durationSec =
    typeof item.durationSec === "number" &&
    Number.isFinite(item.durationSec) &&
    item.durationSec > 0
      ? item.durationSec
      : null;
  return {
    lrclibId: item.lrclibId,
    source: "LRCLIB",
    trackName: item.trackName,
    artistName: item.artistName,
    albumName: item.albumName,
    durationSec,
    syncType: item.syncType,
    hasWordSync: item.hasWordSync,
    selectedAtMs: item.selectedAtMs,
  };
}

export function sanitizeLyricsSelection(input: unknown): LyricsSelectionDocument {
  if (input === null || typeof input !== "object") {
    return emptyLyricsSelectionDocument();
  }
  const record = input as Record<string, unknown>;
  if (
    record.schemaVersion !== LYRICS_SELECTION_SCHEMA_VERSION ||
    record.pins === null ||
    typeof record.pins !== "object" ||
    Array.isArray(record.pins)
  ) {
    return emptyLyricsSelectionDocument();
  }
  const pins: Record<string, PinnedLyricsSelection> = {};
  for (const [identity, rawPin] of Object.entries(record.pins as Record<string, unknown>)) {
    const pin = sanitizePinnedLyrics(rawPin);
    if (pin) {
      pins[identity] = pin;
    }
  }
  return { schemaVersion: LYRICS_SELECTION_SCHEMA_VERSION, pins };
}

export function loadLyricsSelection(
  storage?: StorageLike | null,
): LyricsSelectionDocument {
  const target = resolveStorage(storage);
  if (!target) {
    return emptyLyricsSelectionDocument();
  }
  try {
    const raw = target.getItem(LYRICS_SELECTION_STORAGE_KEY);
    if (!raw) {
      return emptyLyricsSelectionDocument();
    }
    return sanitizeLyricsSelection(JSON.parse(raw));
  } catch {
    return emptyLyricsSelectionDocument();
  }
}

export function saveLyricsSelection(
  document: LyricsSelectionDocument,
  storage?: StorageLike | null,
): boolean {
  const target = resolveStorage(storage);
  if (!target) {
    return false;
  }
  try {
    const safe = sanitizeLyricsSelection(document);
    const entries = Object.entries(safe.pins);
    if (entries.length > MAX_PINNED_TRACKS) {
      entries.sort((a, b) => b[1].selectedAtMs - a[1].selectedAtMs);
      safe.pins = Object.fromEntries(entries.slice(0, MAX_PINNED_TRACKS));
    }
    target.setItem(LYRICS_SELECTION_STORAGE_KEY, JSON.stringify(safe));
    return true;
  } catch {
    return false;
  }
}

export function getPinnedLyrics(
  identity: string,
  storage?: StorageLike | null,
): PinnedLyricsSelection | null {
  const document = loadLyricsSelection(storage);
  return document.pins[identity] ?? null;
}

export function setPinnedLyrics(
  identity: string,
  pin: PinnedLyricsSelection,
  storage?: StorageLike | null,
): boolean {
  const safePin = sanitizePinnedLyrics(pin);
  if (!identity || !safePin) {
    return false;
  }
  const document = loadLyricsSelection(storage);
  document.pins[identity] = safePin;
  return saveLyricsSelection(document, storage);
}

export function clearPinnedLyrics(
  identity: string,
  storage?: StorageLike | null,
): boolean {
  const document = loadLyricsSelection(storage);
  if (!(identity in document.pins)) {
    return true;
  }
  delete document.pins[identity];
  return saveLyricsSelection(document, storage);
}
