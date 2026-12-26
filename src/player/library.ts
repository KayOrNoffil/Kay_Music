// Player Core P1: local music library model.
//
// Pure logic only — no Tauri, no React. The Rust side owns scanning and
// persistence (src-tauri/src/library_scan.rs / library_store.rs); this module
// owns the shape the UI renders: display normalization, search, sorting and
// the small helpers App.tsx needs to turn a library row into a playback call.
//
// Metadata policy (P1): tags are not read yet, so titles/artists come from
// the existing filename parser (`src/lyrics/track-metadata.ts`). A file
// without an "Artist - Title" separator keeps its full name as the title and
// shows UNKNOWN ARTIST — we never invent an artist.

import { parseTrackFilename } from "../lyrics/track-metadata.ts";
import { fileNameFromPath } from "../playback.ts";

/** Mirror of `StoredTrack` in src-tauri/src/library_store.rs (serde names). */
export interface StoredTrack {
  id: string;
  path: string;
  size_bytes: number;
  extension: string;
  source_folder: string;
  added_at_ms: number;
  duration_ms: number | null;
  /** P4: raw tag fields - resolution happens in displayTrack. */
  title?: string | null;
  artist?: string | null;
  album?: string | null;
  albumArtist?: string | null;
  track_number?: number | null;
  disc_number?: number | null;
  year?: number | null;
  genre?: string | null;
  artworkKey?: string | null;
  /** Optional provider fields for imported remote tracks (VK Library). */
  providerId?: string | null;
  providerTrackId?: string | null;
  artworkUrl?: string | null;
  available?: boolean | null;
  /** Source-order index for imported provider tracks (0 = newest/first). */
  sourcePosition?: number | null;
  /** VK My Music membership (false after removal from VK, record kept). */
  inMyMusic?: boolean | null;
  /** VK file fingerprint for matching search results to library copies. */
  providerFileId?: string | null;
}

/** True for records imported from a remote provider (currently VK Music). */
export function isVkStoredTrack(track: Pick<StoredTrack, "providerId" | "path">): boolean {
  return track.providerId === "vk" || track.path.startsWith("vk:");
}

export function isSoundcloudStoredTrack(
  track: Pick<StoredTrack, "providerId" | "path">,
): boolean {
  return track.providerId === "soundcloud" || track.path.startsWith("sc:");
}

export type LibraryTrackSource = "local" | "vk" | "soundcloud";

/** Single place that classifies a record into its provider source. */
export function libraryTrackSource(
  track: Pick<StoredTrack, "providerId" | "path">,
): LibraryTrackSource {
  if (isVkStoredTrack(track)) {
    return "vk";
  }
  if (isSoundcloudStoredTrack(track)) {
    return "soundcloud";
  }
  return "local";
}

/** Mirror of `LibraryFolder`. */
export interface LibraryFolder {
  path: string;
  added_at_ms: number;
}

/** Mirror of `LibraryDocument`. */
export interface LibraryDocument {
  schema_version: number;
  folders: LibraryFolder[];
  tracks: StoredTrack[];
}

export const LIBRARY_SCHEMA_VERSION = 1;

export function emptyLibraryDocument(): LibraryDocument {
  return { schema_version: LIBRARY_SCHEMA_VERSION, folders: [], tracks: [] };
}

/** Mirror of `ImportOutcome` from src-tauri/src/lib.rs. */
export interface ImportOutcome {
  added: number;
  updated: number;
  removed: number;
  issues: { path: string; error: string }[];
  document: LibraryDocument;
}

/** Mirror of `LibraryProgress`. */
export interface LibraryProgress {
  folder: string;
  files_found: number;
  dirs_visited: number;
  finished: boolean;
}

/** What the UI renders for one track. */
export interface TrackDisplay {
  id: string;
  title: string;
  artist: string;
  album: string | null;
  meta: string;
  durationLabel: string;
  format: string;
  sizeLabel: string;
}

export function formatTrackSize(sizeBytes: number): string {
  if (!Number.isFinite(sizeBytes) || sizeBytes < 0) {
    return "—";
  }
  if (sizeBytes < 1024) {
    return `${sizeBytes} B`;
  }
  const mb = sizeBytes / (1024 * 1024);
  if (mb < 10) {
    return Number.isInteger(mb) ? `${mb} MB` : `${mb.toFixed(1)} MB`;
  }
  return `${Math.round(mb)} MB`;
}

export function formatTrackDuration(durationMs: number | null): string {
  if (
    typeof durationMs !== "number" ||
    !Number.isFinite(durationMs) ||
    durationMs <= 0
  ) {
    return "--:--";
  }
  const totalSeconds = Math.floor(durationMs / 1000);
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${minutes}:${String(seconds).padStart(2, "0")}`;
}

// Performance: display normalization (filename parsing, formatting) is the
// most-called pure function in the app — every search keystroke touches the
// whole library several times (rows, albums, artists, queue snapshots).
// Track objects are immutable in KAY (every update creates a new object), so
// the normalized result can be memoized by object identity for the lifetime
// of that record without any invalidation bookkeeping.
interface NormTrackEntry {
  display: TrackDisplay;
  titleLower: string;
  artistLower: string;
  albumLower: string;
  genreLower: string;
  yearText: string;
}

const trackEntryCache = new WeakMap<StoredTrack, NormTrackEntry>();

function buildTrackEntry(track: StoredTrack): NormTrackEntry {
  const fileName = fileNameFromPath(track.path);
  const parsed = parseTrackFilename(fileName);
  // P4.2 priority: embedded tags first, filename only fills the gaps.
  const tagTitle = track.title?.trim();
  const tagArtist = track.artist?.trim();
  const title = tagTitle || parsed.title.trim() || fileName;
  const artist = tagArtist || parsed.artist?.trim() || "UNKNOWN ARTIST";
  const album = track.album?.trim() || null;
  const meta = album ? artist + " - " + album : artist;
  const source = libraryTrackSource(track);
  const isRemote = source !== "local";
  const display: TrackDisplay = {
    id: track.id,
    title,
    artist,
    album,
    meta,
    durationLabel: formatTrackDuration(track.duration_ms),
    format:
      source === "vk"
        ? "VK"
        : source === "soundcloud"
          ? "SC"
          : track.extension.toUpperCase(),
    sizeLabel: isRemote ? "—" : formatTrackSize(track.size_bytes),
  };
  return {
    display,
    titleLower: title.toLowerCase(),
    artistLower: artist.toLowerCase(),
    albumLower: (album ?? "").toLowerCase(),
    genreLower: (track.genre ?? "").toLowerCase(),
    yearText: track.year ? String(track.year) : "",
  };
}

function trackEntry(track: StoredTrack): NormTrackEntry {
  const cached = trackEntryCache.get(track);
  if (cached) {
    return cached;
  }
  const entry = buildTrackEntry(track);
  trackEntryCache.set(track, entry);
  return entry;
}

/** Normalize a stored track into display data, falling back to the filename. */
export function displayTrack(track: StoredTrack): TrackDisplay {
  return trackEntry(track).display;
}

// One collator instance for the whole library pipeline instead of a new
// Intl.Collator per sort/search call.
const sortCollator = new Intl.Collator("en", { sensitivity: "base" });

export type LibrarySortKey =
  | "title"
  | "artist"
  | "album"
  | "duration"
  | "recent";

export type LibrarySortDirection = "asc" | "desc";

/** Default direction per sort key: A→Z for names, newest first for dates. */
export function defaultSortDirection(
  sortKey: LibrarySortKey,
): LibrarySortDirection {
  return sortKey === "recent" ? "desc" : "asc";
}

function validDurationMs(track: StoredTrack): number | null {
  const ms = track.duration_ms;
  return typeof ms === "number" && Number.isFinite(ms) && ms > 0 ? ms : null;
}

/**
 * Search + sort over the library for the Library screen.
 *
 * Search matches title, artist, album, genre and year. Sorting is stable and
 * predictable: unknown albums and unknown durations always sort last in both
 * directions, and ties fall back to an alphabetical title comparison.
 * `direction` is optional so existing 3-argument callers keep their behavior
 * (recent defaults to descending, names to ascending).
 */
export function filterAndSortTracks(
  tracks: readonly StoredTrack[],
  query: string,
  sortKey: LibrarySortKey,
  direction?: LibrarySortDirection,
): StoredTrack[] {
  const normalizedQuery = query.trim().toLowerCase();
  const collator = sortCollator;
  // Precompute display + lowercased search fields once per track object
  // (search + comparator reuse them; repeated keystrokes hit the cache).
  const entries = tracks.map((track) => ({ track, display: displayTrack(track), norm: trackEntry(track) }));
  const matched = normalizedQuery
    ? entries.filter(({ norm }) =>
        norm.titleLower.includes(normalizedQuery) ||
        norm.artistLower.includes(normalizedQuery) ||
        norm.albumLower.includes(normalizedQuery) ||
        norm.genreLower.includes(normalizedQuery) ||
        norm.yearText.includes(normalizedQuery),
      )
    : entries;
  const dir = direction ?? defaultSortDirection(sortKey);
  const factor = dir === "desc" ? -1 : 1;
  const byTitle = (a: (typeof entries)[number], b: (typeof entries)[number]) =>
    collator.compare(a.display.title, b.display.title);
  switch (sortKey) {
    case "title":
      matched.sort(
        (a, b) => factor * collator.compare(a.display.title, b.display.title),
      );
      break;
    case "artist":
      matched.sort((a, b) => {
        const byArtist = collator.compare(a.display.artist, b.display.artist);
        return byArtist !== 0 ? factor * byArtist : byTitle(a, b);
      });
      break;
    case "album":
      matched.sort((a, b) => {
        const albumA = a.display.album?.trim() ?? "";
        const albumB = b.display.album?.trim() ?? "";
        if (!albumA && !albumB) return byTitle(a, b);
        if (!albumA) return 1;
        if (!albumB) return -1;
        const byAlbum = collator.compare(albumA, albumB);
        if (byAlbum !== 0) return factor * byAlbum;
        const byArtist = collator.compare(a.display.artist, b.display.artist);
        return byArtist !== 0 ? factor * byArtist : byTitle(a, b);
      });
      break;
    case "duration":
      matched.sort((a, b) => {
        const durA = validDurationMs(a.track);
        const durB = validDurationMs(b.track);
        if (durA === null && durB === null) return byTitle(a, b);
        if (durA === null) return 1;
        if (durB === null) return -1;
        if (durA !== durB) return factor * (durA - durB);
        return byTitle(a, b);
      });
      break;
    case "recent": {
      // KAY-added date. Unknown dates (e.g. SoundCloud library entries that
      // have no KAY added timestamp) always sort last in both directions.
      const knownDate = (track: StoredTrack): number | null =>
        libraryTrackSource(track) !== "soundcloud" &&
        typeof track.added_at_ms === "number" &&
        Number.isFinite(track.added_at_ms) &&
        track.added_at_ms > 0
          ? track.added_at_ms
          : null;
      matched.sort((a, b) => {
        const dateA = knownDate(a.track);
        const dateB = knownDate(b.track);
        if (dateA === null && dateB === null) {
          return byTitle(a, b);
        }
        if (dateA === null) return 1;
        if (dateB === null) return -1;
        if (dateA !== dateB) {
          return factor * (dateA - dateB);
        }
        const posA =
          typeof a.track.sourcePosition === "number"
            ? a.track.sourcePosition
            : null;
        const posB =
          typeof b.track.sourcePosition === "number"
            ? b.track.sourcePosition
            : null;
        if (posA !== null && posB !== null && posA !== posB) {
          // A single VK import shares one added_at timestamp; lower source
          // position = appeared earlier in VK's date-added order (newest first).
          return factor * (posB - posA);
        }
        return byTitle(a, b);
      });
      break;
    }
  }
  return matched.map((entry) => entry.track);
}

/** The IPC call that plays a library track — the same path as drag-and-drop. */
export function playbackRequestFor(track: StoredTrack): {
  command: "load_track";
  uri: string;
} {
  return { command: "load_track", uri: track.path };
}

export function isTrackCurrent(
  track: StoredTrack,
  currentPath: string | null,
): boolean {
  return currentPath !== null && currentPath === track.path;
}

/**
 * Backfills a played track's duration. Returns the same document instance
 * when nothing changes so callers can skip persistence.
 */
export function withTrackDuration(
  document: LibraryDocument,
  trackPath: string,
  durationMs: number | null,
): LibraryDocument {
  if (
    typeof durationMs !== "number" ||
    !Number.isFinite(durationMs) ||
    durationMs <= 0
  ) {
    return document;
  }
  const index = document.tracks.findIndex((track) => track.path === trackPath);
  if (index < 0 || document.tracks[index].duration_ms === durationMs) {
    return document;
  }
  const tracks = document.tracks.map((track) =>
    track.path === trackPath ? { ...track, duration_ms: durationMs } : track,
  );
  return { ...document, tracks };
}

/**
 * Caps how many rows the Library screen renders. A 4600-track folder must
 * not mount ~25k DOM nodes; search narrows the list instead. Returns the
 * visible slice plus the total so the UI can say what was clipped.
 */
export const LIBRARY_RENDER_LIMIT = 300;

export function clipVisibleTracks<T>(
  tracks: readonly T[],
  limit: number = LIBRARY_RENDER_LIMIT,
): { visible: T[]; total: number; clipped: number } {
  return {
    visible: tracks.slice(0, limit),
    total: tracks.length,
    clipped: Math.max(0, tracks.length - limit),
  };
}

/** Short chip label for a folder path. */
export function folderLabel(path: string): string {
  const clean = path.replace(/[\\/]+$/, "");
  const slash = Math.max(clean.lastIndexOf("/"), clean.lastIndexOf("\\"));
  return clean.slice(slash + 1) || clean || path;
}

/** Summary line for the Library header ("3 FOLDERS / 42 TRACKS"). */
export function librarySummary(document: LibraryDocument): string {
  return `${document.folders.length} FOLDER${
    document.folders.length === 1 ? "" : "S"
  } / ${document.tracks.length} TRACK${
    document.tracks.length === 1 ? "" : "S"
  }`;
}

/** Russian plural helper for human-readable counts (1 трек, 2 трека, 5 треков). */
export function pluralizeRu(
  count: number,
  one: string,
  few: string,
  many: string,
): string {
  const mod10 = Math.abs(count) % 10;
  const mod100 = Math.abs(count) % 100;
  let form = many;
  if (mod10 === 1 && mod100 !== 11) {
    form = one;
  } else if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) {
    form = few;
  }
  return `${count} ${form}`;
}

/** Localized Library eyebrow: "3 папки · 42 трека · VK 5". */
export function librarySummaryRu(
  document: LibraryDocument,
  extraVkCount = 0,
): string {
  const base = `${pluralizeRu(document.folders.length, "папка", "папки", "папок")} · ${pluralizeRu(
    document.tracks.length + extraVkCount,
    "трек",
    "трека",
    "треков",
  )}`;
  return extraVkCount > 0 ? `${base} · VK ${extraVkCount}` : base;
}
