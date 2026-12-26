// Batch 6 (QA-023/QA-024) — album grouping and queue context helpers.
// Tracks without an album tag are NOT merged into a fake "UNKNOWN ALBUM";
// they are returned separately as untagged tracks and never get an invented
// album name or another track's album artwork fallback.

import {
  displayTrack,
  type StoredTrack,
} from "./library.ts";
import type { TrackSnapshot } from "./queue.ts";

export interface AlbumGroup {
  key: string;
  album: string;
  artist: string;
  year: number | null;
  artworkKey: string | null;
  tracks: StoredTrack[];
}

export interface AlbumCollections {
  albums: AlbumGroup[];
  untagged: StoredTrack[];
}

/** Album grouping identity for a track with a real album tag, else null. */
export function albumKeyForTrack(track: StoredTrack): string | null {
  const display = displayTrack(track);
  const album = display.album?.trim();
  if (!album) {
    return null;
  }
  const artist = track.albumArtist?.trim() || display.artist;
  return artist + "||" + album;
}

const albumCollator = new Intl.Collator("en", { sensitivity: "base" });

export function buildAlbumCollections(
  tracks: readonly StoredTrack[],
): AlbumCollections {
  const groups = new Map<string, AlbumGroup>();
  const untagged: StoredTrack[] = [];
  for (const track of tracks) {
    const display = displayTrack(track);
    const album = display.album?.trim();
    if (!album) {
      untagged.push(track);
      continue;
    }
    const artist = track.albumArtist?.trim() || display.artist;
    const key = artist + "||" + album;
    const group = groups.get(key) ?? {
      key,
      album,
      artist,
      year: track.year ?? null,
      artworkKey: null,
      tracks: [],
    };
    group.tracks.push(track);
    if (!group.year && track.year) {
      group.year = track.year;
    }
    if (!group.artworkKey && track.artworkKey) {
      group.artworkKey = track.artworkKey;
    }
    groups.set(key, group);
  }
  return {
    albums: [...groups.values()].sort(
      (a, b) =>
        albumCollator.compare(a.artist, b.artist) ||
        albumCollator.compare(a.album, b.album),
    ),
    untagged,
  };
}

/** albumKey -> real artwork cache key (never the grouping identity). */
export function buildArtworkByAlbum(
  albums: readonly AlbumGroup[],
): Map<string, string | null> {
  const map = new Map<string, string | null>();
  for (const album of albums) {
    map.set(album.key, album.artworkKey);
  }
  return map;
}

/** Snapshot tracks in a stable order for queue context. */
export function toTrackSnapshots(
  tracks: readonly StoredTrack[],
): TrackSnapshot[] {
  return tracks.map((track) => {
    const display = displayTrack(track);
    const snapshot: TrackSnapshot = {
      id: track.id,
      path: track.path,
      title: display.title,
      artist: display.artist,
    };
    if (display.album) {
      snapshot.album = display.album;
    }
    if (typeof track.duration_ms === "number" && track.duration_ms > 0) {
      snapshot.durationMs = track.duration_ms;
    }
    if (track.artworkUrl) {
      snapshot.artworkUrl = track.artworkUrl;
    }
    if (track.providerId) {
      snapshot.providerId = track.providerId;
    }
    if (track.providerTrackId) {
      snapshot.providerTrackId = track.providerTrackId;
    }
    if (track.genre) {
      snapshot.genre = track.genre;
    }
    return snapshot;
  });
}
