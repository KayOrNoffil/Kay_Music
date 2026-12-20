// LRC lyrics parser for KAY Music
// Handles standard [mm:ss.xx] timestamps and .x/.xxx/seconds-only variants,
// multiple timestamps per line, metadata tags, offset, enhanced word tags,
// plain text without timestamps, CRLF/LF line endings, and malformed input.

const LRC_TIMESTAMP_REGEX = /\[(\d{1,3}):(\d{1,2})(?:\.(\d{1,3}))?\]/g;
const LRC_METADATA_TAG_REGEX = /\[(?:ti|ar|al|by|re|ve|length|offset):[^\]]*\]/gi;
const LRC_OFFSET_TAG_REGEX = /\[offset:\s*([+-]?\d+)\s*\]/gi;
const LRC_ENHANCED_TIMESTAMP_REGEX = /<\d{1,3}:\d{1,2}(?:\.\d{1,3})?>/g;
const LRC_ENHANCED_TIMESTAMP_CAPTURE_REGEX = /<(\d{1,3}):(\d{1,2})(?:\.(\d{1,3}))?>/g;

/** Parse result from the LRC parser. */
export interface LrcParseResult {
  /** Plain lyrics text (no timestamps) */
  plain: string;
  /** Line-synced lyrics with timestamps */
  lines: LrcLine[];
  /** Whether the parser found any usable timestamps */
  hasTimestamps: boolean;
  /** Whether at least one line carried real enhanced-LRC word timings */
  hasWordTimestamps: boolean;
}

/** Individual word of an enhanced LRC line. */
export interface LrcWord {
  text: string;
  /** Start time in seconds relative to track start */
  startTime: number;
  /** End time in seconds (next word, or the line end) */
  endTime?: number;
}

/** Individual line of LRC lyrics. */
export interface LrcLine {
  /** The line text (timestamps removed) */
  text: string;
  /** Start time in seconds relative to track start */
  startTime: number;
  /** End time in seconds (undefined if this is the last line or end unknown) */
  endTime?: number;
  /** Real per-word timings, only present for enhanced LRC input */
  words?: LrcWord[];
}

interface ParsedTimestamp {
  startTime: number;
  index: number;
  end: number;
}

/** Parse LRC-formatted lyrics string. */
export function parseLrc(lrc: string): LrcParseResult {
  const normalized = lrc.replace(/^\uFEFF/u, "").replace(/\r\n?/g, "\n");
  const rawLines = normalized.split("\n");
  const offsetMs = extractOffsetMs(rawLines);

  const lines: LrcLine[] = [];
  const plainLines: string[] = [];

  for (const rawLine of rawLines) {
    const line = rawLine.trim();
    if (line === "") continue;

    const withoutMetadata = line.replace(LRC_METADATA_TAG_REGEX, "").trim();
    if (withoutMetadata === "") continue;

    const timestamps = parseTimestamps(withoutMetadata, offsetMs);
    if (timestamps.length === 0) {
      const text = cleanText(withoutMetadata);
      if (text !== "") plainLines.push(text);
      continue;
    }

    let group: ParsedTimestamp[] = [];

    for (let index = 0; index < timestamps.length; index++) {
      const current = timestamps[index]!;
      group.push(current);

      const next = timestamps[index + 1];
      const between = withoutMetadata.slice(
        current.end,
        next === undefined ? withoutMetadata.length : next.index,
      );

      if (next !== undefined && between.trim() === "") continue;

      const text = cleanText(between);
      if (text !== "") {
        // Enhanced LRC carries real per-word timings inside the line body.
        // They are parsed here and kept only when they describe this line's
        // own words; otherwise the word list is omitted (never fabricated).
        const words = parseEnhancedWords(between, offsetMs);
        for (const timestamp of group) {
          const line: LrcLine = {
            text,
            startTime: timestamp.startTime,
            endTime: undefined,
          };
          if (words !== null) {
            line.words = rebaseWords(words, timestamp.startTime);
          }
          lines.push(line);
        }
      }

      group = [];
    }
  }

  if (lines.length === 0) {
    return {
      plain: plainLines.join("\n"),
      lines: [],
      hasTimestamps: false,
      hasWordTimestamps: false,
    };
  }

  lines.sort((a, b) => a.startTime - b.startTime);

  const uniqueLines: LrcLine[] = [];
  const seen = new Set<string>();

  for (const line of lines) {
    const key = `${line.startTime}\u0000${line.text}`;
    if (seen.has(key)) continue;
    seen.add(key);
    uniqueLines.push(line);
  }

  for (let index = 0; index < uniqueLines.length; index++) {
    const current = uniqueLines[index]!;
    const next = uniqueLines[index + 1];
    if (next !== undefined) {
      current.endTime = Math.max(current.startTime, next.startTime);
    }
  }

  // Resolve word end times: next word start inside the line, else the line end.
  let hasWordTimestamps = false;
  for (const line of uniqueLines) {
    const words = line.words;
    if (words === undefined || words.length === 0) continue;
    const lineEnd =
      typeof line.endTime === "number" ? line.endTime : undefined;
    for (let index = 0; index < words.length; index += 1) {
      const word = words[index]!;
      const nextWord = words[index + 1];
      const end = nextWord !== undefined ? nextWord.startTime : lineEnd;
      if (end !== undefined && end > word.startTime) {
        word.endTime = end;
      } else {
        delete word.endTime;
      }
    }
    hasWordTimestamps = true;
  }

  const plainParts: string[] = [];
  for (const line of uniqueLines) {
    if (plainParts[plainParts.length - 1] === line.text) continue;
    plainParts.push(line.text);
  }

  return {
    plain: plainParts.join("\n"),
    lines: uniqueLines,
    hasTimestamps: true,
    hasWordTimestamps,
  };
}

// Parse `<mm:ss.xx>word` groups from one line body. Returns null when the body
// has no enhanced tags or the parsed words do not reconstruct the line text, so
// partially tagged lines never desynchronise the words from the sentence.
function parseEnhancedWords(
  body: string,
  offsetMs: number,
): { text: string; startTime: number }[] | null {
  LRC_ENHANCED_TIMESTAMP_CAPTURE_REGEX.lastIndex = 0;
  const tags: { index: number; end: number; startTime: number }[] = [];
  let match: RegExpExecArray | null;
  while ((match = LRC_ENHANCED_TIMESTAMP_CAPTURE_REGEX.exec(body)) !== null) {
    const minutes = Number(match[1]);
    const seconds = Number(match[2]);
    const fraction = match[3] === undefined ? 0 : Number(`0.${match[3]}`);
    const rawStart = minutes * 60 + seconds + fraction;
    const startTime = Math.max(0, rawStart - offsetMs / 1000);
    if (!Number.isFinite(startTime)) continue;
    tags.push({ index: match.index, end: match.index + match[0].length, startTime });
  }
  if (tags.length === 0) return null;

  const words: { text: string; startTime: number }[] = [];
  for (let index = 0; index < tags.length; index += 1) {
    const tag = tags[index]!;
    const nextTag = tags[index + 1];
    const sliceEnd = nextTag !== undefined ? nextTag.index : body.length;
    const text = body.slice(tag.end, sliceEnd).replace(/\s+/g, " ").trim();
    if (text === "") continue;
    words.push({ text, startTime: tag.startTime });
  }
  if (words.length === 0) return null;

  // Guard: the enhanced words must reproduce the cleaned line text. Enhanced
  // LRC sometimes tags only part of a line; in that case we refuse the partial
  // data instead of presenting a wrong per-word timeline.
  const joined = words
    .map((word) => word.text)
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();
  const plain = body.replace(LRC_ENHANCED_TIMESTAMP_REGEX, "").replace(/\s+/g, " ").trim();
  if (joined !== plain) return null;
  return words;
}

// A line may carry several timestamps (repeated chorus line). Each copy keeps
// the same internal word spacing, shifted to that copy's own start time.
function rebaseWords(
  words: { text: string; startTime: number }[],
  lineStartTime: number,
): LrcWord[] {
  const first = words[0]!.startTime;
  const shift = lineStartTime - first;
  return words.map((word) => ({
    text: word.text,
    startTime: Math.max(0, word.startTime + shift),
  }));
}

/** Parse the global LRC offset tag. Convention: effective = timestamp - offset. */
function extractOffsetMs(rawLines: readonly string[]): number {
  let offsetMs = 0;

  for (const rawLine of rawLines) {
    LRC_OFFSET_TAG_REGEX.lastIndex = 0;
    let match: RegExpExecArray | null;

    while ((match = LRC_OFFSET_TAG_REGEX.exec(rawLine)) !== null) {
      const parsed = Number(match[1]);
      if (Number.isFinite(parsed)) {
        offsetMs = parsed;
      }
    }
  }

  return offsetMs;
}

function parseTimestamps(line: string, offsetMs: number): ParsedTimestamp[] {
  const timestamps: ParsedTimestamp[] = [];

  LRC_TIMESTAMP_REGEX.lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = LRC_TIMESTAMP_REGEX.exec(line)) !== null) {
    const minutes = Number(match[1]);
    const seconds = Number(match[2]);
    const fraction = match[3] === undefined ? 0 : Number(`0.${match[3]}`);
    const rawStart = minutes * 60 + seconds + fraction;
    const startTime = Math.max(0, rawStart - offsetMs / 1000);

    if (!Number.isFinite(startTime)) continue;

    timestamps.push({
      startTime,
      index: match.index,
      end: match.index + match[0].length,
    });
  }

  return timestamps;
}

function cleanText(text: string): string {
  return text
    .replace(LRC_ENHANCED_TIMESTAMP_REGEX, "")
    .replace(/\s+/g, " ")
    .trim();
}
