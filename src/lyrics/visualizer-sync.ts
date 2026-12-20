// Minimal visualizer lyrics bridge (P0-C).
// Kept as a standalone helper so the payload passed to the canvas can be
// unit-tested without constructing a real canvas/WebGL context.

import type { LyricsDisplayState } from "./lyrics-display.ts";

export interface LyricsVisualizerSink {
  setLyricsData(data: { plain: string; state?: LyricsDisplayState }): void;
}

/** Forward the current lyrics text/state to the visualizer, if it exists. */
export function syncLyricsToVisualizer(
  sink: LyricsVisualizerSink | null | undefined,
  plain: string,
  state: LyricsDisplayState,
): void {
  if (!sink) {
    return;
  }
  sink.setLyricsData({ plain, state });
}
