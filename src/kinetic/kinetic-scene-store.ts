import { useSyncExternalStore } from "react";
import type { ShotId } from "./shot-types";

/**
 * KAY KINETIC-10: the controller can advance the scene when a lyric line
 * changes. Keeping that scene in root App state re-rendered the whole shell
 * (including queue and playlist dates) on every transition. This tiny external
 * store lets only the workspace that shows the active scene subscribe.
 */
let currentScene: ShotId | null = null;
const listeners = new Set<() => void>();

export function getKineticScene(): ShotId | null {
  return currentScene;
}

export function setKineticScene(scene: ShotId | null): void {
  if (scene === currentScene) {
    return;
  }
  currentScene = scene;
  for (const listener of listeners) {
    listener();
  }
}

export function subscribeKineticScene(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useKineticScene(): ShotId | null {
  return useSyncExternalStore(
    subscribeKineticScene,
    getKineticScene,
    getKineticScene,
  );
}
