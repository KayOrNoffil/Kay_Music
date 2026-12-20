// Batch 4 (QA-013/QA-014) — artwork cache & album fallback resolution.
//
// Artwork identity is the cache file key produced by Rust (`<hash>.<ext>`),
// never the album grouping identity (`Artist||Album`). The cache keeps only
// successful URLs permanently; failed lookups are retried after a bounded TTL
// and concurrent identical lookups share one in-flight promise.

export type ArtworkLoader = (key: string) => Promise<string | null>;

export interface ResolvedArtwork {
  key: string;
  url: string | null;
}

export interface ArtworkCacheOptions {
  now?: () => number;
  /** How long a failed lookup is remembered before another attempt. */
  retryAfterMs?: number;
}

export interface ArtworkCache {
  resolve(key: string): Promise<string | null>;
  getCachedUrl(key: string): string | null;
  /** Clear cached success/failure for one key (next resolve retries). */
  invalidate(key: string): void;
  /** Clear all cached success/failure entries and forget in-flight markers. */
  clear(): void;
  hasFailure(key: string): boolean;
}

export function createArtworkCache(
  loader: ArtworkLoader,
  options: ArtworkCacheOptions = {},
): ArtworkCache {
  const now = options.now ?? (() => Date.now());
  const retryAfterMs = options.retryAfterMs ?? 15_000;
  const success = new Map<string, string>();
  const failure = new Map<string, number>();
  const inFlight = new Map<string, Promise<string | null>>();

  function resolve(key: string): Promise<string | null> {
    const cached = success.get(key);
    if (cached !== undefined) {
      return Promise.resolve(cached);
    }
    const failedAt = failure.get(key);
    if (failedAt !== undefined && now() - failedAt < retryAfterMs) {
      return Promise.resolve(null);
    }
    const pending = inFlight.get(key);
    if (pending) {
      return pending;
    }
    let loaderPromise: Promise<string | null>;
    try {
      loaderPromise = Promise.resolve(loader(key));
    } catch (error) {
      loaderPromise = Promise.reject(error);
    }
    let request!: Promise<string | null>;
    request = loaderPromise
      .then((url) => {
        if (typeof url === "string" && url.length > 0) {
          success.set(key, url);
          failure.delete(key);
          return url;
        }
        // Not found / null URL: remember a bounded failure (retryable later),
        // never a permanent null cache entry.
        failure.set(key, now());
        return null;
      })
      .catch(() => {
        failure.set(key, now());
        return null;
      })
      .finally(() => {
        if (inFlight.get(key) === request) {
          inFlight.delete(key);
        }
      });
    inFlight.set(key, request);
    return request;
  }

  return {
    resolve,
    getCachedUrl: (key) => success.get(key) ?? null,
    invalidate: (key) => {
      success.delete(key);
      failure.delete(key);
    },
    clear: () => {
      success.clear();
      failure.clear();
      inFlight.clear();
    },
    hasFailure: (key) => failure.has(key),
  };
}

/**
 * Select the URL that may be shown for `effectiveKey` on this render. A
 * resolved result for a previous key is never shown for the new key, so
 * changing artwork_key cannot flash the old image as the new one.
 */
export function visibleArtworkUrl(
  effectiveKey: string | null,
  cachedUrl: string | null,
  resolved: ResolvedArtwork | null,
): string | null {
  if (!effectiveKey) {
    return null;
  }
  if (cachedUrl !== null) {
    return cachedUrl;
  }
  return resolved !== null && resolved.key === effectiveKey ? resolved.url : null;
}

/**
 * Resolve the album-level artwork file key from the album grouping identity.
 * The grouping key itself is never returned as an artwork key.
 */
export function resolveAlbumArtworkKey(
  albumKey: string | null | undefined,
  artworkByAlbum: ReadonlyMap<string, string | null>,
): string | null {
  if (!albumKey) {
    return null;
  }
  const key = artworkByAlbum.get(albumKey);
  return typeof key === "string" && key.length > 0 ? key : null;
}
