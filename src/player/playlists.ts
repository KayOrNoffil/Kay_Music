// Player Core P3.0 — pure playlist model.
//
// No Tauri, no React. Every operation is a pure function over immutable
// state; time/ids are injected through PlaylistEnv for deterministic tests.
//
// Identity rules:
// - A playlist entry has its own `entryId`; the same track may appear in a
//   playlist several times (explicit user action), and reorder/remove target
//   ENTRIES, not bare track ids.
// - Deleting a playlist never touches audio files or Library tracks.
// - Entries reference tracks by the existing Library track id. Missing
//   Library tracks stay referenced (a playlist can recover when the file
//   reappears after a rescan) and are reported by the selector.

export type PlaylistSortKey = "name" | "recent" | "created";

export interface PlaylistEntry {
  entryId: string;
  trackId: string;
}

export interface Playlist {
  id: string;
  name: string;
  description: string | null;
  entries: PlaylistEntry[];
  createdAtMs: number;
  updatedAtMs: number;
}

/** Mirror of the Rust persistence document (playlists.json). */
export interface PlaylistsDocument {
  /** camelCase: mirrors the serde contract of playlists_store.rs. */
  schemaVersion: number;
  playlists: Playlist[];
}

export interface PlaylistEnv {
  nowMs: () => number;
  makeId: () => string;
}

export const DEFAULT_PLAYLIST_ENV: PlaylistEnv = {
  nowMs: () => Date.now(),
  makeId: () =>
    typeof crypto !== "undefined" && "randomUUID" in crypto
      ? crypto.randomUUID()
      : `pl-${Date.now()}-${Math.random().toString(16).slice(2)}`,
};

export const PLAYLISTS_SCHEMA_VERSION = 1;

export const MAX_PLAYLIST_NAME_LENGTH = 120;
export const MAX_PLAYLIST_DESCRIPTION_LENGTH = 500;

export function emptyPlaylistsDocument(): PlaylistsDocument {
  return { schemaVersion: PLAYLISTS_SCHEMA_VERSION, playlists: [] };
}

/**
 * Runtime validation of a persisted playlists document. A parseable JSON
 * with the wrong schema/version or broken required fields is corruption, not
 * an empty list. Unknown extra fields are ignored by the format.
 */
export function isPlaylistsDocument(value: unknown): value is PlaylistsDocument {
  if (value === null || typeof value !== "object") {
    return false;
  }
  const document = value as Partial<PlaylistsDocument>;
  if (document.schemaVersion !== PLAYLISTS_SCHEMA_VERSION) {
    return false;
  }
  if (!Array.isArray(document.playlists)) {
    return false;
  }
  for (const playlist of document.playlists) {
    if (playlist === null || typeof playlist !== "object") {
      return false;
    }
    const item = playlist as Partial<Playlist>;
    if (
      typeof item.id !== "string" ||
      typeof item.name !== "string" ||
      (item.description !== null &&
        item.description !== undefined &&
        typeof item.description !== "string") ||
      typeof item.createdAtMs !== "number" ||
      !Number.isFinite(item.createdAtMs) ||
      typeof item.updatedAtMs !== "number" ||
      !Number.isFinite(item.updatedAtMs) ||
      !Array.isArray(item.entries)
    ) {
      return false;
    }
    for (const entry of item.entries) {
      if (entry === null || typeof entry !== "object") {
        return false;
      }
      const candidate = entry as Partial<PlaylistEntry>;
      if (
        typeof candidate.entryId !== "string" ||
        typeof candidate.trackId !== "string"
      ) {
        return false;
      }
    }
  }
  return true;
}

/** Name must be non-empty after trimming; returns the trimmed name or null. */
export function validatePlaylistName(name: string): string | null {
  const trimmed = name.trim();
  if (trimmed.length === 0) {
    return null;
  }
  return trimmed.slice(0, MAX_PLAYLIST_NAME_LENGTH);
}

export function validatePlaylistDescription(
  description: string,
): string | null {
  const trimmed = description.trim();
  if (trimmed.length === 0) {
    return null;
  }
  return trimmed.slice(0, MAX_PLAYLIST_DESCRIPTION_LENGTH);
}

export function createPlaylist(
  state: PlaylistsDocument,
  name: string,
  description: string | null,
  env: PlaylistEnv = DEFAULT_PLAYLIST_ENV,
): { state: PlaylistsDocument; playlist: Playlist | null; error: string | null } {
  const validName = validatePlaylistName(name);
  if (!validName) {
    return { state, playlist: null, error: "PLAYLIST NAME IS REQUIRED" };
  }
  const now = env.nowMs();
  const playlist: Playlist = {
    id: env.makeId(),
    name: validName,
    description: validatePlaylistDescription(description ?? ""),
    entries: [],
    createdAtMs: now,
    updatedAtMs: now,
  };
  return {
    state: { ...state, playlists: [...state.playlists, playlist] },
    playlist,
    error: null,
  };
}

export function renamePlaylist(
  state: PlaylistsDocument,
  playlistId: string,
  name: string,
  description: string | null | undefined,
  env: PlaylistEnv = DEFAULT_PLAYLIST_ENV,
): { state: PlaylistsDocument; error: string | null } {
  const validName = validatePlaylistName(name);
  if (!validName) {
    return { state, error: "PLAYLIST NAME IS REQUIRED" };
  }
  let changed = false;
  const playlists = state.playlists.map((playlist) => {
    if (playlist.id !== playlistId) {
      return playlist;
    }
    const nextDescription =
      description === undefined
        ? playlist.description
        : validatePlaylistDescription(description ?? "");
    if (playlist.name === validName && playlist.description === nextDescription) {
      return playlist;
    }
    changed = true;
    return {
      ...playlist,
      name: validName,
      description: nextDescription,
      updatedAtMs: env.nowMs(),
    };
  });
  return changed
    ? { state: { ...state, playlists }, error: null }
    : { state, error: "PLAYLIST NOT FOUND" };
}

/** Deleting a playlist touches only the playlist document. */
export function deletePlaylist(
  state: PlaylistsDocument,
  playlistId: string,
): PlaylistsDocument {
  const playlists = state.playlists.filter((playlist) => playlist.id !== playlistId);
  if (playlists.length === state.playlists.length) {
    return state;
  }
  return { ...state, playlists };
}

/** Append a track occurrence. Duplicates are allowed by design. */
export function addTrackToPlaylist(
  state: PlaylistsDocument,
  playlistId: string,
  trackId: string,
  env: PlaylistEnv = DEFAULT_PLAYLIST_ENV,
): { state: PlaylistsDocument; error: string | null } {
  let added = false;
  const playlists = state.playlists.map((playlist) => {
    if (playlist.id !== playlistId) {
      return playlist;
    }
    added = true;
    return {
      ...playlist,
      entries: [
        ...playlist.entries,
        { entryId: env.makeId(), trackId },
      ],
      updatedAtMs: env.nowMs(),
    };
  });
  return added
    ? { state: { ...state, playlists }, error: null }
    : { state, error: "PLAYLIST NOT FOUND" };
}

/** Remove one ENTRY (not a track id) — duplicates survive their siblings. */
export function removeEntry(
  state: PlaylistsDocument,
  playlistId: string,
  entryId: string,
  env: PlaylistEnv = DEFAULT_PLAYLIST_ENV,
): PlaylistsDocument {
  const playlists = state.playlists.map((playlist) => {
    if (playlist.id !== playlistId) {
      return playlist;
    }
    const entries = playlist.entries.filter((entry) => entry.entryId !== entryId);
    if (entries.length === playlist.entries.length) {
      return playlist;
    }
    return { ...playlist, entries, updatedAtMs: env.nowMs() };
  });
  return { ...state, playlists };
}

/** Move an entry ±1 within the playlist order. */
export function moveEntry(
  state: PlaylistsDocument,
  playlistId: string,
  entryId: string,
  direction: -1 | 1,
  env: PlaylistEnv = DEFAULT_PLAYLIST_ENV,
): PlaylistsDocument {
  let changed = false;
  const playlists = state.playlists.map((playlist) => {
    if (playlist.id !== playlistId) {
      return playlist;
    }
    const index = playlist.entries.findIndex((entry) => entry.entryId === entryId);
    const target = index + direction;
    if (index === -1 || target < 0 || target >= playlist.entries.length) {
      return playlist;
    }
    changed = true;
    const entries = [...playlist.entries];
    const temp = entries[index];
    entries[index] = entries[target];
    entries[target] = temp;
    return { ...playlist, entries, updatedAtMs: env.nowMs() };
  });
  return changed ? { ...state, playlists } : state;
}

/** Resolve playlist entries against the Library track map. */
export interface ResolvedEntry {
  entryId: string;
  trackId: string;
  track: {
    id: string;
    path: string;
    title: string;
    artist: string;
    durationMs: number | null;
  } | null;
}

export function resolvePlaylistEntries(
  playlist: Playlist,
  tracksById: ReadonlyMap<string, { path: string; title: string; artist: string; durationMs: number | null }>,
): ResolvedEntry[] {
  return playlist.entries.map((entry) => {
    const track = tracksById.get(entry.trackId);
    return {
      entryId: entry.entryId,
      trackId: entry.trackId,
      track: track
        ? { id: entry.trackId, path: track.path, title: track.title, artist: track.artist, durationMs: track.durationMs }
        : null,
    };
  });
}

export function sortPlaylists(
  playlists: readonly Playlist[],
  sortKey: PlaylistSortKey,
): Playlist[] {
  const collator = new Intl.Collator("en", { sensitivity: "base" });
  const sorted = [...playlists];
  switch (sortKey) {
    case "name":
      sorted.sort((a, b) => collator.compare(a.name, b.name));
      break;
    case "recent":
      sorted.sort((a, b) => b.updatedAtMs - a.updatedAtMs);
      break;
    case "created":
      sorted.sort((a, b) => a.createdAtMs - b.createdAtMs);
      break;
  }
  return sorted;
}
