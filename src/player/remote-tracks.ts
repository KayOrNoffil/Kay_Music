// VK-WEB-04: minimal remote-track metadata bridge.
// Raw VK DTOs are mapped to TrackSnapshot; the ephemeral stream URL never
// enters the frontend. `path` is the stable virtual path `vk:owner:audio`.
import type { TrackSnapshot } from "./queue.ts";

export interface VkTrackRefDto {
  owner_id: number;
  audio_id: number;
}

export interface VkAlbumDto {
  id: number | null;
  owner_id: number | null;
  title: string;
  artwork_url: string | null;
}

export interface VkArtistDto {
  id: string | null;
  name: string;
  domain?: string | null;
}

export interface VkTrackDto {
  provider_id: string;
  id: string;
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
  can_resolve_stream: boolean;
}

export interface VkSearchPageDto {
  total: number | null;
  offset: number;
  tracks: VkTrackDto[];
}

export function vkTrackPath(track: Pick<VkTrackDto, "id">): string {
  return `vk:${track.id}`;
}

export function isVkTrackPath(path: string | null | undefined): boolean {
  return typeof path === "string" && path.startsWith("vk:");
}

export function vkTrackToSnapshot(track: VkTrackDto): TrackSnapshot {
  const path = vkTrackPath(track);
  const artists = track.artists
    .map((artist) => artist.name.trim())
    .filter((name) => name.length > 0);
  const artist =
    track.artist?.trim() || artists.join(", ") || "UNKNOWN ARTIST";
  return {
    id: path,
    path,
    title: track.title.trim() || "Без названия",
    artist,
    album: track.album?.title?.trim() || null,
    durationMs:
      typeof track.duration_sec === "number" && track.duration_sec > 0
        ? track.duration_sec * 1000
        : null,
    artworkUrl: track.artwork_url ?? null,
    providerId: track.provider_id || "vk",
    providerTrackId: track.id,
    genre: track.genre ?? null,
  };
}

export function isVkSnapshot(
  snapshot: Pick<TrackSnapshot, "providerId" | "path"> | null | undefined,
): boolean {
  return Boolean(
    snapshot &&
      (snapshot.providerId === "vk" || isVkTrackPath(snapshot.path)),
  );
}
