// SC-06: SoundCloud personal library DTOs and snapshot mapping.
// No stream URLs or tokens are ever part of these DTOs.
import type { TrackSnapshot } from "./queue.ts";
import type {
  SoundCloudPlaylistDto,
  SoundCloudSearchItemDto,
  SoundCloudTrackDto,
} from "./soundcloud-catalog.ts";

export type SoundCloudLibrarySection =
  | "liked"
  | "history"
  | "own_tracks"
  | "followings"
  | "playlists"
  | "library";

export interface SoundCloudLibraryPageDto {
  section: SoundCloudLibrarySection;
  offset: number;
  limit: number;
  next_offset: number | null;
  has_more: boolean;
  items: SoundCloudSearchItemDto[];
  skipped: number;
}

export const SOUNDCLOUD_LIBRARY_SECTIONS: readonly SoundCloudLibrarySection[] = [
  "liked",
  "history",
  "own_tracks",
  "followings",
  "playlists",
];

export function soundcloudLibrarySectionLabel(
  section: SoundCloudLibrarySection,
): string {
  switch (section) {
    case "liked":
      return "ЛАЙКИ";
    case "history":
      return "ИСТОРИЯ";
    case "own_tracks":
      return "МОИ ТРЕКИ";
    case "followings":
      return "ПОДПИСКИ";
    case "playlists":
      return "ПЛЕЙЛИСТЫ";
    case "library":
      return "БИБЛИОТЕКА";
  }
}

export function soundcloudTrackPath(track: Pick<SoundCloudTrackDto, "id">): string {
  return `sc:${track.id}`;
}

export function isSoundCloudTrackPath(
  path: string | null | undefined,
): boolean {
  return typeof path === "string" && path.startsWith("sc:");
}

export function soundcloudTrackToSnapshot(
  track: SoundCloudTrackDto,
): TrackSnapshot {
  const path = soundcloudTrackPath(track);
  const artist =
    track.artist?.trim() ||
    track.uploader_name?.trim() ||
    "UNKNOWN ARTIST";
  return {
    id: path,
    path,
    title: track.title.trim() || "Без названия",
    artist,
    album: track.album?.trim() || null,
    durationMs: track.duration_ms ?? track.playable_duration_ms ?? null,
    artworkUrl: track.artwork_url ?? null,
    providerId: "soundcloud",
    providerTrackId: track.id,
    genre: track.genre ?? null,
  };
}

export function soundcloudPlaylistToSnapshots(
  playlist: SoundCloudPlaylistDto,
): TrackSnapshot[] {
  return playlist.tracks
    .map((entry) => entry.track)
    .filter((track) => track && track.id)
    .map(soundcloudTrackToSnapshot);
}

export function soundcloudItemToSnapshot(
  item: SoundCloudSearchItemDto,
): TrackSnapshot | null {
  return item.result_type === "track"
    ? soundcloudTrackToSnapshot(item.data)
    : null;
}

export function mergeSoundCloudLibraryPage(
  current: SoundCloudLibraryPageDto | null,
  next: SoundCloudLibraryPageDto,
  keyOf: (item: SoundCloudSearchItemDto) => string,
): SoundCloudLibraryPageDto {
  if (!current || current.section !== next.section) {
    return next;
  }
  const seen = new Set(current.items.map(keyOf));
  const items = [...current.items];
  for (const item of next.items) {
    const key = keyOf(item);
    if (!seen.has(key)) {
      seen.add(key);
      items.push(item);
    }
  }
  return {
    ...next,
    items,
    skipped: current.skipped + next.skipped,
  };
}
