// VK Playlists (Phase 3): DTO mapping and pure helpers.
// Local KAY playlists stay in playlists.json; VK playlists live in a separate
// provider store and are mapped to the existing TrackSnapshot/queue/player.
import type { TrackSnapshot } from "./queue.ts";
import type { VkAlbumDto, VkArtistDto, VkTrackRefDto } from "./remote-tracks.ts";
import type { VkLibraryTrackDto } from "./vk-library.ts";

export interface VkPlaylistTrackDto {
  entry_id: string;
  track_ref: VkTrackRefDto;
  position: number;
  title: string;
  artist: string | null;
  artists: VkArtistDto[];
  album: VkAlbumDto | null;
  duration_sec: number | null;
  artwork_url: string | null;
  has_lyrics: boolean | null;
  explicit: boolean | null;
  file_id: string | null;
  genre_id: number | null;
  genre: string | null;
  release_audio_id: string | null;
  available: boolean;
}

export interface VkPlaylistDto {
  id: string;
  provider_id: string;
  owner_id: number;
  playlist_id: number;
  title: string;
  description: string | null;
  kind: string;
  cover_url: string | null;
  year: number | null;
  genres: string[];
  track_count: number;
  followers: number;
  plays: number;
  created_at_sec: number | null;
  updated_at_sec: number | null;
  is_following: boolean;
  is_owned: boolean;
  original_owner_id: number | null;
  original_playlist_id: number | null;
  can_edit: boolean;
  can_delete: boolean;
  available: boolean;
  added_at_ms: number;
  synced_at_ms: number;
  tracks_synced_at_ms: number | null;
  tracks_complete: boolean;
  tracks: VkPlaylistTrackDto[];
}

export interface VkPlaylistSyncStateDto {
  last_successful_sync_ms: number | null;
  last_sync_ms: number | null;
  last_status: string;
  last_error: string | null;
  reported_total: number | null;
  returned_count: number;
  partial: boolean;
}

export interface VkPlaylistsDocumentDto {
  schema_version: number;
  provider_id: string;
  playlists: VkPlaylistDto[];
  sync: VkPlaylistSyncStateDto;
}

export interface VkPlaylistsSyncOutcomeDto {
  added: number;
  updated: number;
  missing: number;
  total_reported: number | null;
  returned_count: number;
  partial: boolean;
  cancelled: boolean;
  error: string | null;
  document: VkPlaylistsDocumentDto;
}

export interface VkPlaylistTracksOutcomeDto {
  playlist_id: string;
  track_count: number;
  skipped: number;
  partial: boolean;
  error: string | null;
  document: VkPlaylistsDocumentDto;
}

export interface VkPlaylistActionOutcomeDto {
  document: VkPlaylistsDocumentDto;
  playlist_id: string | null;
  removed: boolean;
  already_absent: boolean;
  error: string | null;
}

export function vkPlaylistKey(ownerId: number, playlistId: number): string {
  return `vk:${ownerId}:${playlistId}`;
}

export function vkPlaylistTrackPath(track: VkPlaylistTrackDto): string {
  return `vk:${track.track_ref.owner_id}:${track.track_ref.audio_id}`;
}

export function vkPlaylistTrackArtist(track: VkPlaylistTrackDto): string {
  const raw = track.artist?.trim();
  if (raw) {
    return raw;
  }
  const joined = (track.artists ?? [])
    .map((artist) => artist.name.trim())
    .filter((name) => name.length > 0)
    .join(", ");
  return joined || "UNKNOWN ARTIST";
}

export function vkPlaylistTrackToSnapshot(
  track: VkPlaylistTrackDto,
): TrackSnapshot {
  const path = vkPlaylistTrackPath(track);
  return {
    id: track.entry_id || path,
    path,
    title: track.title.trim() || "Без названия",
    artist: vkPlaylistTrackArtist(track),
    album: track.album?.title?.trim() || null,
    durationMs:
      typeof track.duration_sec === "number" && track.duration_sec > 0
        ? track.duration_sec * 1000
        : null,
    artworkUrl: track.artwork_url ?? null,
    providerId: "vk",
    providerTrackId: `${track.track_ref.owner_id}:${track.track_ref.audio_id}`,
    genre: track.genre ?? null,
  };
}

export function vkPlaylistToSnapshots(
  playlist: VkPlaylistDto,
): TrackSnapshot[] {
  return playlist.tracks.map(vkPlaylistTrackToSnapshot);
}

export function vkPlaylistOriginLabel(playlist: VkPlaylistDto): string {
  if (playlist.is_owned || playlist.can_edit) {
    return "МОЙ ПЛЕЙЛИСТ";
  }
  if (playlist.kind === "album") {
    return "АЛЬБОМ VK";
  }
  if (playlist.is_following || playlist.original_owner_id !== null) {
    return "ПОДПИСКА VK";
  }
  return "VK ПЛЕЙЛИСТ";
}

export function vkLibraryTrackAddRef(track: VkLibraryTrackDto): string {
  const source = track.source_refs?.[0] ?? track.track_ref;
  return `${source.owner_id}:${source.audio_id}`;
}

export function findVkPlaylist(
  document: VkPlaylistsDocumentDto | null | undefined,
  playlistId: string | null | undefined,
): VkPlaylistDto | null {
  if (!document || !playlistId) {
    return null;
  }
  return document.playlists.find((playlist) => playlist.id === playlistId) ?? null;
}

export function sortVkPlaylists(
  playlists: readonly VkPlaylistDto[],
): VkPlaylistDto[] {
  const collator = new Intl.Collator("ru", { sensitivity: "base" });
  return [...playlists].sort((a, b) => {
    if (a.available !== b.available) {
      return a.available ? -1 : 1;
    }
    if ((a.updated_at_sec ?? 0) !== (b.updated_at_sec ?? 0)) {
      return (b.updated_at_sec ?? 0) - (a.updated_at_sec ?? 0);
    }
    return collator.compare(a.title, b.title);
  });
}
