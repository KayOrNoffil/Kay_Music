// SC-03: SoundCloud artwork bridge. Rust validates hosts, downloads and caches
// the image in the existing KAY artwork directory; no remote img-src is added.
import { invoke } from "@tauri-apps/api/core";
import { createArtworkCache } from "./artwork-cache.ts";

const MAX_CONCURRENT = 4;
let active = 0;
const queue: (() => void)[] = [];

function withLimit<T>(work: () => Promise<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const start = () => {
      active += 1;
      Promise.resolve()
        .then(work)
        .then(resolve, reject)
        .finally(() => {
          active -= 1;
          const next = queue.shift();
          if (next) {
            next();
          }
        });
    };
    if (active < MAX_CONCURRENT) {
      start();
    } else {
      queue.push(start);
    }
  });
}

const cache = createArtworkCache(
  (url) =>
    withLimit(async () => {
      if (typeof window === "undefined" || !("__TAURI_INTERNALS__" in window)) {
        return null;
      }
      const key = await invoke<string | null>("soundcloud_artwork_ensure", {
        artworkUrl: url,
      });
      return key && key.length > 0 ? key : null;
    }),
  { retryAfterMs: 30_000 },
);

export function isSoundcloudArtworkUrl(
  url: string | null | undefined,
): boolean {
  if (typeof url !== "string") {
    return false;
  }
  try {
    const parsed = new URL(url.trim());
    return (
      parsed.protocol === "https:" &&
      (parsed.hostname === "i1.sndcdn.com" || parsed.hostname === "a1.sndcdn.com")
    );
  } catch {
    return false;
  }
}

export function resolveSoundcloudArtworkKey(
  url: string | null | undefined,
): Promise<string | null> {
  const trimmed = url?.trim();
  if (!trimmed) {
    return Promise.resolve(null);
  }
  return cache.resolve(trimmed);
}

export function getCachedSoundcloudArtworkKey(
  url: string | null | undefined,
): string | null {
  const trimmed = url?.trim();
  return trimmed ? cache.getCachedUrl(trimmed) : null;
}

export function clearSoundcloudArtworkCache(): void {
  cache.clear();
}
