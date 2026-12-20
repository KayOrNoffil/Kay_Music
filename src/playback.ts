import type { AudioFrameSource } from "./audio-contract";

export const SUPPORTED_AUDIO_EXTENSIONS = [
  "wav",
  "mp3",
  "flac",
  "ogg",
  "oga",
  "m4a",
  "aac",
  "opus",
] as const;

export function audioExtension(path: string): string | null {
  const clean = path.split(/[?#]/, 1)[0]?.trim() ?? "";
  const slash = Math.max(clean.lastIndexOf("/"), clean.lastIndexOf("\\"));
  const dot = clean.lastIndexOf(".");
  if (dot <= slash + 1 || dot === clean.length - 1) {
    return null;
  }
  return clean.slice(dot + 1).toLowerCase();
}

export function isSupportedAudioPath(path: string): boolean {
  const extension = audioExtension(path);
  return (
    extension !== null &&
    (SUPPORTED_AUDIO_EXTENSIONS as readonly string[]).includes(extension)
  );
}

export function fileNameFromPath(path: string): string {
  const clean = path.trim();
  const slash = Math.max(clean.lastIndexOf("/"), clean.lastIndexOf("\\"));
  return clean.slice(slash + 1);
}

export function firstSupportedAudioPath(
  paths: readonly string[],
): string | null {
  return paths.find((path) => isSupportedAudioPath(path)) ?? null;
}

export function formatPlaybackTime(
  milliseconds: number | null | undefined,
): string {
  if (
    typeof milliseconds !== "number" ||
    !Number.isFinite(milliseconds) ||
    milliseconds < 0
  ) {
    return "00:00";
  }

  const totalSeconds = Math.floor(milliseconds / 1000);
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;

  if (hours > 0) {
    return [hours, minutes, seconds]
      .map((value) => String(value).padStart(2, "0"))
      .join(":");
  }
  return [minutes, seconds]
    .map((value) => String(value).padStart(2, "0"))
    .join(":");
}

export function progressPercent(
  positionMs: number | null | undefined,
  durationMs: number | null | undefined,
): number {
  if (
    typeof positionMs !== "number" ||
    typeof durationMs !== "number" ||
    !Number.isFinite(positionMs) ||
    !Number.isFinite(durationMs) ||
    durationMs <= 0
  ) {
    return 0;
  }
  const percent = (positionMs / durationMs) * 100;
  return Math.min(100, Math.max(0, percent));
}

export function clampSeekPosition(
  positionMs: number,
  durationMs: number | null | undefined,
): number {
  if (!Number.isFinite(positionMs) || positionMs <= 0) {
    return 0;
  }
  const position = Math.floor(positionMs);
  if (
    typeof durationMs !== "number" ||
    !Number.isFinite(durationMs) ||
    durationMs <= 0
  ) {
    return position;
  }
  return Math.min(position, Math.floor(durationMs));
}

export function isFrameForSource(
  frameSource: AudioFrameSource,
  activeSource: AudioFrameSource,
): boolean {
  return frameSource === activeSource;
}

export function isStatusForSource(
  statusSource: AudioFrameSource,
  activeSource: AudioFrameSource,
): boolean {
  return statusSource === activeSource;
}

/**
 * Extract track metadata from frontend state for LRCLIB lookup.
 * Returns safe defaults when metadata is unavailable.
 */
export function getTrackMetadata(
  trackName: string,
  artistName?: string,
  albumName?: string,
  durationMs?: number
): { trackName: string; artistName: string; albumName: string; durationSec: number } {
  const sec = durationMs !== undefined ? Number(durationMs / 1000).toFixed(2) : "0";
  return {
    trackName: trackName.toLowerCase().trim(),
    artistName: (artistName || "").toLowerCase().trim(),
    albumName: (albumName || "").toLowerCase().trim(),
    durationSec: Number(sec),
  };
}
