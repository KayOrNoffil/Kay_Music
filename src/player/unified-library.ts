// Unified library presentation layer.
//
// Providers keep their own storage and identity: local tracks live in
// library.json, VK in vk_library.json, SoundCloud is read from the provider
// session. This module only adapts those records into the single StoredTrack
// shape the UI renders and filters — it never merges IDs across providers and
// never invents provider fields (dates, availability, artwork).

import { libraryTrackSource, type StoredTrack } from "./library.ts";
import type { SoundCloudTrackDto } from "./soundcloud-catalog.ts";

/** Source ids in the order the compact library source switcher shows them. */
export type LibrarySourceId = "local" | "vk" | "soundcloud";

export interface LibrarySourceOption {
  id: LibrarySourceId;
  label: string;
}

/**
 * Implemented sources. Adding a new provider (e.g. Yandex Music) means adding
 * one entry here and mapping its records into StoredTrack — the library page
 * itself does not need another provider panel.
 */
export const LIBRARY_SOURCES: readonly LibrarySourceOption[] = [
  { id: "local", label: "LOCAL" },
  { id: "vk", label: "VK" },
  { id: "soundcloud", label: "SOUNDCLOUD" },
];

export type LibrarySourceFilter = "all" | LibrarySourceId;

export function trackSource(track: StoredTrack): LibrarySourceId {
  return libraryTrackSource(track);
}

/**
 * Date the record entered the KAY library, when the source actually knows it.
 * Local files store added_at_ms in library.json; VK records store added_at_ms
 * from the KAY import. Provider release/upload dates are never substituted for
 * the KAY-added date: SoundCloud library entries therefore have an unknown
 * added date (null) until KAY stores one.
 */
export function trackAddedAtMs(track: StoredTrack): number | null {
  if (trackSource(track) === "soundcloud") {
    return null;
  }
  return typeof track.added_at_ms === "number" &&
    Number.isFinite(track.added_at_ms) &&
    track.added_at_ms > 0
    ? track.added_at_ms
    : null;
}

export function filterTracksBySource(
  tracks: readonly StoredTrack[],
  filter: LibrarySourceFilter,
): StoredTrack[] {
  if (filter === "all") {
    return [...tracks];
  }
  return tracks.filter((track) => trackSource(track) === filter);
}

export function countTracksBySource(
  tracks: readonly StoredTrack[],
): Record<LibrarySourceFilter, number> {
  const counts: Record<LibrarySourceFilter, number> = {
    all: tracks.length,
    local: 0,
    vk: 0,
    soundcloud: 0,
  };
  for (const track of tracks) {
    counts[trackSource(track)] += 1;
  }
  return counts;
}

/**
 * Adapt a SoundCloud track DTO to the shared StoredTrack shape used by the
 * library list, albums/artists and queue context. Identity stays `sc:<id>`
 * (identical to the TrackSnapshot path used by Player Core), so no ID changes
 * and the existing SoundCloud playback path can resolve it.
 */
export function soundcloudTrackToStoredTrack(
  track: SoundCloudTrackDto,
): StoredTrack {
  const path = `sc:${track.id}`;
  const artist =
    track.artist?.trim() || track.uploader_name?.trim() || "UNKNOWN ARTIST";
  const durationMs =
    typeof track.duration_ms === "number" && track.duration_ms > 0
      ? track.duration_ms
      : typeof track.playable_duration_ms === "number" &&
          track.playable_duration_ms > 0
        ? track.playable_duration_ms
        : null;
  return {
    id: path,
    path,
    size_bytes: 0,
    extension: "SC",
    source_folder: "soundcloud",
    // KAY does not store an added date for SoundCloud library entries yet.
    // 0 means "unknown"; sorting/comparators put unknown dates last.
    added_at_ms: 0,
    duration_ms: durationMs,
    title: track.title?.trim() || "Без названия",
    artist,
    album: track.album?.trim() || null,
    artworkKey: null,
    providerId: "soundcloud",
    providerTrackId: track.id,
    artworkUrl: track.artwork_url ?? null,
    available: Boolean(track.can_resolve_stream) && !track.unavailable_reason,
    genre: track.genre ?? null,
  };
}
