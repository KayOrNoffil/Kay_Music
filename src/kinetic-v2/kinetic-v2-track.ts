// KINETIC V2.0 — data adaptation for the vendored reference engine.
//
// This module is deliberately independent from the V1 KineticController. It
// only consumes the provider-independent KineticTrack contract (which is built
// by the existing lyrics adapter) and produces the line/word-timing shape used
// by the reference engine. It does not fetch lyrics, read audio or start loops.

import type { KineticTrack } from "../kinetic/kinetic-types.ts";

export interface ReferenceLyricLine {
  /** Seconds from track start. */
  t: number;
  text: string;
  /** Real per-word start times in seconds, when the lyrics source provided them. */
  wt?: number[];
}

export interface ReferenceTrackPayload {
  title: string;
  artist: string;
  album: string;
  durationSec: number;
  source: string;
  playing: boolean;
  positionSec: number;
  lines: ReferenceLyricLine[];
}

export const REFERENCE_PLAIN_LINE_SECONDS = 4;

function finite(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function wordTokens(text: string): string[] {
  return text.split(/\s+/).filter(Boolean);
}

function lineWordTimes(line: KineticTrack["lines"][number]): number[] | undefined {
  const tokens = wordTokens(line.text);
  if (tokens.length === 0 || line.words.length !== tokens.length) {
    return undefined;
  }
  const starts: number[] = [];
  for (const word of line.words) {
    const start = finite(word.startMs);
    if (start === null || word.source !== "real") {
      return undefined;
    }
    starts.push(start / 1000);
  }
  return starts;
}

/**
 * Map the existing KAY lyric contract onto the reference engine's line shape.
 *
 * LINE_SYNC lines keep their authoritative timestamps. Plain lyrics have no
 * timing in KAY, so they are spread for display only (never presented as
 * vocal-accurate). The same fallback fills a missing line time inside a synced
 * document without ever moving an authoritative line backwards.
 */
export function buildReferenceTrackPayload(
  track: KineticTrack,
  playing: boolean,
  positionMs: number,
  durationMs?: number | null,
): ReferenceTrackPayload {
  const totalMs =
    finite(durationMs) ?? finite(track.durationMs) ?? null;
  const totalSec = totalMs !== null && totalMs > 0 ? totalMs / 1000 : 0;

  type SourceLine = {
    text: string;
    startMs: number | null;
    words: number[] | undefined;
  };

  let source: SourceLine[] = [];

  if (track.syncMode === "LINE_SYNC") {
    source = track.lines
      .filter((line) => line.text.trim().length > 0)
      .map((line) => ({
        text: line.text.trim(),
        startMs: finite(line.startMs),
        words: lineWordTimes(line),
      }));
  } else if (track.syncMode === "PLAIN") {
    source = track.plain
      .split(/\r?\n/)
      .map((text) => text.trim())
      .filter(Boolean)
      .map((text) => ({ text, startMs: null, words: undefined }));
  }

  const count = source.length;
  const fallbackStep =
    count > 0
      ? totalSec > 0
        ? Math.min(8, Math.max(1, totalSec / count))
        : REFERENCE_PLAIN_LINE_SECONDS
      : REFERENCE_PLAIN_LINE_SECONDS;

  const lines: ReferenceLyricLine[] = [];
  let previous = -fallbackStep;

  for (const line of source) {
    const authoritative = line.startMs !== null ? line.startMs / 1000 : null;
    const t = authoritative !== null ? authoritative : Math.max(0, previous + fallbackStep);
    // The reference engine sorts its input. Keep a strictly increasing order
    // so duplicate timestamps cannot cause the index to oscillate.
    const safeT = Number.isFinite(t) ? Math.max(t, previous + 0.05) : Math.max(0, previous + 0.05);
    previous = safeT;
    const out: ReferenceLyricLine = {
      t: Math.round(safeT * 1000) / 1000,
      text: line.text,
    };
    if (line.words && line.words.length > 0) {
      out.wt = line.words.map((value) => Math.round(value * 1000) / 1000);
    }
    lines.push(out);
  }

  return {
    title: track.trackName || "",
    artist: track.artistName || "",
    album: track.albumName || "",
    durationSec: totalSec,
    source: track.source,
    playing,
    positionSec: Math.max(0, Number.isFinite(positionMs) ? positionMs / 1000 : 0),
    lines,
  };
}

/** Stable identity for avoiding rebuilding the whole visual track every frame. */
export function referenceTrackSignature(payload: ReferenceTrackPayload): string {
  const lineKey = payload.lines
    .map((line) => `${line.t}:${line.wt ? line.wt.join(",") : "-"}:${line.text}`)
    .join("\u001f");
  return [
    payload.title,
    payload.artist,
    payload.album,
    payload.durationSec,
    payload.source,
    payload.lines.length,
    lineKey,
  ].join("\u001e");
}
