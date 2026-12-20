// Provider-independent lyrics data model
// Used across all lyric consumers (PLAYER, LYRICS, KINETIC)

export interface LyricsData {
  plain: string;                    // Plain lyrics text without timestamps
  lines: LineData[];                // Line-synced lyrics with timestamps (Standard LRC)
  lyricsfile?: LyricsFileData;      // Optional: YAML structure with line→word relationships (LRCLIB Lyricsfile)
  source: 'LRCLIB' | 'local' | 'embedded';
  trackId: string;
  retrievedAt: number;              // Unix ms when fetched
  cacheStatus: 'fresh' | 'stale' | 'missed';
  instrumental: boolean;
  hasWordSync: boolean;            // Capability indicator only — does NOT contain word timestamps
}

export interface WordTiming {
  text: string;
  startTime: number;              // seconds, relative to track start
  endTime?: number;               // seconds
}

export interface LineData {
  text: string;
  startTime: number;              // seconds, relative to track start
  endTime?: number;                // seconds (undefined if last line or end unknown)
  // Real per-word timings, only when the source actually provides them
  // (enhanced LRC <mm:ss.xx> tags or Lyricsfile word objects). Absent means
  // word timing must be synthesised downstream and must not be presented as
  // vocal-accurate.
  words?: WordTiming[];
}

export interface WordData {
  text: string;
  startTime: number;              // seconds
  duration: number;               // seconds
}

export interface LyricsFileData {
  lines: LyricsFileLine[];
}

export interface LyricsFileLine {
  text: string;
  startMs: number;    // milliseconds from track start
  endMs?: number;     // milliseconds (unknown)
  words?: LyricsFileWord[];
}

export interface LyricsFileWord {
  text: string;
  startMs: number;    // milliseconds
  durationMs: number; // milliseconds
}
