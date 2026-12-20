// Automatic lyrics lookup service for KAY Music M3 / Batch 5.
// Orchestrates cache checking, LRCLIB lookup, real in-flight deduplication,
// timeout/abort propagation and state mapping.

import {
  LRCLIBClient,
  durationMsToSeconds,
  type LookupOptions,
  type MappedLyricsData,
} from "./lrclib-client";
import type { LineData } from "./types";
import {
  generateCacheKey,
  addCacheEntry,
  clearAllCache,
  getCacheEntry,
  hasUsableLyricsContent,
  removeCacheEntry,
} from "./lyrics-cache";
import { validateSyncedLyricsTiming } from "./lyrics-sync-validation.ts";

/** Result of a lyrics lookup operation. */
export type LyricsLookupResult = {
  status: "success" | "not_found" | "error" | "cached" | "aborted";
  data?: import("./types").LyricsData;
  error?: string;
  errorCode?: string;
  cached: boolean;
};

export interface LookupCallParams {
  signal?: AbortSignal;
}

/** Service for automatic lyrics lookup. */
export class LyricsLookupService {
  private client: LRCLIBClient;
  private pendingLookups: Map<string, Promise<LyricsLookupResult>> = new Map();

  constructor(client: LRCLIBClient) {
    this.client = client;
  }

  private cacheKeyFor(options: LookupOptions): string {
    return generateCacheKey({
      trackName: options.trackName,
      artistName: options.artistName,
      albumName: options.albumName,
      durationMs: options.durationMs,
      version: options.version,
    });
  }

  /**
   * Get cached lyrics if (and only if) the entry is compatible, contains
   * usable content, and its timed lines fit the requested track duration.
   * getCacheEntry also rejects expired/malformed entries; an entry that fails
   * the timing rules is invalidated individually (never the whole cache).
   */
  private getCachedLyrics(
    cacheKey: string,
    options: LookupOptions,
  ): { data: any } | null {
    const entry = getCacheEntry(cacheKey);
    if (!entry) {
      return null;
    }
    const durationSec = durationMsToSeconds(options.durationMs);
    if (durationSec !== null) {
      const validation = validateSyncedLyricsTiming(
        entry.data?.lines,
        durationSec,
      );
      if (!validation.valid) {
        removeCacheEntry(cacheKey);
        return null;
      }
    }
    return { data: entry.data };
  }

  /** Perform a lyrics lookup with caching, deduplication, timeout and abort. */
  lookup(
    options: LookupOptions,
    params?: LookupCallParams,
  ): Promise<LyricsLookupResult> {
    if (params?.signal?.aborted) {
      return Promise.resolve({ status: "aborted", cached: false });
    }
    const cacheKey = this.cacheKeyFor(options);

    const cacheResult = this.getCachedLyrics(cacheKey, options);
    if (cacheResult) {
      return Promise.resolve({
        status: "cached",
        data: cacheResult.data as any,
        cached: true,
      });
    }

    const existing = this.pendingLookups.get(cacheKey);
    if (existing) {
      return existing;
    }

    let promise!: Promise<LyricsLookupResult>;
    promise = this.lookupInternal(options, cacheKey, params).finally(() => {
      if (this.pendingLookups.get(cacheKey) === promise) {
        this.pendingLookups.delete(cacheKey);
      }
    });
    this.pendingLookups.set(cacheKey, promise);
    return promise;
  }

  private async lookupInternal(
    options: LookupOptions,
    cacheKey: string,
    params?: LookupCallParams,
  ): Promise<LyricsLookupResult> {
    let rawResult: Awaited<ReturnType<LRCLIBClient["lookup"]>>;
    try {
      rawResult = await this.client.lookup(options, { signal: params?.signal });
    } catch (error) {
      return {
        status: "error",
        error: error instanceof Error ? error.message : String(error),
        cached: false,
      };
    }

    switch (rawResult.status) {
      case "found": {
        const mappedData: MappedLyricsData = rawResult.data;
        const lines: LineData[] = mappedData.lines || [];
        const lyricsData: import("./types").LyricsData = {
          plain: mappedData.plain,
          lines,
          lyricsfile: mappedData.lyricsfile,
          source: mappedData.source,
          trackId: mappedData.trackId,
          retrievedAt: mappedData.retrievedAt,
          cacheStatus: mappedData.cacheStatus,
          instrumental: mappedData.instrumental,
          hasWordSync: mappedData.hasWordSync,
        };

        if (lyricsData.instrumental) {
          return { status: "success", data: lyricsData, cached: false };
        }
        if (!hasUsableLyricsContent(lyricsData)) {
          return {
            status: "not_found",
            error: "LRCLIB returned no usable lyrics",
            cached: false,
          };
        }
        const durationSec = durationMsToSeconds(options.durationMs);
        const cached = addCacheEntry(
          cacheKey,
          lyricsData,
          "LRCLIB",
          lyricsData.hasWordSync ? "word-level" : "line-level",
          durationSec,
        );
        if (!cached) {
          // Defensive: invalid timing must never enter the cache.
          return { status: "not_found", error: "Lyrics timing invalid", cached: false };
        }
        return { status: "success", data: lyricsData, cached: false };
      }
      case "not_found":
        return {
          status: "not_found",
          error: rawResult.reason || "Lyrics not found",
          cached: false,
        };
      case "aborted":
        // Cancellation is not a user-visible network error.
        return { status: "aborted", cached: false };
      case "error":
        return {
          status: "error",
          error: rawResult.message || "LRCLIB lookup error",
          errorCode: rawResult.code,
          cached: false,
        };
      case "pending":
        return {
          status: "error",
          error: "Lookup pending",
          cached: false,
        };
      default:
        return {
          status: "error",
          error: "Unknown lookup result",
          cached: false,
        };
    }
  }

  /** Clear all cache and pending lookups; abort any in-flight requests. */
  clear(): void {
    clearAllCache();
    this.pendingLookups.clear();
    this.client.abortAll();
  }
}

/** Perform a single lyrics lookup with full caching pipeline. */
export function performLyricsLookup(
  client: LRCLIBClient,
  trackName: string,
  artistName?: string,
  params?: LookupCallParams,
): Promise<LyricsLookupResult> {
  const service = new LyricsLookupService(client);
  return service.lookup({ trackName, artistName }, params);
}
