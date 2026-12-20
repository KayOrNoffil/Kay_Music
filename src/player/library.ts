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

/** Normalize a stored track into display data, falling back to the filename. */
export function displayTrack(track: StoredTrack): TrackDisplay {
  const fileName = fileNameFromPath(track.path);
  const parsed = parseTrackFilename(fileName);
  // P4.2 priority: embedded tags first, filename only fills the gaps.
  const tagTitle = track.title?.trim();
  const tagArtist = track.artist?.trim();
  const title = tagTitle || parsed.title.trim() || fileName;
  const artist = tagArtist || parsed.artist?.trim() || "UNKNOWN ARTIST";
  const album = track.album?.trim() || null;
  const meta = album ? artist + " - " + album : artist;
  return {
    id: track.id,
    title,
    artist,
    album,
    meta,
    durationLabel: formatTrackDuration(track.duration_ms),
    format: track.extension.toUpperCase(),
    sizeLabel: formatTrackSize(track.size_bytes),
  };
}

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
  const collator = new Intl.Collator("en", { sensitivity: "base" });
  // Precompute display data once per track (search + comparator reuse it).
  const entries = tracks.map((track) => ({ track, display: displayTrack(track) }));
  const matched = normalizedQuery
    ? entries.filter(({ track, display }) => {
        const yearText = track.year ? String(track.year) : "";
        return (
          display.title.toLowerCase().includes(normalizedQuery) ||
          display.artist.toLowerCase().includes(normalizedQuery) ||
          (display.album ?? "").toLowerCase().includes(normalizedQuery) ||
          (track.genre ?? "").toLowerCase().includes(normalizedQuery) ||
          yearText.includes(normalizedQuery)
        );
      })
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
    case "recent":
      matched.sort((a, b) => {
        if (a.track.added_at_ms !== b.track.added_at_ms) {
          return factor * (a.track.added_at_ms - b.track.added_at_ms);
        }
        return byTitle(a, b);
      });
      break;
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

/** Localized Library eyebrow: "3 папки · 42 трека". */
export function librarySummaryRu(document: LibraryDocument): string {
  return `${pluralizeRu(document.folders.length, "папка", "папки", "папок")} · ${pluralizeRu(
    document.tracks.length,
    "трек",
    "трека",
    "треков",
  )}`;
}
