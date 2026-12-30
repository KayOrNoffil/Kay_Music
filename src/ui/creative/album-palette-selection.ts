// Pure selection rules for Album Color. Kept separate from React and Tauri so
// stale-palette and artwork-precedence behavior can be unit tested directly.

import type { AlbumPalette } from "./album-palette.ts";

export interface RemoteArtworkKeyState {
  /** Normalized remote URL the key was resolved for. */
  url: string;
  /** Cached local artwork key, or null after a failed resolve. */
  key: string | null;
}

export interface AlbumPaletteSample {
  seed: string;
  url: string;
  palette: AlbumPalette;
}

export function normalizeRemoteArtworkUrl(
  url: string | null | undefined,
): string | null {
  if (typeof url !== "string") {
    return null;
  }
  const trimmed = url.trim();
  return trimmed.length > 0 ? trimmed : null;
}

/**
 * A resolved remote key belongs only to the URL it was resolved for. This
 * guards the frame between a track switch and the async VK/SC lookup.
 */
export function selectResolvedRemoteArtworkKey(
  state: RemoteArtworkKeyState | null,
  remoteArtworkUrl: string | null | undefined,
): string | null {
  const normalized = normalizeRemoteArtworkUrl(remoteArtworkUrl);
  if (
    !normalized ||
    !state ||
    state.url !== normalized ||
    typeof state.key !== "string" ||
    state.key.length === 0
  ) {
    return null;
  }
  return state.key;
}

/** Local library artwork is authoritative; provider artwork beats fallback. */
export function selectAlbumArtworkKey(
  localArtworkKey: string | null | undefined,
  remoteArtworkKey: string | null | undefined,
): string | null {
  if (typeof localArtworkKey === "string" && localArtworkKey.length > 0) {
    return localArtworkKey;
  }
  return typeof remoteArtworkKey === "string" && remoteArtworkKey.length > 0
    ? remoteArtworkKey
    : null;
}

/**
 * A sampled palette is shown only for the exact track seed and image URL it
 * was extracted from. Otherwise the deterministic fallback for the new track
 * is used, never the previous track's colors.
 */
export function selectActiveAlbumPalette(
  enabled: boolean,
  seed: string,
  url: string | null | undefined,
  fallback: AlbumPalette,
  sample: AlbumPaletteSample | null,
): AlbumPalette | null {
  if (!enabled) {
    return null;
  }
  if (
    sample &&
    url &&
    sample.seed === seed &&
    sample.url === url &&
    sample.palette.source === "artwork"
  ) {
    return sample.palette;
  }
  return fallback;
}
