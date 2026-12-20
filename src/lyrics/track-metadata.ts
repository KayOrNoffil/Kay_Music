// Track metadata resolution for local audio files (K2.8.5).
//
// Priority, per the K2.8.5 brief: real MP3 (ID3) metadata first; the filename
// is only a fallback for whatever the tags do not provide. Nothing in this
// module writes tags or mutates its inputs — the original metadata always
// survives untouched.

export interface ParsedFilename {
  /** null when the filename has no "Artist - Title" separator. */
  artist: string | null;
  title: string;
}

export interface TrackMetadata {
  /** null when unknown (LRCLIB is then queried by title only). */
  artist: string | null;
  title: string;
  /** Where each field came from; diagnostics only. */
  artistSource: "id3" | "filename" | "unknown";
  titleSource: "id3" | "filename";
}

const AUDIO_EXTENSIONS = new Set([
  "mp3",
  "flac",
  "ogg",
  "m4a",
  "aac",
  "opus",
  "wav",
  "wma",
]);

/** Strip the audio-file extension, if any ("Song.mp3" -> "Song"). */
export function stripAudioExtension(filename: string): string {
  const clean = filename.trim();
  const dot = clean.lastIndexOf(".");
  if (dot > 0 && dot < clean.length - 1) {
    const ext = clean.substring(dot + 1).toLowerCase();
    if (AUDIO_EXTENSIONS.has(ext)) {
      return clean.substring(0, dot).trim();
    }
  }
  return clean;
}

/**
 * Split "Artist - Title" (also " – " and " — ") on the FIRST separator.
 *
 * A dash only counts as a separator when it is surrounded by whitespace, so
 * hyphens inside a title ("Power-Up", "re-recorded") never split. Everything
 * after the first separator — including "feat.", brackets and additional
 * parts — stays in the title. A filename without a separator yields a null
 * artist: the artist is never guessed from a bare title.
 */
export function parseTrackFilename(filename: string): ParsedFilename {
  const base = stripAudioExtension(filename);
  // First spaced dash of any dash kind wins; later dashes belong to the title.
  const match = base.match(/^(.+?)\s+[-–—]\s+(.+)$/);
  if (!match) {
    return { artist: null, title: base };
  }
  const artist = match[1].trim();
  const title = match[2].trim();
  if (!artist || !title) {
    return { artist: null, title: base };
  }
  return { artist, title };
}

/** Remove feat./ft. bracket groups and a leading track number for search. */
export function simplifySearchTitle(title: string): string {
  const simplified = title
    // bracket groups that only carry guest artists / versions
    .replace(/\s[\((](?:feat|ft)\.[^)\]]*[)\]]/gi, "")
    .replace(/\s[\((]with\s+[^)\]]*[)\]]/gi, "")
    .trim();
  return simplified || title;
}

export interface ResolveTrackMetadataInput {
  filename: string;
  /** ID3 values, when a tag reader supplied them; empty string = absent. */
  id3Artist?: string | null;
  id3Title?: string | null;
  /** P4.2: extended tag set. Empty/undefined = the tag is absent. */
  id3Album?: string | null;
  id3AlbumArtist?: string | null;
  id3Year?: number | null;
  id3Genre?: string | null;
  id3TrackNumber?: number | null;
  id3DiscNumber?: number | null;
  id3DurationMs?: number | null;
}

/**
 * P4.2 - full normalized metadata with the priority contract:
 *   1) embedded tags (never overwritten by the filename),
 *   2) filename fallback for title/artist only,
 *   3) null for everything that is genuinely unknown -
 * "Unknown" placeholders are decided by the UI, never invented here.
 */
export interface NormalizedTrackMetadata extends TrackMetadata {
  album: string | null;
  albumArtist: string | null;
  year: number | null;
  genre: string | null;
  trackNumber: number | null;
  discNumber: number | null;
  durationMs: number | null;
}

/**
 * Merge ID3 tags and the filename into lookup metadata.
 *
 * Per field: real metadata wins, the filename only fills what is missing.
 * A filename without a separator leaves the artist unknown — it is never
 * guessed from the title.
 */
export function resolveTrackMetadata(
  input: ResolveTrackMetadataInput,
): NormalizedTrackMetadata {
  const parsed = parseTrackFilename(input.filename);
  const id3Artist = cleanTag(input.id3Artist);
  const id3Title = cleanTag(input.id3Title);
  const id3Album = cleanTag(input.id3Album);
  const id3AlbumArtist = cleanTag(input.id3AlbumArtist);
  const id3Genre = cleanTag(input.id3Genre);

  const artist = id3Artist ?? parsed.artist;
  const artistSource: TrackMetadata["artistSource"] = id3Artist
    ? "id3"
    : parsed.artist
      ? "filename"
      : "unknown";

  const title = id3Title ?? parsed.title;
  const titleSource: TrackMetadata["titleSource"] = id3Title
    ? "id3"
    : "filename";

  // Album Artist must never fall back to Artist - they are different fields.
  const positiveInt = (value: number | null | undefined) =>
    typeof value === "number" && Number.isFinite(value) && value > 0
      ? Math.trunc(value)
      : null;

  return {
    artist,
    title,
    artistSource,
    titleSource,
    album: id3Album,
    albumArtist: id3AlbumArtist,
    year: positiveInt(input.id3Year),
    genre: id3Genre,
    trackNumber: positiveInt(input.id3TrackNumber),
    discNumber: positiveInt(input.id3DiscNumber),
    durationMs:
      typeof input.id3DurationMs === "number" && input.id3DurationMs > 0
        ? Math.round(input.id3DurationMs)
        : null,
  };
}

function cleanTag(value: string | null | undefined): string | null {
  if (typeof value !== "string") return null;
  const cleaned = value.trim();
  return cleaned.length > 0 ? cleaned : null;
}
