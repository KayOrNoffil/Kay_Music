// Provider routing for remote artwork. Both the visible thumbnail and the
// Album Color sampler call these helpers, so identical covers share the
// per-provider single-flight cache instead of downloading twice.

import {
  getCachedVkArtworkKey,
  resolveVkArtworkKey,
} from "./vk-artwork.ts";
import {
  getCachedSoundcloudArtworkKey,
  isSoundcloudArtworkUrl,
  resolveSoundcloudArtworkKey,
} from "./soundcloud-artwork.ts";

export type RemoteArtworkProvider = "vk" | "soundcloud";

/** Route only SoundCloud artwork to its bridge; all other providers use VK. */
export function remoteArtworkProvider(
  url: string | null | undefined,
): RemoteArtworkProvider {
  return isSoundcloudArtworkUrl(url) ? "soundcloud" : "vk";
}

export function getCachedRemoteArtworkKey(
  url: string | null | undefined,
): string | null {
  if (!url?.trim()) {
    return null;
  }
  return remoteArtworkProvider(url) === "soundcloud"
    ? getCachedSoundcloudArtworkKey(url)
    : getCachedVkArtworkKey(url);
}

export function resolveRemoteArtworkKey(
  url: string | null | undefined,
): Promise<string | null> {
  const trimmed = url?.trim();
  if (!trimmed) {
    return Promise.resolve(null);
  }
  return remoteArtworkProvider(trimmed) === "soundcloud"
    ? resolveSoundcloudArtworkKey(trimmed)
    : resolveVkArtworkKey(trimmed);
}
