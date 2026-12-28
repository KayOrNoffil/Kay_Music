import { useSyncExternalStore } from "react";

/**
 * KAY KINETIC-06: the DEMO lyric line changes ~every 3 seconds. Keeping that
 * index in root App state re-rendered the whole shell on every line change.
 * This tiny external store lets the KINETIC controller subscribe directly and
 * lets only the lyrics stage render again when it is visible.
 */
let currentIndex = 0;
const listeners = new Set<() => void>();

export function getDemoLyricIndex(): number {
  return currentIndex;
}

export function setDemoLyricIndex(index: number): void {
  if (!Number.isFinite(index)) {
    return;
  }
  const next = Math.trunc(index);
  if (next === currentIndex) {
    return;
  }
  currentIndex = next;
  for (const listener of listeners) {
    listener();
  }
}

export function subscribeDemoLyricIndex(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useDemoLyricIndex(): number {
  return useSyncExternalStore(
    subscribeDemoLyricIndex,
    getDemoLyricIndex,
    getDemoLyricIndex,
  );
}
