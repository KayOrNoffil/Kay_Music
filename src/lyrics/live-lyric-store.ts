import { useSyncExternalStore } from "react";

/**
 * KAY KINETIC-10: the LIVE active line changes during playback. Keeping that
 * index in root App state re-rendered the whole shell on every line. This
 * store lets the KINETIC controller and the visible lyrics stage subscribe
 * without making the root a subscriber.
 */
let currentIndex = -1;
const listeners = new Set<() => void>();

export function getLiveLyricIndex(): number {
  return currentIndex;
}

export function setLiveLyricIndex(index: number): void {
  if (!Number.isFinite(index)) {
    return;
  }
  const next = Math.max(-1, Math.trunc(index));
  if (next === currentIndex) {
    return;
  }
  currentIndex = next;
  for (const listener of listeners) {
    listener();
  }
}

export function subscribeLiveLyricIndex(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useLiveLyricIndex(): number {
  return useSyncExternalStore(
    subscribeLiveLyricIndex,
    getLiveLyricIndex,
    getLiveLyricIndex,
  );
}
