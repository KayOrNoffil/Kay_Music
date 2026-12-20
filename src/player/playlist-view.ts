// D7 — Playlist presentation helpers (pure, testable, no React/Tauri).

export type PlaylistDetailSortKey = "manual" | "title" | "artist" | "duration";

export interface PlaylistResolvedEntryLike {
  entryId: string;
  trackId: string;
  track: {
    id: string;
    path: string;
    title: string;
    artist: string;
    durationMs: number | null;
  } | null;
}

/** Sum of known durations for playable entries; unknown durations count as 0. */
export function playlistTotalDurationMs(
  entries: readonly PlaylistResolvedEntryLike[],
): number {
  let total = 0;
  for (const entry of entries) {
    const duration = entry.track?.durationMs;
    if (typeof duration === "number" && Number.isFinite(duration) && duration > 0) {
      total += duration;
    }
  }
  return total;
}

/** Human-readable total duration: "42:10", "1:02:03", or "—" when unknown. */
export function formatTotalDuration(totalMs: number): string {
  if (!Number.isFinite(totalMs) || totalMs <= 0) {
    return "—";
  }
  const totalSeconds = Math.floor(totalMs / 1000);
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  if (hours > 0) {
    return `${hours}:${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
  }
  return `${minutes}:${String(seconds).padStart(2, "0")}`;
}

/** Sort playlist entries for display; manual returns the persisted order.
 *  Missing tracks always sort last for data-driven modes. */
export function sortResolvedPlaylistEntries<T extends PlaylistResolvedEntryLike>(
  entries: readonly T[],
  sortKey: PlaylistDetailSortKey,
): T[] {
  if (sortKey === "manual") {
    return [...entries];
  }
  const collator = new Intl.Collator("en", { sensitivity: "base" });
  const sorted = [...entries];
  sorted.sort((a, b) => {
    if (!a.track && !b.track) return 0;
    if (!a.track) return 1;
    if (!b.track) return -1;
    if (sortKey === "title") {
      return (
        collator.compare(a.track.title, b.track.title) ||
        collator.compare(a.track.artist, b.track.artist)
      );
    }
    if (sortKey === "artist") {
      return (
        collator.compare(a.track.artist, b.track.artist) ||
        collator.compare(a.track.title, b.track.title)
      );
    }
    const da =
      typeof a.track.durationMs === "number" && a.track.durationMs > 0
        ? a.track.durationMs
        : null;
    const db =
      typeof b.track.durationMs === "number" && b.track.durationMs > 0
        ? b.track.durationMs
        : null;
    if (da === null && db === null) {
      return collator.compare(a.track.title, b.track.title);
    }
    if (da === null) return 1;
    if (db === null) return -1;
    if (da !== db) return da - db;
    return collator.compare(a.track.title, b.track.title);
  });
  return sorted;
}
