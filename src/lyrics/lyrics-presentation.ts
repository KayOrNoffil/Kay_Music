import type { LyricsDisplayState } from "./lyrics-display.ts";
import { lyricStartTimeToMs } from "./lyrics-seek.ts";
import {
  lineDensity,
  type LyricLineDensity,
  type LyricTimeline,
  type TimedLyricLine,
} from "./lyrics-timeline.ts";

export interface LyricsStageLine {
  text: string;
  density: LyricLineDensity;
  startTimeMs?: number;
}

export type LyricsLineSource = "LIVE" | "DEMO";

export type LyricsView =
  | {
      kind: "lines";
      source: LyricsLineSource;
      lines: LyricsStageLine[];
      activeIndex: number;
      kicker: string;
      footer: string;
    }
  | {
      kind: "plain";
      source: "LIVE";
      plain: string;
      kicker: string;
      footer: string;
    }
  | {
      kind: "status";
      source: "LIVE";
      state: Exclude<LyricsDisplayState, "FOUND">;
      title: string;
      detail: string;
      kicker: string;
      footer: string;
    };

export interface SelectLyricsViewInput {
  source: LyricsLineSource;
  state: LyricsDisplayState;
  timeline: LyricTimeline;
  activeIndex: number;
  demoLines: readonly string[];
  demoActiveIndex: number;
  trackLabel?: string | null;
}

export type LyricsDistanceClass =
  | "is-context"
  | "is-current"
  | "is-near"
  | "is-far"
  | "is-distant";

const LIVE_KICKER = "LRCLIB LYRICS / LIVE";
const DEMO_KICKER = "DEMO LYRICS / NOT A REAL SONG";
const LIVE_TIMED_FOOTER = "LINE SYNCED · LRCLIB";
const LIVE_PLAIN_FOOTER = "LINE SYNC UNAVAILABLE · TEXT ONLY";
const DEMO_FOOTER = "SYNTHETIC PREVIEW LINES · NO LICENSED LYRICS";

const STATUS_COPY: Record<
  Exclude<LyricsDisplayState, "FOUND">,
  { title: string; detail: string; footer: string }
> = {
  IDLE: {
    title: "Drop a track to load lyrics",
    detail: "Load a local audio file to search LRCLIB.",
    footer: "LRCLIB LYRICS · WAITING FOR A TRACK",
  },
  SEARCHING: {
    title: "Searching for lyrics",
    detail: "Contacting LRCLIB for the current track.",
    footer: "LRCLIB LYRICS · LOOKUP IN PROGRESS",
  },
  NOT_FOUND: {
    title: "No lyrics found on LRCLIB",
    detail: "Try another track or check back later.",
    footer: "LRCLIB LYRICS · NO MATCH",
  },
  INSTRUMENTAL: {
    title: "Instrumental track",
    detail: "No lyric timing is available for this track.",
    footer: "LRCLIB LYRICS · INSTRUMENTAL",
  },
  OFFLINE: {
    title: "Lyrics need a network connection",
    detail: "Connect to the internet and try again.",
    footer: "LRCLIB LYRICS · OFFLINE",
  },
  ERROR: {
    title: "Couldn’t load lyrics",
    detail: "Check your connection and try again.",
    footer: "LRCLIB LYRICS · LOOKUP ERROR",
  },
};

function toDemoStageLines(lines: readonly string[]): LyricsStageLine[] {
  return lines.map((text) => ({
    text,
    density: lineDensity(text),
  }));
}

function toLiveStageLines(lines: readonly TimedLyricLine[]): LyricsStageLine[] {
  return lines.map((line) => {
    const stageLine: LyricsStageLine = {
      text: line.text,
      density: lineDensity(line.text),
    };
    const startTimeMs = lyricStartTimeToMs(line.startTime);
    if (startTimeMs !== null) {
      stageLine.startTimeMs = startTimeMs;
    }
    return stageLine;
  });
}

function normalizeDemoIndex(index: number, length: number): number {
  if (length <= 0) return -1;
  if (!Number.isFinite(index)) return 0;
  return ((Math.trunc(index) % length) + length) % length;
}

function clampLiveIndex(index: number, length: number): number {
  if (length <= 0) return -1;
  if (!Number.isFinite(index)) return -1;
  return Math.min(length - 1, Math.max(-1, Math.trunc(index)));
}

function statusView(
  state: Exclude<LyricsDisplayState, "FOUND">,
  trackLabel?: string | null,
): LyricsView {
  const copy = STATUS_COPY[state];
  const label = trackLabel?.trim();
  return {
    kind: "status",
    source: "LIVE",
    state,
    title: copy.title,
    detail:
      state === "NOT_FOUND" && label
        ? `No LRCLIB match for “${label}”.`
        : copy.detail,
    kicker: LIVE_KICKER,
    footer: copy.footer,
  };
}

export function lineDistance(index: number, activeIndex: number): number {
  if (!Number.isFinite(index) || !Number.isFinite(activeIndex)) return -1;
  if (activeIndex < 0) return -1;
  return Math.abs(Math.trunc(index) - Math.trunc(activeIndex));
}

export function lineDistanceClass(
  index: number,
  activeIndex: number,
): LyricsDistanceClass {
  const distance = lineDistance(index, activeIndex);
  if (distance < 0) return "is-context";
  if (distance === 0) return "is-current";
  if (distance === 1) return "is-near";
  if (distance === 2) return "is-far";
  return "is-distant";
}

export function selectLyricsView(input: SelectLyricsViewInput): LyricsView {
  if (input.source === "DEMO") {
    const lines = toDemoStageLines(input.demoLines);
    return {
      kind: "lines",
      source: "DEMO",
      lines,
      activeIndex: normalizeDemoIndex(input.demoActiveIndex, lines.length),
      kicker: DEMO_KICKER,
      footer: DEMO_FOOTER,
    };
  }

  if (input.state === "FOUND") {
    if (input.timeline.kind === "timed" && input.timeline.lines.length > 0) {
      return {
        kind: "lines",
        source: "LIVE",
        lines: toLiveStageLines(input.timeline.lines),
        activeIndex: clampLiveIndex(input.activeIndex, input.timeline.lines.length),
        kicker: LIVE_KICKER,
        footer: LIVE_TIMED_FOOTER,
      };
    }

    if (input.timeline.kind === "plain" && input.timeline.plain.trim().length > 0) {
      return {
        kind: "plain",
        source: "LIVE",
        plain: input.timeline.plain,
        kicker: LIVE_KICKER,
        footer: LIVE_PLAIN_FOOTER,
      };
    }

    if (input.timeline.kind === "instrumental") {
      return statusView("INSTRUMENTAL", input.trackLabel);
    }

    return statusView("NOT_FOUND", input.trackLabel);
  }

  return statusView(input.state, input.trackLabel);
}
