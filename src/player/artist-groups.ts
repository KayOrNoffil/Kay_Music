// D6 — Artist grouping for the Library catalog.
//
// Artists come from the real display metadata (embedded artist tag, filename
// parser fallback "UNKNOWN ARTIST"). No invented artists, and tracks without
// an artist are never hidden. Pure logic, no React/Tauri.

import { displayTrack, type StoredTrack } from "./library.ts";
import { buildAlbumCollections, type AlbumGroup } from "./album-groups.ts";

export interface ArtistGroup {
  key: string;
  artist: string;
  tracks: StoredTrack[];
  albums: AlbumGroup[];
  albumCount: number;
  trackCount: number;
  artworkKey: string | null;
}

export interface ArtistCollections {
  artists: ArtistGroup[];
}

const artistCollator = new Intl.Collator("en", { sensitivity: "base" });

export function buildArtistCollections(
  tracks: readonly StoredTrack[],
): ArtistCollections {
  const groups = new Map<
    string,
    { key: string; artist: string; tracks: StoredTrack[]; artworkKey: string | null }
  >();
  for (const track of tracks) {
    const artist = displayTrack(track).artist;
    const key = artist.trim().toLowerCase();
    const group = groups.get(key) ?? {
      key,
      artist,
      tracks: [],
      artworkKey: null,
    };
    group.tracks.push(track);
    if (!group.artworkKey && track.artworkKey) {
      group.artworkKey = track.artworkKey;
    }
    groups.set(key, group);
  }
  const collator = artistCollator;
  const artists: ArtistGroup[] = [...groups.values()]
    .map((group) => {
      const collections = buildAlbumCollections(group.tracks);
      const albumArtwork = collections.albums.find((album) => album.artworkKey)?.artworkKey ?? null;
      return {
        key: group.key,
        artist: group.artist,
        tracks: group.tracks,
        albums: collections.albums,
        albumCount: collections.albums.length,
        trackCount: group.tracks.length,
        artworkKey: group.artworkKey ?? albumArtwork,
      };
    })
    .sort((a, b) => collator.compare(a.artist, b.artist));
  return { artists };
}
