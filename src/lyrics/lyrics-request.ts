// D7 — Single place that turns the active Library track / live duration into
// lyrics lookup options + stable identity + cache key.

import { generateCacheKey } from "./lyrics-cache.ts";
import { lyricsTrackIdentity } from "./lyrics-selection.ts";
import type { LookupOptions } from "./lrclib-client";
import { resolveTrackMetadata } from "./track-metadata.ts";

export interface LyricsTrackLike {
  id?: string | null;
  path?: string | null;
  title?: string | null;
  artist?: string | null;
  album?: string | null;
  albumArtist?: string | null;
  year?: number | null;
  genre?: string | null;
  track_number?: number | null;
  disc_number?: number | null;
  duration_ms?: number | null;
}

export interface LyricsRequestContext {
  options: LookupOptions;
  identity: string;
  cacheKey: string;
  durationMs: number | null;
  trackLabel: string;
  artistLabel: string;
  albumLabel: string | null;
}

export function buildLyricsRequestContext(input: {
  filename: string | null | undefined;
  track?: LyricsTrackLike | null;
  liveDurationMs?: number | null;
}): LyricsRequestContext {
  const track = input.track ?? null;
  const metadata = resolveTrackMetadata({
    filename: input.filename ?? "",
    id3Artist: track?.artist ?? null,
    id3Title: track?.title ?? null,
    id3Album: track?.album ?? null,
    id3AlbumArtist: track?.albumArtist ?? null,
    id3Year: track?.year ?? null,
    id3Genre: track?.genre ?? null,
    id3TrackNumber: track?.track_number ?? null,
    id3DiscNumber: track?.disc_number ?? null,
    id3DurationMs: track?.duration_ms ?? null,
  });
  const durationMs =
    track?.duration_ms ??
    (typeof input.liveDurationMs === "number" &&
    Number.isFinite(input.liveDurationMs) &&
    input.liveDurationMs > 0
      ? Math.round(input.liveDurationMs)
      : undefined);
  const options: LookupOptions = {
    trackName: metadata.title,
    artistName: metadata.artist ?? undefined,
    albumName: metadata.album ?? undefined,
    durationMs: durationMs ?? undefined,
  };
  const identity = lyricsTrackIdentity({
    trackId: track?.id ?? null,
    trackPath: track?.path ?? null,
    trackName: metadata.title,
    artistName: metadata.artist,
    durationMs: durationMs ?? null,
  });
  const cacheKey = generateCacheKey({
    trackName: options.trackName,
    artistName: options.artistName,
    albumName: options.albumName,
    durationMs: options.durationMs,
  });
  return {
    options,
    identity,
    cacheKey,
    durationMs: durationMs ?? null,
    trackLabel: metadata.title,
    artistLabel: metadata.artist ?? "",
    albumLabel: metadata.album,
  };
}
