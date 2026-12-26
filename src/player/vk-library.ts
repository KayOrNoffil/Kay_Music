// VK Library Import (Phase 1): DTO mapping from persisted VK records to the
// shared KAY library/queue shapes. No stream URL is ever part of these DTOs.
import type { StoredTrack } from "./library.ts";
import type { TrackSnapshot } from "./queue.ts";
import type { VkAlbumDto, VkArtistDto, VkTrackRefDto } from "./remote-tracks.ts";

export interface VkLibraryTrackDto {
  id: string;
  provider_id: string;
  track_ref: VkTrackRefDto;
  title: string;
  artist: string | null;
  artists: VkArtistDto[];
  album: VkAlbumDto | null;
  duration_sec: number | null;
  artwork_url: string | null;
  has_lyrics: boolean | null;
  explicit: boolean | null;
  file_id?: string | null;
  genre_id?: number | null;
  genre?: string | null;
  release_audio_id?: string | null;
  metadata_version?: number;
  in_my_music?: boolean;
  source_refs?: VkTrackRefDto[];
  can_resolve_stream: boolean;
  available: boolean;
  position: number | null;
  added_at_ms: number;
  updated_at_ms: number;
  last_seen_at_ms: number;
  missing_since_ms: number | null;
}

export interface VkLibrarySyncStateDto {
  last_successful_import_ms: number | null;
  last_sync_ms: number | null;
  last_status: "never" | "success" | "partial" | "error" | "cancelled" | string;
  last_error: string | null;
  reported_total: number | null;
  returned_count: number;
  partial: boolean;
  missing_marked: number;
}

export interface VkLibraryDocumentDto {
  schema_version: number;
  provider_id: string;
  tracks: VkLibraryTrackDto[];
  sync: VkLibrarySyncStateDto;
}

export interface VkLibraryImportOutcomeDto {
  added: number;
  updated: number;
  unchanged: number;
  duplicates_skipped: number;
  invalid_skipped: number;
  missing_marked: number;
  total_reported: number | null;
  returned_count: number;
  pages: number;
  partial: boolean;
  cancelled: boolean;
  error: string | null;
  document: VkLibraryDocumentDto;
}

export interface VkImportProgressDto {
  fetched: number;
  total: number | null;
  page: number;
  done: boolean;
  cancelled: boolean;
}

export interface VkCollectionStateDto {
  provider_id: string;
  track_ref: VkTrackRefDto;
  in_my_music: boolean;
  library_track_id: string | null;
  matched_by: string | null;
  verified_with_vk: boolean;
  error: string | null;
}

export interface VkLibraryAddOutcomeDto {
  already_added: boolean;
  track_id: string;
  document: VkLibraryDocumentDto;
}

export interface VkLibraryRemoveOutcomeDto {
  removed: boolean;
  already_absent: boolean;
  track_id: string | null;
  document: VkLibraryDocumentDto;
}

export interface VkEnrichOutcomeDto {
  updated: number;
  missing: number;
  remaining: number;
  error: string | null;
  document: VkLibraryDocumentDto;
}

export function vkLibraryNeedsEnrichment(
  document: VkLibraryDocumentDto | null | undefined,
  version = 2,
): boolean {
  return Boolean(
    document?.tracks?.some(
      (track) =>
        track.in_my_music !== false && (track.metadata_version ?? 0) < version,
    ),
  );
}

export type VkActionKind = "add" | "remove";

export type LibraryProviderFilter = "all" | "local" | "vk";

export function vkTrackKey(
  ref: Pick<VkTrackRefDto, "owner_id" | "audio_id">,
): string {
  return `vk:${ref.owner_id}:${ref.audio_id}`;
}

export function vkCollectionStateFor(
  document: VkLibraryDocumentDto | null | undefined,
  ref: Pick<VkTrackRefDto, "owner_id" | "audio_id">,
  fileId?: string | null,
): { inMyMusic: boolean; trackId: string | null; matchedBy: string | null } {
  const tracks = document?.tracks ?? [];
  const exactId = `vk:${ref.owner_id}:${ref.audio_id}`;
  const activeExact = tracks.find(
    (track) => track.id === exactId && track.in_my_music !== false,
  );
  if (activeExact) {
    return { inMyMusic: true, trackId: activeExact.id, matchedBy: "id" };
  }
  const activeSource = tracks.find(
    (track) =>
      track.in_my_music !== false &&
      (track.source_refs ?? []).some(
        (source) =>
          source.owner_id === ref.owner_id && source.audio_id === ref.audio_id,
      ),
  );
  if (activeSource) {
    return { inMyMusic: true, trackId: activeSource.id, matchedBy: "source_link" };
  }
  const normalizedFileId = fileId?.trim();
  if (normalizedFileId) {
    const activeFile = tracks.find(
      (track) =>
        track.in_my_music !== false &&
        track.file_id?.trim() === normalizedFileId,
    );
    if (activeFile) {
      return { inMyMusic: true, trackId: activeFile.id, matchedBy: "file_id" };
    }
  }
  const inactiveExact = tracks.find((track) => track.id === exactId);
  if (inactiveExact) {
    return { inMyMusic: false, trackId: inactiveExact.id, matchedBy: "id" };
  }
  const inactiveSource = tracks.find((track) =>
    (track.source_refs ?? []).some(
      (source) =>
        source.owner_id === ref.owner_id && source.audio_id === ref.audio_id,
    ),
  );
  if (inactiveSource) {
    return { inMyMusic: false, trackId: inactiveSource.id, matchedBy: "source_link" };
  }
  if (normalizedFileId) {
    const inactiveFile = tracks.find(
      (track) => track.file_id?.trim() === normalizedFileId,
    );
    if (inactiveFile) {
      return { inMyMusic: false, trackId: inactiveFile.id, matchedBy: "file_id" };
    }
  }
  return { inMyMusic: false, trackId: null, matchedBy: null };
}

export function vkLibraryTrackPath(track: VkLibraryTrackDto): string {
  return track.id.startsWith("vk:") ? track.id : `vk:${track.id}`;
}

export function vkLibraryTrackArtist(track: VkLibraryTrackDto): string | null {
  const raw = track.artist?.trim();
  if (raw) {
    return raw;
  }
  const joined = (track.artists ?? [])
    .map((artist) => artist.name.trim())
    .filter((name) => name.length > 0)
    .join(", ");
  return joined || null;
}

export function vkLibraryTrackToStoredTrack(
  track: VkLibraryTrackDto,
): StoredTrack {
  const path = vkLibraryTrackPath(track);
  const durationMs =
    typeof track.duration_sec === "number" && track.duration_sec > 0
      ? track.duration_sec * 1000
      : null;
  return {
    id: path,
    path,
    size_bytes: 0,
    extension: "VK",
    source_folder: "vk",
    added_at_ms: track.added_at_ms,
    duration_ms: durationMs,
    title: track.title,
    artist: vkLibraryTrackArtist(track),
    album: track.album?.title?.trim() || null,
    artworkKey: null,
    providerId: track.provider_id || "vk",
    providerTrackId: `${track.track_ref.owner_id}:${track.track_ref.audio_id}`,
    artworkUrl: track.artwork_url,
    available: Boolean(
      track.available &&
        track.can_resolve_stream &&
        track.in_my_music !== false,
    ),
    sourcePosition:
      typeof track.position === "number" && Number.isFinite(track.position)
        ? track.position
        : null,
    inMyMusic: track.in_my_music !== false,
    providerFileId: track.file_id ?? null,
    genre: track.genre ?? null,
  };
}

export function storedTrackToSnapshot(track: StoredTrack): TrackSnapshot {
  const providerId = track.providerId ?? null;
  const fallbackTitle = track.title?.trim() || track.path;
  const fallbackArtist = track.artist?.trim() || "UNKNOWN ARTIST";
  return {
    id: track.id,
    path: track.path,
    title: fallbackTitle,
    artist: fallbackArtist,
    album: track.album?.trim() || null,
    durationMs:
      typeof track.duration_ms === "number" && track.duration_ms > 0
        ? track.duration_ms
        : null,
    artworkUrl: track.artworkUrl ?? null,
    providerId,
    providerTrackId: track.providerTrackId ?? null,
  };
}

export function vkLibraryTrackToSnapshot(
  track: VkLibraryTrackDto,
): TrackSnapshot {
  return storedTrackToSnapshot(vkLibraryTrackToStoredTrack(track));
}

export function filterTracksByProvider(
  localTracks: readonly StoredTrack[],
  vkTracks: readonly StoredTrack[],
  filter: LibraryProviderFilter,
): StoredTrack[] {
  if (filter === "local") {
    return [...localTracks];
  }
  if (filter === "vk") {
    return [...vkTracks];
  }
  return [...localTracks, ...vkTracks];
}

export function formatVkSyncTimestamp(ms: number | null | undefined): string {
  if (typeof ms !== "number" || !Number.isFinite(ms) || ms <= 0) {
    return "ещё не синхронизировано";
  }
  try {
    return new Intl.DateTimeFormat("ru-RU", {
      day: "2-digit",
      month: "2-digit",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    }).format(new Date(ms));
  } catch {
    return "—";
  }
}
