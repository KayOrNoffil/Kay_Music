// LRCLIB Client for KAY Music
// M2: LRCLIB Client implementation
// Handles HTTP communication with LRCLIB API, rate limiting, retry logic,
// request deduplication, and response mapping to the LyricsData model.

import { parseLrc } from './lrc-parser';
import { simplifySearchTitle } from './track-metadata';
import {
  matchArtistNames,
  artistPrimarySegment as artistPrimarySegmentNormalized,
  type ArtistMatchQuality,
} from './artist-matching';
import { LineData, type LyricsData } from './types';
import { validateSyncedLyricsTiming } from './lyrics-sync-validation.ts';

// ========== Error Codes ==========

export enum LyricsErrorCode {
  NotFound = 'not_found',
  RateLimited = 'rate_limited',
  ServerError = 'server_error',
  NetworkError = 'network_error',
  Timeout = 'timeout',
  Aborted = 'aborted',
  InvalidResponse = 'invalid_response',
  Unknown = 'unknown',
}

/** Result of a lyrics lookup operation. */
export type LyricsResult =
  | { status: 'found'; data: MappedLyricsData; raw: LRCLIBResponse }
  | { status: 'not_found'; reason?: string }
  | { status: 'error'; code: LyricsErrorCode; message: string; retryable: boolean }
  | { status: 'aborted' }
  | { status: 'pending' };

/** Response from the LRCLIB API. The live API uses camelCase fields;
 *  snake_case aliases are still accepted for older fixtures/integrations. */
export interface LRCLIBResponse {
  plainLyrics?: string;
  syncedLyrics?: string;
  instrumental?: boolean;
  hasSyncedLyrics?: boolean;
  hasWordSync?: boolean;
  lyricsfile?: any;
  trackName?: string;
  artistName?: string;
  albumName?: string;
  duration?: number;
  track_name?: string;
  artist_name?: string;
  album_name?: string;
  plain_lyrics?: string;
  synced_lyrics?: string;
}

/** Mapped lyrics data compatible with the LyricsData model. */
export interface MappedLyricsData {
  plain: string;
  lines: LineData[];
  lyricsfile?: any;
  source: 'LRCLIB' | 'local' | 'embedded';
  trackId: string;
  retrievedAt: number;
  cacheStatus: 'fresh' | 'stale' | 'missed';
  instrumental: boolean;
  hasWordSync: boolean;
}

/** Options for a lookup request. */
export interface LookupOptions {
  trackName: string;
  artistName?: string;
  albumName?: string;
  durationMs?: number;
  trackId?: string;
  /** Optional version/edition discriminator for cache/scoring identity. */
  version?: string;
}

/** Result of deduplication check. */
export type DedupResult = 'same-request' | 'different-request';

/** Normalize track filename: strip audio extensions (.mp3, .flac, .ogg, .m4a, .aac, .opus, .wav)
 *  while preserving legitimate dots inside the title and Unicode characters.
 *  Preferred: use embedded metadata when available.
 *  Falls back to filename stripping when metadata is not accessible. */
function normalizeTrackName(filename: string): string {
  const audioExtensions = new Set(['mp3', 'flac', 'ogg', 'm4a', 'aac', 'opus', 'wav']);
  const lastDot = filename.lastIndexOf('.');
  if (lastDot > 0 && lastDot < filename.length - 1) {
    const ext = filename.substring(lastDot + 1).toLowerCase();
    if (audioExtensions.has(ext)) {
      return filename.substring(0, lastDot);
    }
  }
  return filename;
}

// ========== Matching / duration normalization ==========

/** Exact-ish tolerance for comparing a track duration with LRCLIB's seconds. */
export const DURATION_MATCH_TOLERANCE_SEC = 2;
export const DURATION_ACCEPTABLE_MIN_TOLERANCE_SEC = 3;
export const DURATION_ACCEPTABLE_RATIO = 0.03;
export const DURATION_ACCEPTABLE_MAX_TOLERANCE_SEC = 10;

/** Convert milliseconds to seconds for BOTH request params and comparison. */
export function durationMsToSeconds(
  durationMs: number | null | undefined,
): number | null {
  if (
    typeof durationMs !== "number" ||
    !Number.isFinite(durationMs) ||
    durationMs <= 0
  ) {
    return null;
  }
  return durationMs / 1000;
}

/** Accepted duration drift for a candidate (3%, at least 3s, at most 10s). */
export function durationMatchToleranceSec(durationSec: number): number {
  if (!Number.isFinite(durationSec) || durationSec <= 0) return 0;
  return Math.min(
    DURATION_ACCEPTABLE_MAX_TOLERANCE_SEC,
    Math.max(
      DURATION_ACCEPTABLE_MIN_TOLERANCE_SEC,
      durationSec * DURATION_ACCEPTABLE_RATIO,
    ),
  );
}

const VERSION_MARKERS = new Set([
  "remix",
  "live",
  "cover",
  "acoustic",
  "instrumental",
  "edit",
  "mix",
  "version",
  "remaster",
  "remastered",
  "extended",
  "radio",
  "slowed",
  "sped",
  "nightcore",
  "reprise",
  // Non-content edition/label words found in streaming metadata.
  "official",
  "video",
  "audio",
  "lyrics",
  "lyric",
  "hd",
  "hq",
  "explicit",
  "clean",
  "mono",
  "stereo",
  "deluxe",
  "bonus",
  "original",
  "album",
  "single",
  "clip",
  "4k",
  "full",
]);

// Edition/label words keep the same lyrics as the original recording; they are
// stripped from the base title but do not by themselves reject a candidate.
// "live", "remix", "edit", "cover" etc. stay significant and are still compared.
const NON_CONTENT_VERSION_MARKERS = new Set([
  "remaster",
  "remastered",
  "official",
  "video",
  "audio",
  "lyrics",
  "lyric",
  "hd",
  "hq",
  "explicit",
  "clean",
  "mono",
  "stereo",
  "deluxe",
  "bonus",
  "original",
  "album",
  "single",
  "clip",
  "4k",
  "full",
]);

/** Unicode-aware matching normalization (preserves all scripts). */
export function normalizeForMatch(value: unknown): string {
  return String(value ?? "")
    .normalize("NFC")
    .replace(/[À-ž]/g, (ch) => ch.normalize("NFD").replace(/\p{M}+/gu, ""))
    .replace(/['’‘`´]/g, "")
    .replace(/&/g, " and ")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim()
    .replace(/\s+/g, " ");
}

/** Normalize LRCLIB fields from camelCase API responses (and legacy snake_case). */
export function normalizeLrclibResponse(raw: any): LRCLIBResponse {
  const str = (camel: string, snake: string): string | undefined => {
    const value = raw?.[camel] ?? raw?.[snake];
    return typeof value === "string" ? value : undefined;
  };
  const bool = (camel: string, snake: string): boolean | undefined => {
    const value = raw?.[camel] ?? raw?.[snake];
    return typeof value === "boolean" ? value : undefined;
  };
  const durationRaw = raw?.duration;
  const duration =
    typeof durationRaw === "number" &&
    Number.isFinite(durationRaw) &&
    durationRaw > 0
      ? durationRaw
      : undefined;
  const trackName = str("trackName", "track_name");
  const artistName = str("artistName", "artist_name");
  const albumName = str("albumName", "album_name");
  return {
    plainLyrics: str("plainLyrics", "plain_lyrics"),
    syncedLyrics: str("syncedLyrics", "synced_lyrics"),
    instrumental: bool("instrumental", "instrumental"),
    hasSyncedLyrics: bool("hasSyncedLyrics", "has_synced_lyrics"),
    hasWordSync: bool("hasWordSync", "has_word_sync"),
    lyricsfile: raw?.lyricsfile ?? undefined,
    trackName,
    artistName,
    albumName,
    duration,
    track_name: trackName,
    artist_name: artistName,
    album_name: albumName,
  };
}

export interface TitleVersionInfo {
  base: string;
  tokens: string[];
  markers: string[];
  significantMarkers: string[];
}

/** Split a title into a base title and its version/remix markers. */
export function titleVersionInfo(rawTitle: unknown): TitleVersionInfo {
  const normalized = normalizeForMatch(
    simplifySearchTitle(normalizeTrackName(String(rawTitle ?? ""))),
  );
  const tokens = normalized.split(" ").filter(Boolean);
  const hasRemaster = tokens.some((token) =>
    NON_CONTENT_VERSION_MARKERS.has(token),
  );
  const markers = [
    ...new Set(tokens.filter((token) => VERSION_MARKERS.has(token))),
  ].sort();
  const significantMarkers = markers.filter(
    (token) => !NON_CONTENT_VERSION_MARKERS.has(token),
  );
  const baseTokens = tokens.filter((token) => {
    if (VERSION_MARKERS.has(token)) return false;
    if (hasRemaster && /^(19|20)\d{2}$/.test(token)) return false;
    return true;
  });
  return {
    base: baseTokens.join(" "),
    tokens: baseTokens,
    markers,
    significantMarkers,
  };
}

function sameStringSet(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  const setB = new Set(b);
  return a.every((item) => setB.has(item));
}

export type MatchConfidence = "confident" | "probable" | "doubtful" | "none";

export interface CandidateMatchResult {
  matched: boolean;
  score: number;
  reason?: string;
  normalized: LRCLIBResponse;
  titleQuality?: "exact" | "prefix" | "fuzzy";
  artistQuality?: "exact" | "primary" | "none";
  artistMatchQuality?: ArtistMatchQuality;
  durationDiffSec?: number | null;
  markersExact?: boolean;
  titleSimilarity?: number;
  confidence?: MatchConfidence;
  /** Plausible enough to show for manual review (never auto-applied). */
  potential?: boolean;
  albumMatch?: boolean;
}

function rejectMatch(
  normalized: LRCLIBResponse,
  reason: string,
  extra: Partial<CandidateMatchResult> = {},
): CandidateMatchResult {
  return {
    matched: false,
    score: Number.NEGATIVE_INFINITY,
    reason,
    normalized,
    confidence: extra.potential ? "doubtful" : "none",
    ...extra,
  };
}

/** Primary artist segment before featured-artist separators. */
export function artistPrimarySegment(raw: unknown): string {
  return artistPrimarySegmentNormalized(raw);
}

const TITLE_FUZZY_AUTO_MIN = 0.82;
const TITLE_FUZZY_REVIEW_MIN = 0.35;

function compactMatchText(value: string): string {
  return value.replace(/\s+/g, "");
}

function editDistanceRatio(a: string, b: string): number {
  if (!a && !b) return 1;
  const maxLen = Math.max(a.length, b.length);
  if (maxLen === 0) return 1;
  let previous = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i += 1) {
    const current = [i];
    for (let j = 1; j <= b.length; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      current[j] = Math.min(
        previous[j] + 1,
        current[j - 1] + 1,
        previous[j - 1] + cost,
      );
    }
    previous = current;
  }
  return 1 - previous[b.length] / maxLen;
}

/**
 * Title similarity for already-normalized base titles (punctuation/case and
 * edition markers removed). Combines token Dice overlap and compact edit
 * similarity; returns 1 for identical normalized titles.
 */
export function titleSimilarity(a: string, b: string): number {
  const left = normalizeForMatch(a);
  const right = normalizeForMatch(b);
  if (!left || !right) return 0;
  if (left === right) return 1;
  const leftTokens = left.split(" ").filter(Boolean);
  const rightTokens = right.split(" ").filter(Boolean);
  const setRight = new Set(rightTokens);
  let overlap = 0;
  for (const token of leftTokens) {
    if (setRight.has(token)) overlap += 1;
  }
  const dice =
    leftTokens.length + rightTokens.length > 0
      ? (2 * overlap) / (leftTokens.length + rightTokens.length)
      : 0;
  const editRatio = editDistanceRatio(
    compactMatchText(left),
    compactMatchText(right),
  );
  return Math.max(dice, editRatio);
}

/**
 * Hard match gates + score for one LRCLIB candidate.
 * Artist/title/version/duration mismatches return matched=false instead of
 * relying on a high score to outrank a wrong result. Candidates that fail a
 * strict gate can still be flagged as `potential` (manual review only).
 */
export function evaluateSearchCandidateMatch(
  options: LookupOptions,
  raw: any,
): CandidateMatchResult {
  const normalized = normalizeLrclibResponse(raw);

  const req = titleVersionInfo(options.trackName);
  const res = titleVersionInfo(normalized.trackName ?? "");
  if (!req.base || !res.base) return rejectMatch(normalized, "title-missing");
  if (!sameStringSet(req.significantMarkers, res.significantMarkers)) {
    return rejectMatch(normalized, "version-mismatch");
  }

  // Artist gate first: fuzzy artist similarity is never an auto-match.
  let artistQuality: "exact" | "primary" | "none" = "none";
  let artistMatchQuality: ArtistMatchQuality = "none";
  let artistConfident = false;
  if (options.artistName && options.artistName.trim()) {
    const resArtist = normalizeForMatch(normalized.artistName ?? "");
    if (!resArtist) {
      return rejectMatch(normalized, "artist-missing");
    }
    const artistMatch = matchArtistNames(
      options.artistName,
      normalized.artistName ?? "",
    );
    artistMatchQuality = artistMatch.quality;
    if (!artistMatch.confident) {
      return rejectMatch(normalized, "artist-mismatch", {
        artistMatchQuality,
        potential: false,
      });
    }
    artistConfident = true;
    artistQuality =
      normalizeForMatch(options.artistName) ===
      normalizeForMatch(normalized.artistName ?? "")
        ? "exact"
        : "primary";
  }

  let titleQuality: "exact" | "prefix" | "fuzzy";
  let similarity = 1;
  if (req.base === res.base) {
    titleQuality = "exact";
  } else if (
    req.tokens.length > res.tokens.length &&
    req.base.startsWith(res.base + " ") &&
    res.tokens.length >= Math.ceil(req.tokens.length * 0.5)
  ) {
    titleQuality = "prefix";
    similarity = titleSimilarity(req.base, res.base);
  } else {
    similarity = titleSimilarity(req.base, res.base);
    if (similarity >= TITLE_FUZZY_AUTO_MIN) {
      titleQuality = "fuzzy";
    } else {
      const potential =
        artistConfident && similarity >= TITLE_FUZZY_REVIEW_MIN;
      return rejectMatch(normalized, "title-mismatch", {
        artistQuality,
        artistMatchQuality,
        titleSimilarity: similarity,
        potential,
      });
    }
  }

  const reqDur = durationMsToSeconds(options.durationMs);
  const resDur =
    typeof normalized.duration === "number" ? normalized.duration : null;
  let durationDiffSec: number | null = null;
  let durationWithin = true;
  if (reqDur !== null && resDur !== null) {
    const diff = Math.abs(reqDur - resDur);
    durationDiffSec = diff;
    durationWithin = diff <= durationMatchToleranceSec(reqDur);
    if (!durationWithin) {
      return rejectMatch(normalized, "duration-mismatch", {
        titleQuality,
        artistQuality,
        artistMatchQuality,
        titleSimilarity: similarity,
        durationDiffSec,
        potential: false,
      });
    }
  }

  const albumMatch = albumNamesMatch(options.albumName, normalized.albumName);
  if (titleQuality === "fuzzy") {
    const supported =
      artistConfident &&
      ((durationDiffSec !== null && durationWithin) ||
        (durationDiffSec === null && albumMatch)) &&
      (similarity >= 0.9 || durationDiffSec !== null);
    if (!supported) {
      return rejectMatch(normalized, "title-mismatch", {
        artistQuality,
        artistMatchQuality,
        titleSimilarity: similarity,
        durationDiffSec,
        potential: artistConfident,
      });
    }
  }

  const markersExact = sameStringSet(req.markers, res.markers);
  let score =
    titleQuality === "exact"
      ? 20
      : titleQuality === "prefix"
        ? 12
        : 10 + Math.round(similarity * 6);
  if (markersExact) score += 3;
  if (artistConfident) {
    if (artistMatchQuality === "exact") score += 15;
    else if (artistMatchQuality === "alias") score += 13;
    else score += 10;
  }
  if (durationDiffSec !== null) {
    score +=
      durationDiffSec <= DURATION_MATCH_TOLERANCE_SEC ? 8 : 4;
  }
  if (albumMatch) score += 3;

  const hasLyrics =
    (normalized.plainLyrics ?? "").trim().length > 0 ||
    (normalized.syncedLyrics ?? "").trim().length > 0;
  if (hasLyrics) score += 10;
  else if (normalized.instrumental === true) score += 2;

  const confidence: MatchConfidence =
    titleQuality === "fuzzy"
      ? "probable"
      : score >= 45
        ? "confident"
        : score >= 32
          ? "probable"
          : "doubtful";

  return {
    matched: true,
    score,
    normalized,
    titleQuality,
    artistQuality,
    artistMatchQuality,
    durationDiffSec,
    markersExact,
    titleSimilarity: similarity,
    confidence,
    albumMatch,
  };
}

function albumNamesMatch(requestAlbum: unknown, responseAlbum: unknown): boolean {
  const a = normalizeForMatch(requestAlbum);
  const b = normalizeForMatch(responseAlbum);
  if (!a || !b) return false;
  if (a === b) return true;
  return titleSimilarity(a, b) >= 0.9;
}

/** Score one LRCLIB search candidate; rejected candidates get -Infinity. */
export function scoreSearchCandidate(
  options: LookupOptions,
  result: any,
): number {
  const evaluation = evaluateSearchCandidateMatch(options, result);
  return evaluation.matched ? evaluation.score : Number.NEGATIVE_INFINITY;
}

interface MappedCandidateOk {
  ok: true;
  score: number;
  data: MappedLyricsData;
  raw: LRCLIBResponse;
}

interface MappedCandidateReject {
  ok: false;
  reason: string;
}

type PreparedCandidate = MappedCandidateOk | MappedCandidateReject;

function prepareCandidate(options: LookupOptions, raw: any): PreparedCandidate {
  const evaluation = evaluateSearchCandidateMatch(options, raw);
  if (!evaluation.matched) {
    return { ok: false, reason: evaluation.reason ?? "match" };
  }
  const response = evaluation.normalized;
  let plain = response.plainLyrics ?? "";
  let lines: LineData[] = [];
  let hasWordSync = false;
  if (response.syncedLyrics && response.syncedLyrics.length > 0) {
    const parsed = parseLrc(response.syncedLyrics);
    const effectiveDuration =
      durationMsToSeconds(options.durationMs) ??
      (typeof response.duration === "number" ? response.duration : null);
    const validation = validateSyncedLyricsTiming(
      parsed.lines,
      effectiveDuration,
    );
    if (!validation.valid) {
      return {
        ok: false,
        reason: `invalid-sync:${validation.reason ?? "unknown"}`,
      };
    }
    lines = parsed.lines;
    // Real per-word timings are a property of the payload, not a guess.
    hasWordSync = parsed.hasWordTimestamps;
    if (plain.trim().length === 0) plain = parsed.plain;
  }
  const data: MappedLyricsData = {
    plain,
    lines,
    lyricsfile: undefined,
    source: "LRCLIB",
    trackId: "",
    retrievedAt: Date.now(),
    cacheStatus: "fresh",
    instrumental: response.instrumental === true,
    hasWordSync,
  };
  // At otherwise equal matches, prefer real enhanced-LRC word timings, then
  // richer/more complete timed lyrics (bounded so it cannot cross match gates).
  const completeness = Math.min(
    1,
    lines.length * 0.01 + plain.length / 100000,
  );
  const score = evaluation.score + (hasWordSync ? 2 : 0) + completeness;
  return { ok: true, score, data, raw: response };
}

/** Build lyrics data for an explicitly selected LRCLIB id (no match gates). */
function prepareManualLyrics(raw: any, id: string): MappedLyricsData | null {
  const response = normalizeLrclibResponse(raw);
  let plain = (response.plainLyrics ?? "").trim();
  let lines: LineData[] = [];
  let hasWordSync = false;
  if (response.syncedLyrics && response.syncedLyrics.length > 0) {
    const parsed = parseLrc(response.syncedLyrics);
    const validation = validateSyncedLyricsTiming(
      parsed.lines,
      typeof response.duration === "number" ? response.duration : undefined,
    );
    if (validation.valid) {
      lines = parsed.lines;
      hasWordSync = parsed.hasWordTimestamps;
    }
    if (!plain) plain = parsed.plain.trim();
  }
  if (!plain && lines.length === 0 && response.instrumental !== true) {
    return null;
  }
  return {
    plain,
    lines,
    lyricsfile: response.lyricsfile,
    source: "LRCLIB",
    trackId: id,
    retrievedAt: Date.now(),
    cacheStatus: "fresh",
    instrumental: response.instrumental === true,
    hasWordSync,
  };
}

function candidateSignature(candidate: MappedCandidateOk): string {
  // Equal lyrics are equivalent duplicates (pick one deterministically).
  // Different lyrics at the same score are ambiguous.
  return JSON.stringify([
    candidate.data.plain,
    candidate.data.lines.map((line) => [
      line.text,
      line.startTime,
      line.endTime ?? null,
      line.words?.map((word) => [word.text, word.startTime, word.endTime ?? null]) ?? null,
    ]),
  ]);
}

/** Select one unambiguous matching candidate from /api/search results. */
export function selectBestSearchResult(
  options: LookupOptions,
  results: readonly any[],
): LyricsResult {
  const prepared: MappedCandidateOk[] = [];
  for (const result of results) {
    const candidate = prepareCandidate(options, result);
    if (candidate.ok) prepared.push(candidate);
  }
  if (prepared.length === 0) {
    return { status: "not_found", reason: "no-matching-candidate" };
  }
  let bestScore = Number.NEGATIVE_INFINITY;
  for (const candidate of prepared) {
    if (candidate.score > bestScore) bestScore = candidate.score;
  }
  const top = prepared.filter((candidate) => candidate.score === bestScore);
  const signatures = new Set(top.map(candidateSignature));
  if (signatures.size > 1) {
    return { status: "not_found", reason: "ambiguous-candidates" };
  }
  return { status: "found", data: top[0].data, raw: top[0].raw };
}

// ========== D7: Multiple lyrics candidates ==========

export type LyricsCandidateStatus =
  | "recommended"
  | "valid"
  | "alternative"
  | "review"
  | "rejected";

export type LyricsCandidateSyncType = "word" | "line" | "plain" | "instrumental";

export interface LyricsCandidateItem {
  id: string;
  lrclibId: string;
  trackName: string;
  artistName: string;
  albumName: string | null;
  durationSec: number | null;
  syncType: LyricsCandidateSyncType;
  hasWordSync: boolean;
  status: LyricsCandidateStatus;
  score: number;
  reason?: string;
  previewLines: string[];
  data?: LyricsData;
  /** Full plain text for manual viewing even when not auto-matchable. */
  manualLyrics?: string;
  confidence?: MatchConfidence;
}

export interface LyricsCandidateSearchResult {
  status: "success" | "not_found" | "error" | "aborted";
  candidates: LyricsCandidateItem[];
  error?: string;
  errorCode?: string;
}

function candidatePreviewLines(raw: any, normalized: LRCLIBResponse): string[] {
  const synced = normalized.syncedLyrics ?? "";
  if (synced) {
    const parsed = parseLrc(synced);
    const lines = parsed.lines
      .map((line) => line.text.trim())
      .filter(Boolean)
      .slice(0, 3);
    if (lines.length > 0) return lines;
  }
  const plain = normalized.plainLyrics ?? (typeof raw?.plainLyrics === "string" ? raw.plainLyrics : "");
  return plain
    .split(/\r?\n/)
    .map((line: string) => line.trim())
    .filter(Boolean)
    .slice(0, 3);
}

function candidateCompleteness(data: LyricsData): number {
  const linesWeight = data.lines.length * 20;
  const wordsWeight = data.lines.reduce(
    (sum, line) => sum + (line.words?.length ?? 0) * 2,
    0,
  );
  return linesWeight + wordsWeight + data.plain.length;
}

/** Evaluate raw /api/search results into candidate view models with strict
 *  validation. Rejected candidates keep metadata/preview for transparency but
 *  never carry selectable lyrics data. */
export function buildLyricsCandidates(
  options: LookupOptions,
  rawResults: readonly any[],
): LyricsCandidateItem[] {
  const items: LyricsCandidateItem[] = rawResults.map((raw, index) => {
    const normalized = normalizeLrclibResponse(raw);
    const lrclibId =
      raw?.id !== undefined && raw?.id !== null && String(raw.id).trim().length > 0
        ? String(raw.id)
        : "";
    const id = lrclibId || `candidate-${index}-${normalized.trackName ?? "unknown"}`;
    const evaluation = evaluateSearchCandidateMatch(options, raw);
    const prepared = prepareCandidate(options, raw);
    let syncType: LyricsCandidateSyncType = "plain";
    let hasWordSync = false;
    let data: LyricsData | undefined;
    let reason: string | undefined;
    let score = evaluation.matched ? evaluation.score : Number.NEGATIVE_INFINITY;
    let manualLyrics = (normalized.plainLyrics ?? "").trim();
    if (!manualLyrics && normalized.syncedLyrics) {
      manualLyrics = parseLrc(normalized.syncedLyrics).plain.trim();
    }
    if (prepared.ok) {
      data = {
        plain: prepared.data.plain,
        lines: prepared.data.lines,
        lyricsfile: prepared.data.lyricsfile,
        source: prepared.data.source,
        trackId: lrclibId,
        retrievedAt: prepared.data.retrievedAt,
        cacheStatus: prepared.data.cacheStatus,
        instrumental: prepared.data.instrumental,
        hasWordSync: prepared.data.hasWordSync,
      };
      hasWordSync = prepared.data.hasWordSync;
      if (prepared.data.instrumental) syncType = "instrumental";
      else if (prepared.data.hasWordSync) syncType = "word";
      else if (prepared.data.lines.length > 0) syncType = "line";
      else syncType = "plain";
      score = prepared.score;
    } else {
      reason = prepared.reason;
      const synced = normalized.syncedLyrics ?? "";
      if (normalized.instrumental === true) {
        syncType = "instrumental";
      } else if (synced) {
        const parsed = parseLrc(synced);
        hasWordSync = parsed.hasWordTimestamps;
        syncType = parsed.hasWordTimestamps
          ? "word"
          : parsed.lines.length > 0
            ? "line"
            : "plain";
      }
    }
    return {
      id,
      lrclibId,
      trackName: normalized.trackName ?? "",
      artistName: normalized.artistName ?? "",
      albumName: normalized.albumName ?? null,
      durationSec:
        typeof normalized.duration === "number" ? normalized.duration : null,
      syncType,
      hasWordSync,
      status: prepared.ok ? "valid" : evaluation.potential ? "review" : "rejected",
      score,
      reason,
      previewLines: candidatePreviewLines(raw, normalized),
      data,
      manualLyrics: manualLyrics || undefined,
      confidence: evaluation.confidence,
    };
  });

  const valid = items
    .filter((item) => item.status === "valid" && item.data)
    .sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      if (a.hasWordSync !== b.hasWordSync) return a.hasWordSync ? -1 : 1;
      return (
        candidateCompleteness(b.data as LyricsData) -
        candidateCompleteness(a.data as LyricsData)
      );
    });
  if (valid.length > 0) {
    const recommended = valid[0];
    recommended.status = "recommended";
    const recBase = titleVersionInfo(recommended.trackName).base;
    for (const item of valid.slice(1)) {
      const sameCore =
        titleVersionInfo(item.trackName).base === recBase &&
        matchArtistNames(item.artistName, recommended.artistName).confident &&
        (recommended.durationSec === null ||
          item.durationSec === null ||
          Math.abs(recommended.durationSec - item.durationSec) <=
            DURATION_MATCH_TOLERANCE_SEC);
      item.status = sameCore ? "valid" : "alternative";
    }
  }
  return items;
}

function sleepAbortable(
  ms: number,
  signal?: AbortSignal,
): Promise<boolean> {
  if (signal?.aborted) {
    return Promise.resolve(false);
  }
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      cleanup();
      resolve(true);
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      cleanup();
      resolve(false);
    };
    const cleanup = () => {
      signal?.removeEventListener("abort", onAbort);
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

// ========== Rate Limiting ==========

/** Rate limiter that ensures a minimum interval between requests. */
class RateLimiter {
  private lastRequestMs: number = 0;
  private readonly minIntervalMs: number;

  constructor(minIntervalMs: number = 1000) {
    this.minIntervalMs = minIntervalMs;
  }

  /** Wait if needed (abortable); returns false when the signal aborts. */
  async waitIfNeeded(signal?: AbortSignal): Promise<boolean> {
    if (signal?.aborted) {
      return false;
    }
    const now = Date.now();
    const elapsed = now - this.lastRequestMs;
    if (elapsed < this.minIntervalMs) {
      const waitTime = this.minIntervalMs - elapsed;
      const completed = await sleepAbortable(waitTime, signal);
      if (!completed) {
        return false;
      }
    }
    this.lastRequestMs = Date.now();
    return true;
  }
}

// ========== LRCLIB Client ==========

export class LRCLIBClient {
  private readonly rateLimiter: RateLimiter;
  private readonly clientId: string;
  private readonly timeoutMs: number;
  private pendingRequests: Map<
    string,
    { controller: AbortController; promise: Promise<LyricsResult> }
  > = new Map();
  private candidateSearchCache: Map<
    string,
    { expiresAt: number; result: LyricsCandidateSearchResult }
  > = new Map();

  constructor(options: {
    timeoutMs?: number;
    clientId?: string;
    rateLimitIntervalMs?: number;
  }) {
    this.clientId = options.clientId ?? 'kay-music/1.0';
    this.timeoutMs = options.timeoutMs ?? 10_000;
    this.rateLimiter = new RateLimiter(options.rateLimitIntervalMs ?? 1000);
  }

  /** Check if a request with these parameters is already pending. */
  checkDedup(options: LookupOptions): DedupResult {
    return this.pendingRequests.has(this.requestKey(options))
      ? 'same-request'
      : 'different-request';
  }

  private requestKey(options: LookupOptions): string {
    return `${options.trackId || ''}|${options.trackName}|${options.artistName || ''}|${options.albumName || ''}|${options.durationMs ?? ''}|${options.version ?? ''}`;
  }

  /** Abort all pending requests. */
  abortAll(): void {
    this.pendingRequests.forEach(({ controller }) => controller.abort('cancelled'));
    this.pendingRequests.clear();
  }

  private abortedOrTimeout(timedOut: boolean): LyricsResult {
    if (timedOut) {
      return {
        status: 'error',
        code: LyricsErrorCode.Timeout,
        message: 'Lyrics request timed out',
        retryable: true,
      };
    }
    return { status: 'aborted' };
  }

  /** D7: fetch and validate multiple /api/search candidates for manual
   *  selection. Never selects/recommends the first result blindly. */
  async searchCandidates(
    options: LookupOptions,
    params?: { signal?: AbortSignal; force?: boolean },
  ): Promise<LyricsCandidateSearchResult> {
    const externalSignal = params?.signal;
    if (externalSignal?.aborted) {
      return { status: "aborted", candidates: [] };
    }
    const cacheKey = this.requestKey(options);
    if (!params?.force) {
      const cached = this.candidateSearchCache.get(cacheKey);
      if (cached && cached.expiresAt > Date.now()) {
        return cached.result;
      }
      if (cached) {
        this.candidateSearchCache.delete(cacheKey);
      }
    } else {
      this.candidateSearchCache.delete(cacheKey);
    }
    const controller = new AbortController();
    let timedOut = false;
    let timeoutHandle: ReturnType<typeof setTimeout> | null = null;
    const onExternalAbort = () => controller.abort("cancelled");
    externalSignal?.addEventListener("abort", onExternalAbort, { once: true });
    if (this.timeoutMs > 0) {
      timeoutHandle = setTimeout(() => {
        timedOut = true;
        controller.abort("timeout");
      }, this.timeoutMs);
    }
    try {
      const ready = await this.rateLimiter.waitIfNeeded(controller.signal);
      if (!ready) {
        if (timedOut) {
          return {
            status: "error",
            candidates: [],
            error: "Lyrics search timed out",
            errorCode: LyricsErrorCode.Timeout,
          };
        }
        return { status: "aborted", candidates: [] };
      }
      const urls = this.buildLookupAttempts(options).filter((url) =>
        url.includes("/api/search"),
      );
      for (const url of urls) {
        if (controller.signal.aborted) {
          break;
        }
        try {
          const response = await fetch(url, {
            signal: controller.signal,
            headers: {
              "X-User-Agent": this.clientId,
              Accept: "application/json",
            },
          });
          if (response.status === 404) continue;
          if (!response.ok) {
            return {
              status: "error",
              candidates: [],
              error: `HTTP ${response.status}`,
              errorCode:
                response.status === 429
                  ? LyricsErrorCode.RateLimited
                  : LyricsErrorCode.Unknown,
            };
          }
          let data: any;
          try {
            data = await response.json();
          } catch {
            return {
              status: "error",
              candidates: [],
              error: "Invalid JSON response",
              errorCode: LyricsErrorCode.InvalidResponse,
            };
          }
          if (!Array.isArray(data)) {
            return {
              status: "error",
              candidates: [],
              error: "Invalid search response",
              errorCode: LyricsErrorCode.InvalidResponse,
            };
          }
          if (data.length === 0) continue;
          const result: LyricsCandidateSearchResult = {
            status: "success",
            candidates: buildLyricsCandidates(options, data),
          };
          if (this.candidateSearchCache.size >= 100) {
            this.candidateSearchCache.clear();
          }
          this.candidateSearchCache.set(cacheKey, {
            expiresAt: Date.now() + 5 * 60 * 1000,
            result,
          });
          return result;
        } catch (error: any) {
          if (
            controller.signal.aborted ||
            error?.name === "AbortError" ||
            error?.name === "AbortTimeout"
          ) {
            if (timedOut) {
              return {
                status: "error",
                candidates: [],
                error: "Lyrics search timed out",
                errorCode: LyricsErrorCode.Timeout,
              };
            }
            return { status: "aborted", candidates: [] };
          }
          return {
            status: "error",
            candidates: [],
            error: error?.message || "Network error",
            errorCode: LyricsErrorCode.NetworkError,
          };
        }
      }
      if (timedOut) {
        return {
          status: "error",
          candidates: [],
          error: "Lyrics search timed out",
          errorCode: LyricsErrorCode.Timeout,
        };
      }
      if (controller.signal.aborted) {
        return { status: "aborted", candidates: [] };
      }
      return { status: "not_found", candidates: [] };
    } finally {
      if (timeoutHandle !== null) clearTimeout(timeoutHandle);
      externalSignal?.removeEventListener("abort", onExternalAbort);
    }
  }

  /** Perform a lookup via LRCLIB API. Duplicate in-flight requests share one promise. */
  async lookup(
    options: LookupOptions,
    params?: { signal?: AbortSignal },
  ): Promise<LyricsResult> {
    const externalSignal = params?.signal;
    if (externalSignal?.aborted) {
      return { status: 'aborted' };
    }
    const key = this.requestKey(options);
    const existing = this.pendingRequests.get(key);
    if (existing) {
      return existing.promise;
    }

    const controller = new AbortController();
    let timedOut = false;
    let timeoutHandle: ReturnType<typeof setTimeout> | null = null;
    const onExternalAbort = () => controller.abort('cancelled');
    externalSignal?.addEventListener('abort', onExternalAbort, { once: true });
    if (this.timeoutMs > 0) {
      timeoutHandle = setTimeout(() => {
        timedOut = true;
        controller.abort('timeout');
      }, this.timeoutMs);
    }
    let promise!: Promise<LyricsResult>;
    promise = this.executeLookup(options, controller.signal, () => timedOut)
      .finally(() => {
        if (timeoutHandle !== null) clearTimeout(timeoutHandle);
        externalSignal?.removeEventListener('abort', onExternalAbort);
        if (this.pendingRequests.get(key)?.promise === promise) {
          this.pendingRequests.delete(key);
        }
      });
    this.pendingRequests.set(key, { controller, promise });
    return promise;
  }

  private async executeLookup(
    options: LookupOptions,
    signal: AbortSignal,
    isTimedOut: () => boolean,
  ): Promise<LyricsResult> {
    const ready = await this.rateLimiter.waitIfNeeded(signal);
    if (!ready) {
      return this.abortedOrTimeout(isTimedOut());
    }


    // K2.8.5: query LRCLIB with structured fields, never with a joined
    // "Artist - Title" string. Local files often have no (or partial) ID3 tags,
    // so the metadata comes from the filename parser; the chain degrades
    // gracefully: exact /api/get first, then /api/search by the parsed title,
    // then by the title without feat./guest brackets (LRCLIB indexes e.g.
    // "Не Бруклин" while the file is "Мот - Не Бруклин (feat. Lyriq).mp3").
    const attempts = this.buildLookupAttempts(options);
    for (const url of attempts) {
      if (signal.aborted) {
        return this.abortedOrTimeout(isTimedOut());
      }
      const result = await this.requestWithRetries(
        url,
        options,
        signal,
        isTimedOut,
      );
      if (result.status !== 'not_found') {
        return result;
      }
      // not_found on this strategy: fall through to the next one.
    }

    return { status: 'not_found' };
  }

  /**
   * Ordered LRCLIB request URLs for one lookup.
   *
   * 1. /api/get with the structured artist + track (only when the artist is
   *    known — it is a required parameter there);
   * 2. /api/search with q = the parsed title (never the joined filename);
   * 3. /api/search with q = the simplified title (feat./guest brackets and a
   *    leading track number removed) when it differs from the parsed title.
   */
  private buildLookupAttempts(options: LookupOptions): string[] {
    const title = normalizeTrackName(options.trackName);
    const base = 'https://lrclib.net/api';
    const attempts: string[] = [];
    const add = (path: string) => {
      if (!attempts.includes(path)) attempts.push(path);
    };
    const artist = options.artistName?.trim();
    const simplified = simplifySearchTitle(title);
    const titles = [title];
    if (simplified.toLowerCase() !== title.toLowerCase()) titles.push(simplified);
    // Edition words ("Official Video", "Remastered", ...) are removed from
    // the search query too, not only from the match key: LRCLIB indexes the
    // clean track name, so querying "Wolves (Official Video)" finds nothing.
    const baseTitle = titleVersionInfo(title).base;
    if (
      baseTitle &&
      !titles.some((value) => value.toLowerCase() === baseTitle.toLowerCase())
    ) {
      titles.push(baseTitle);
    }
    let prefixBase = titles[titles.length - 1];
    const prefixes: string[] = [];
    for (let drop = 0; drop < 3; drop += 1) {
      const words = prefixBase.split(/\s+/).filter(Boolean);
      if (words.length <= 2) break;
      prefixBase = words.slice(0, -1).join(' ');
      if (!titles.some((q) => q.toLowerCase() === prefixBase.toLowerCase())) {
        prefixes.push(prefixBase);
      }
    }

    // 1. Structured /api/get (only possible with an artist).
    if (artist) {
      const params = new URLSearchParams();
      params.append('track_name', title);
      params.append('artist_name', artist);
      if (options.albumName) params.append('album_name', options.albumName);
      const durationSeconds = durationMsToSeconds(options.durationMs);
      if (durationSeconds !== null) {
        params.append('duration', String(Math.round(durationSeconds)));
      }
      add(`${base}/get?${params.toString()}`);
    }

    // 2. Structured /api/search WITHOUT q: LRCLIB applies track_name and
    // artist_name filters in this mode. With q= present the API ignores the
    // structured filters and returns unrelated popular matches, which is why
    // "Wolves" / "Kanye West" could not be found before.
    if (artist) {
      for (const q of titles) {
        const params = new URLSearchParams();
        params.append('track_name', q);
        params.append('artist_name', artist);
        add(`${base}/search?${params.toString()}`);
      }
    }

    // 3. Free-text q with title + artist (q=Wolves Kanye West finds the record
    // when the structured index differs, e.g. punctuation/spacing variants).
    if (artist) {
      for (const q of titles) {
        const params = new URLSearchParams();
        params.append('q', `${q} ${artist}`);
        add(`${base}/search?${params.toString()}`);
      }
      for (const q of prefixes) {
        const params = new URLSearchParams();
        params.append('q', `${q} ${artist}`);
        add(`${base}/search?${params.toString()}`);
      }
    } else {
      for (const q of titles) {
        const params = new URLSearchParams();
        params.append('q', q);
        add(`${base}/search?${params.toString()}`);
      }
      for (const q of prefixes) {
        const params = new URLSearchParams();
        params.append('q', q);
        add(`${base}/search?${params.toString()}`);
      }
    }

    // 4. Title-only structured search for artist spelling variants/aliases
    // (e.g. Cyrillic Глюкоза vs indexed Glukoza): recall only, the scorer
    // still enforces artist matching.
    if (artist) {
      for (const q of titles) {
        const params = new URLSearchParams();
        params.append('track_name', q);
        add(`${base}/search?${params.toString()}`);
      }
    }

    return attempts;
  }

  /**
   * One LRCLIB request with the existing 429/5xx/network retry policy.
   * Returns 'not_found' for HTTP 404 and for an empty search result so the
   * caller can try the next strategy; any other failure is final.
   */
  private async requestWithRetries(
    url: string,
    options: LookupOptions,
    signal: AbortSignal,
    isTimedOut: () => boolean,
  ): Promise<LyricsResult> {
    let attempt = 0;
    let lastError: any = null;

    while (attempt < 3) {
      attempt++;
      if (signal.aborted) {
        return this.abortedOrTimeout(isTimedOut());
      }
      try {
        const response = await fetch(url, {
          signal,
          headers: {
            'X-User-Agent': this.clientId,
            'Accept': 'application/json',
          },
        });

        if (signal.aborted) {
          return this.abortedOrTimeout(isTimedOut());
        }

        // Handle HTTP status codes
        if (response.status === 404) {
          return { status: 'not_found' };
        }

        if (response.status === 429) {
          // Honor Retry-After header
          const retryAfter = response.headers.get('Retry-After');
          const waitMs = retryAfter ? parseInt(retryAfter, 10) * 1000 : 1000 * attempt;
          if (signal.aborted) {
            return this.abortedOrTimeout(isTimedOut());
          }
          const completed = await sleepAbortable(waitMs, signal);
          if (!completed) {
            return this.abortedOrTimeout(isTimedOut());
          }
          lastError = { code: LyricsErrorCode.RateLimited, message: 'Rate limited', retryable: true };
          continue;
        }

        if (response.status >= 500) {
          if (signal.aborted) {
            return this.abortedOrTimeout(isTimedOut());
          }
          lastError = { code: LyricsErrorCode.ServerError, message: 'Server error', retryable: true };
          if (attempt < 3) {
            const completed = await sleepAbortable(1000 * attempt, signal);
            if (!completed) {
              return this.abortedOrTimeout(isTimedOut());
            }
            continue;
          }
          return {
            status: 'error',
            code: LyricsErrorCode.ServerError,
            message: 'Server error after 3 attempts',
            retryable: false,
          };
        }

        if (!response.ok) {
          if (signal.aborted) {
            return this.abortedOrTimeout(isTimedOut());
          }
          return {
            status: 'error',
            code: LyricsErrorCode.Unknown,
            message: `HTTP ${response.status}`,
            retryable: false,
          };
        }

        // Parse response body
        let data: any;
        try {
          data = await response.json();
        } catch (e) {
          if (signal.aborted) {
            return this.abortedOrTimeout(isTimedOut());
          }
          return {
            status: 'error',
            code: LyricsErrorCode.InvalidResponse,
            message: 'Invalid JSON response',
            retryable: false,
          };
        }

        // Select the best result from the LRCLIB response.
        // /api/search returns an array; /api/get returns a single object.
        if (Array.isArray(data)) {
          if (data.length === 0) {
            // Empty result: not an error — the next strategy may still match.
            return { status: 'not_found' };
          }
          return selectBestSearchResult(options, data);
        }

        if (!data) {
          return { status: 'not_found' };
        }
        const single = prepareCandidate(options, data);
        if (!single.ok) {
          // Invalid/unmatched /api/get result: let the next strategy run.
          return { status: 'not_found', reason: single.reason };
        }
        return { status: 'found', data: single.data, raw: single.raw };
      } catch (e: any) {
        if (signal.aborted || e?.name === 'AbortError' || e?.name === 'AbortTimeout') {
          if (signal.aborted) {
            return this.abortedOrTimeout(isTimedOut());
          }
        }
        lastError = e;
        if (attempt < 3) {
          const completed = await sleepAbortable(1000 * attempt, signal);
          if (!completed) {
            return this.abortedOrTimeout(isTimedOut());
          }
          continue;
        }
        return {
          status: 'error',
          code: LyricsErrorCode.NetworkError,
          message: e?.message || 'Network error',
          retryable: false,
        };
      }
    }

    // Max retries exceeded
    return {
      status: 'error',
      code: lastError?.code ?? LyricsErrorCode.Unknown,
      message: lastError?.message ?? 'Unknown error after 3 attempts',
      retryable: false,
    };
  }

  private idResultCache: Map<string, { expiresAt: number; result: LyricsResult }> =
    new Map();

  /**
   * Fetch one specific LRCLIB record by id. Used when the user explicitly
   * selects a candidate, including records that failed the automatic match
   * gates (manual selection must not depend on the automatic score).
   */
  async getById(
    id: string,
    params?: { signal?: AbortSignal },
  ): Promise<LyricsResult> {
    const cleanId = String(id ?? "").trim();
    if (!cleanId || !/^[A-Za-z0-9_-]+$/.test(cleanId)) {
      return { status: "not_found", reason: "invalid-id" };
    }
    const cached = this.idResultCache.get(cleanId);
    if (cached && cached.expiresAt > Date.now()) {
      return cached.result;
    }
    const externalSignal = params?.signal;
    if (externalSignal?.aborted) return { status: "aborted" };
    const controller = new AbortController();
    let timedOut = false;
    let timeoutHandle: ReturnType<typeof setTimeout> | null = null;
    const onExternalAbort = () => controller.abort("cancelled");
    externalSignal?.addEventListener("abort", onExternalAbort, { once: true });
    if (this.timeoutMs > 0) {
      timeoutHandle = setTimeout(() => {
        timedOut = true;
        controller.abort("timeout");
      }, this.timeoutMs);
    }
    try {
      const ready = await this.rateLimiter.waitIfNeeded(controller.signal);
      if (!ready) return this.abortedOrTimeout(timedOut);
      const response = await fetch(
        `https://lrclib.net/api/get/${encodeURIComponent(cleanId)}`,
        {
          signal: controller.signal,
          headers: {
            "X-User-Agent": this.clientId,
            Accept: "application/json",
          },
        },
      );
      if (response.status === 404) {
        return { status: "not_found", reason: "id-not-found" };
      }
      if (!response.ok) {
        return {
          status: "error",
          code:
            response.status === 429
              ? LyricsErrorCode.RateLimited
              : LyricsErrorCode.Unknown,
          message: `HTTP ${response.status}`,
          retryable: response.status === 429 || response.status >= 500,
        };
      }
      let raw: any;
      try {
        raw = await response.json();
      } catch {
        return {
          status: "error",
          code: LyricsErrorCode.InvalidResponse,
          message: "Invalid JSON response",
          retryable: false,
        };
      }
      const data = prepareManualLyrics(raw, cleanId);
      if (!data) {
        return { status: "not_found", reason: "no-lyrics" };
      }
      const result: LyricsResult = {
        status: "found",
        data,
        raw: normalizeLrclibResponse(raw),
      };
      if (this.idResultCache.size >= 100) this.idResultCache.clear();
      this.idResultCache.set(cleanId, {
        expiresAt: Date.now() + 5 * 60 * 1000,
        result,
      });
      return result;
    } catch (error: any) {
      if (controller.signal.aborted || error?.name === "AbortError") {
        return this.abortedOrTimeout(timedOut);
      }
      return {
        status: "error",
        code: LyricsErrorCode.NetworkError,
        message: error?.message || "Network error",
        retryable: true,
      };
    } finally {
      if (timeoutHandle !== null) clearTimeout(timeoutHandle);
      externalSignal?.removeEventListener("abort", onExternalAbort);
    }
  }
}

// ========== Exports ==========

/* All types and classes are exported via top-level export statements above. */