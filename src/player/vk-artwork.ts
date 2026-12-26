// VK cover art bridge: lazily asks Rust to download/cache the cover in the
// existing KAY artwork cache, dedupes by URL and limits concurrent requests.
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
      const key = await invoke<string | null>("vk_artwork_ensure", {
        artworkUrl: url,
      });
      return key && key.length > 0 ? key : null;
    }),
  { retryAfterMs: 30_000 },
);

export function resolveVkArtworkKey(url: string | null | undefined): Promise<string | null> {
  const trimmed = url?.trim();
  if (!trimmed) {
    return Promise.resolve(null);
  }
  return cache.resolve(trimmed);
}

export function getCachedVkArtworkKey(url: string | null | undefined): string | null {
  const trimmed = url?.trim();
  return trimmed ? cache.getCachedUrl(trimmed) : null;
}

export function clearVkArtworkCache(): void {
  cache.clear();
}
