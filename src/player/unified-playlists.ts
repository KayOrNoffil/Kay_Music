// Unified playlist presentation layer.
//
// Local playlists (playlists.json), VK playlists (vk_playlists.json) and
// SoundCloud playlists (provider session) stay separate stores with their own
// IDs. This module adapts them into one card model for the Playlists screen
// and keeps date semantics honest: missing provider dates remain null and are
// sorted last instead of being replaced with "now".

import type { Playlist } from "./playlists.ts";
import type { VkPlaylistDto } from "./vk-playlists.ts";
import type { SoundCloudPlaylistDto } from "./soundcloud-catalog.ts";

export type PlaylistSourceId = "local" | "vk" | "soundcloud";
export type PlaylistSourceFilter = "all" | PlaylistSourceId;

export const PLAYLIST_SOURCES: readonly { id: PlaylistSourceId; label: string }[] = [
  { id: "local", label: "LOCAL" },
  { id: "vk", label: "VK" },
  { id: "soundcloud", label: "SOUNDCLOUD" },
];

export type UnifiedPlaylistSortKey =
  | "added_desc"
  | "added_asc"
  | "updated_desc"
  | "updated_asc"
  | "title_asc"
  | "title_desc";

export const UNIFIED_PLAYLIST_SORT_OPTIONS: readonly {
  id: UnifiedPlaylistSortKey;
  label: string;
}[] = [
  { id: "added_desc", label: "НЕДАВНО ДОБАВЛЕННЫЕ" },
  { id: "added_asc", label: "ДАВНО ДОБАВЛЕННЫЕ" },
  { id: "updated_desc", label: "НЕДАВНО ИЗМЕНЁННЫЕ" },
  { id: "updated_asc", label: "ДАВНО ИЗМЕНЁННЫЕ" },
  { id: "title_asc", label: "НАЗВАНИЕ A–Z" },
  { id: "title_desc", label: "НАЗВАНИЕ Z–A" },
];

export interface PlaylistCapabilities {
  play: boolean;
  addToQueue: boolean;
  edit: boolean;
  delete: boolean;
  addTracks: boolean;
}

export interface UnifiedPlaylist {
  source: PlaylistSourceId;
  /** Source-prefixed identity; never mixed between providers. */
  id: string;
  name: string;
  description: string | null;
  trackCount: number | null;
  artworkUrl: string | null;
  /** KAY-added timestamp when the source records it. */
  addedAtMs: number | null;
  /** Provider/KAY creation timestamp when available. */
  createdAtMs: number | null;
  /** Last content change when available (null when unknown). */
  updatedAtMs: number | null;
  capabilities: PlaylistCapabilities;
  localPlaylist?: Playlist;
  vkPlaylist?: VkPlaylistDto;
  soundcloudPlaylist?: SoundCloudPlaylistDto;
}

function validTimestamp(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value > 0
    ? value
    : null;
}

export function localPlaylistToUnified(playlist: Playlist): UnifiedPlaylist {
  const createdAt = validTimestamp(playlist.createdAtMs);
  const updatedAt = validTimestamp(playlist.updatedAtMs);
  return {
    source: "local",
    id: playlist.id,
    name: playlist.name,
    description: playlist.description,
    trackCount: playlist.entries.length,
    artworkUrl: null,
    addedAtMs: createdAt,
    createdAtMs: createdAt,
    updatedAtMs: updatedAt,
    capabilities: {
      play: playlist.entries.length > 0,
      addToQueue: true,
      edit: true,
      delete: true,
      addTracks: true,
    },
    localPlaylist: playlist,
  };
}

export function vkPlaylistToUnified(playlist: VkPlaylistDto): UnifiedPlaylist {
  const addedAt = validTimestamp(playlist.added_at_ms);
  const createdSec = validTimestamp(playlist.created_at_sec);
  const updatedSec = validTimestamp(playlist.updated_at_sec);
  return {
    source: "vk",
    id: playlist.id.startsWith("vk:") ? playlist.id : `vk:${playlist.id}`,
    name: playlist.title,
    description: playlist.description,
    trackCount:
      typeof playlist.track_count === "number"
        ? playlist.track_count
        : playlist.tracks.length,
    artworkUrl: playlist.cover_url ?? null,
    addedAtMs: addedAt,
    createdAtMs: createdSec !== null ? createdSec * 1000 : addedAt,
    updatedAtMs: updatedSec !== null ? updatedSec * 1000 : null,
    capabilities: {
      play: playlist.tracks.length > 0,
      addToQueue: true,
      edit: Boolean(playlist.can_edit),
      delete: Boolean(playlist.can_delete),
      addTracks: Boolean(playlist.can_edit),
    },
    vkPlaylist: playlist,
  };
}

export function soundcloudPlaylistToUnified(
  playlist: SoundCloudPlaylistDto,
  accountId?: string | null,
): UnifiedPlaylist {
  const trackCount =
    typeof playlist.track_count === "number" && playlist.track_count >= 0
      ? playlist.track_count
      : playlist.tracks.length > 0
        ? playlist.tracks.length
        : null;
  return {
    source: "soundcloud",
    id: `sc:playlist:${playlist.id}`,
    name: playlist.title,
    description: playlist.description,
    trackCount,
    artworkUrl: playlist.artwork_url ?? null,
    // SoundCloud playlist DTOs expose neither a KAY-added date nor a
    // reliable update timestamp; do not fabricate them.
    addedAtMs: null,
    createdAtMs: null,
    updatedAtMs: null,
    capabilities: {
      play: Boolean(trackCount),
      addToQueue: Boolean(trackCount),
      edit: false,
      delete: Boolean(accountId) && playlist.owner_id === accountId,
      addTracks: false,
    },
    soundcloudPlaylist: playlist,
  };
}

export function filterUnifiedPlaylists(
  playlists: readonly UnifiedPlaylist[],
  filter: PlaylistSourceFilter,
): UnifiedPlaylist[] {
  if (filter === "all") {
    return [...playlists];
  }
  return playlists.filter((playlist) => playlist.source === filter);
}

export function countPlaylistsBySource(
  playlists: readonly UnifiedPlaylist[],
): Record<PlaylistSourceFilter, number> {
  const counts: Record<PlaylistSourceFilter, number> = {
    all: playlists.length,
    local: 0,
    vk: 0,
    soundcloud: 0,
  };
  for (const playlist of playlists) {
    counts[playlist.source] += 1;
  }
  return counts;
}

const collator = new Intl.Collator("en", { sensitivity: "base" });

/** Sort by the selected key. Unknown dates always sort last. */
export function sortUnifiedPlaylists(
  playlists: readonly UnifiedPlaylist[],
  sortKey: UnifiedPlaylistSortKey,
): UnifiedPlaylist[] {
  const sorted = [...playlists];
  const byTitle = (a: UnifiedPlaylist, b: UnifiedPlaylist): number =>
    collator.compare(a.name, b.name) ||
    a.source.localeCompare(b.source) ||
    a.id.localeCompare(b.id);
  const byDate = (
    a: UnifiedPlaylist,
    b: UnifiedPlaylist,
    pick: (playlist: UnifiedPlaylist) => number | null,
    descending: boolean,
  ): number => {
    const da = pick(a);
    const db = pick(b);
    if (da === null && db === null) return byTitle(a, b);
    if (da === null) return 1;
    if (db === null) return -1;
    if (da !== db) return descending ? db - da : da - db;
    return byTitle(a, b);
  };

  switch (sortKey) {
    case "added_desc":
      sorted.sort((a, b) => byDate(a, b, (p) => p.addedAtMs, true));
      break;
    case "added_asc":
      sorted.sort((a, b) => byDate(a, b, (p) => p.addedAtMs, false));
      break;
    case "updated_desc":
      sorted.sort((a, b) => byDate(a, b, (p) => p.updatedAtMs, true));
      break;
    case "updated_asc":
      sorted.sort((a, b) => byDate(a, b, (p) => p.updatedAtMs, false));
      break;
    case "title_asc":
      sorted.sort(byTitle);
      break;
    case "title_desc":
      sorted.sort((a, b) => byTitle(b, a));
      break;
  }
  return sorted;
}

export function formatPlaylistDate(ms: number | null): string {
  if (ms === null) {
    return "—";
  }
  try {
    return new Intl.DateTimeFormat("ru-RU", {
      day: "2-digit",
      month: "2-digit",
      year: "numeric",
    }).format(new Date(ms));
  } catch {
    return "—";
  }
}

export function playlistSourceLabel(source: PlaylistSourceId): string {
  switch (source) {
    case "local":
      return "LOCAL";
    case "vk":
      return "VK";
    case "soundcloud":
      return "SOUNDCLOUD";
  }
}
