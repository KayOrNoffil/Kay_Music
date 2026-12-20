// Deterministic word layout engine for KINETIC K2.2.
// Same line + same canvas dimensions => same layout.
// Layout math is separated from Canvas drawing.

import type {
  KineticLine,
  KineticLayoutResult,
  KineticViewSize,
  PlacedWord,
  KineticLayoutId,
} from "./kinetic-types.ts";

const FONT_FAMILY = "Inter, Helvetica Neue, sans-serif";
const PADDING_FACTOR = 0.06;
const MIN_FONT_SIZE = 10;
const MAX_FONT_SIZE = 140;
const LINE_HEIGHT_FACTOR = 1.18;

type MeasureText = (
  text: string,
  fontSize: number,
  fontFamily: string,
) => { width: number; height: number };

interface LayoutToken {
  text: string;
  indexInLine: number;
}

type SegmenterConstructor = new (
  locales?: string | string[],
  options?: { granularity: "grapheme" },
) => { segment(input: string): Iterable<{ segment: string }> };

function graphemes(text: string): string[] {
  const holder = Intl as unknown as { Segmenter?: SegmenterConstructor };
  if (holder.Segmenter) {
    try {
      const segmenter = new holder.Segmenter(undefined, { granularity: "grapheme" });
      return [...segmenter.segment(text)].map((entry) => entry.segment);
    } catch {
      // Fall through to code-point splitting below.
    }
  }
  return Array.from(text);
}

// Grapheme-aware wrapping primitive. A token is only split when it cannot fit
// on a whole row; the characters stay in order and punctuation/clusters are
// never separated.
export function splitTextToWidth(
  text: string,
  fontSize: number,
  maxWidth: number,
  measureText: MeasureText,
  fontFamily: string = FONT_FAMILY,
): string[] {
  if (measureText(text, fontSize, fontFamily).width <= maxWidth) {
    return [text];
  }
  const parts = graphemes(text);
  const chunks: string[] = [];
  let current = "";
  for (const part of parts) {
    const candidate = current + part;
    if (
      current.length > 0 &&
      measureText(candidate, fontSize, fontFamily).width > maxWidth
    ) {
      chunks.push(current);
      current = part;
    } else {
      current = candidate;
    }
  }
  if (current.length > 0) {
    chunks.push(current);
  }
  return chunks.length > 0 ? chunks : [text];
}

function expandTokens(
  items: LayoutToken[],
  fontSize: number,
  maxWidth: number,
  measureText: MeasureText,
): LayoutToken[] {
  const expanded: LayoutToken[] = [];
  for (const item of items) {
    const chunks = splitTextToWidth(item.text, fontSize, maxWidth, measureText);
    for (const chunk of chunks) {
      expanded.push({ text: chunk, indexInLine: item.indexInLine });
    }
  }
  return expanded;
}

function buildWrapRows(
  items: LayoutToken[],
  fontSize: number,
  maxWidth: number,
  gap: number,
  measureText: MeasureText,
): LayoutToken[][] {
  const rows: LayoutToken[][] = [];
  let row: LayoutToken[] = [];
  let rowWidth = 0;
  for (const item of items) {
    const chunks = splitTextToWidth(item.text, fontSize, maxWidth, measureText);
    for (const chunk of chunks) {
      const width = measureText(chunk, fontSize, FONT_FAMILY).width;
      const nextWidth = row.length === 0 ? width : rowWidth + gap + width;
      if (row.length > 0 && nextWidth > maxWidth) {
        rows.push(row);
        row = [{ text: chunk, indexInLine: item.indexInLine }];
        rowWidth = width;
      } else {
        row.push({ text: chunk, indexInLine: item.indexInLine });
        rowWidth = nextWidth;
      }
    }
  }
  if (row.length > 0) {
    rows.push(row);
  }
  return rows;
}

function hashString(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i += 1) {
    h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  }
  return h >>> 0;
}

function measureHeight(fontSize: number): number {
  return fontSize * LINE_HEIGHT_FACTOR;
}

function fitFontSize(
  text: string,
  maxWidth: number,
  maxHeight: number,
  measureText: MeasureText,
  minSize: number = MIN_FONT_SIZE,
  maxSize: number = MAX_FONT_SIZE,
): number {
  let size = maxSize;
  for (let k = 0; k < 40; k += 1) {
    const m = measureText(text, size, FONT_FAMILY);
    if (m.width <= maxWidth && measureHeight(size) <= maxHeight) {
      return size;
    }
    size *= 0.92;
    if (size < minSize) break;
  }
  return Math.max(minSize, size);
}

function clamp01(v: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, v));
}

function placeWordsCentered(
  measured: { text: string; width: number }[],
  fontSize: number,
  cx: number,
  cy: number,
): PlacedWord[] {
  const gap = fontSize * 0.18;
  const totalWidth =
    measured.reduce((a, w) => a + w.width, 0) + gap * Math.max(0, measured.length - 1);
  let x = cx - totalWidth / 2;
  return measured.map((w, i) => {
    const px = x + w.width / 2;
    x += w.width + gap;
    return {
      word: { text: w.text, indexInLine: i, source: "synthetic" as const },
      x: px,
      y: cy,
      fontSize,
      rotate: 0,
      scale: 1,
      opacity: 1,
      zIndex: 1,
    };
  });
}

export class WordLayoutEngine {
  private cache = new Map<string, KineticLayoutResult>();

  layout(options: {
    line: KineticLine | null;
    layoutId: KineticLayoutId | null;
    viewSize: KineticViewSize;
    measureText: MeasureText;
    reducedMotion: boolean;
  }): KineticLayoutResult {
    const { line, layoutId, viewSize, measureText } = options;

    if (!line || line.words.length === 0) {
      return { layoutId: "CENTER", words: [] };
    }

    const id = layoutId ?? this.selectLayout(line, viewSize);
    const key = `${id}|${line.index}|${line.text}|${Math.round(viewSize.width)}|${Math.round(viewSize.height)}|${viewSize.dpr}`;
    const cached = this.cache.get(key);
    if (cached) {
      return cached;
    }

    const result = this.buildWords(line, id, viewSize, measureText);
    this.cache.set(key, result);
    if (this.cache.size > 200) {
      this.cache.clear();
    }
    return result;
  }

  private selectLayout(line: KineticLine, viewSize: KineticViewSize): KineticLayoutId {
    const n = line.words.length;
    const seed = line.text + "|" + Math.round(viewSize.width) + "|" + Math.round(viewSize.height);
    const h = hashString(seed);

    let pool: KineticLayoutId[];
    if (n <= 2) {
      pool = ["HERO", "CENTER"];
    } else if (n <= 6) {
      pool = ["CENTER", "STACK", "COLUMN", "DIAGONAL"];
    } else {
      pool = ["CENTER", "STACK", "FLOW", "COLUMN"];
    }
    return pool[h % pool.length];
  }

  private buildWords(
    line: KineticLine,
    layoutId: KineticLayoutId,
    viewSize: KineticViewSize,
    measureText: MeasureText,
  ): KineticLayoutResult {
    const width = viewSize.width;
    const height = viewSize.height;
    const pad = Math.min(width, height) * PADDING_FACTOR;
    const availW = Math.max(1, width - pad * 2);
    const availH = Math.max(1, height - pad * 2);
    const cx = width / 2;
    const cy = height / 2;

    const measured = line.words.map((w) => ({
      text: w.text,
      indexInLine: w.indexInLine,
    }));

    let words: PlacedWord[];
    switch (layoutId) {
      case "STACK":
        words = this.layoutStack(measured, availW, availH, cx, cy, measureText);
        break;
      case "FLOW":
        words = this.layoutFlow(measured, availW, availH, cx, cy, measureText);
        break;
      case "HERO":
        words = this.layoutHero(measured, availW, availH, cx, cy, measureText);
        break;
      case "DIAGONAL":
        words = this.layoutDiagonal(measured, availW, availH, cx, cy, measureText);
        break;
      case "COLUMN":
        words = this.layoutColumn(measured, availW, availH, cx, cy, measureText);
        break;
      case "CENTER":
      default:
        words = this.layoutCenter(measured, availW, availH, cx, cy, measureText);
        break;
    }

    // Keep every placed word inside the visible canvas with a small margin.
    const margin = Math.min(width, height) * 0.02;
    for (const w of words) {
      w.x = clamp01(w.x, margin, width - margin);
      w.y = clamp01(w.y, margin, height - margin);
    }

    return { layoutId, words };
  }

  private layoutCenter(
    items: { text: string; indexInLine: number }[],
    availW: number,
    availH: number,
    cx: number,
    cy: number,
    measureText: MeasureText,
  ): PlacedWord[] {
    const joined = items.map((it) => it.text).join(" ");
    const fontSize = fitFontSize(joined, availW, availH, measureText);
    const single = measureText(joined, fontSize, FONT_FAMILY);
    if (single.width <= availW && measureHeight(fontSize) <= availH) {
      const measured = items.map((it) => ({
        text: it.text,
        width: measureText(it.text, fontSize, FONT_FAMILY).width,
      }));
      return placeWordsCentered(measured, fontSize, cx, cy);
    }

    // Long or unbreakable content: wrap onto centered rows instead of letting
    // the line run outside the canvas.
    let size = Math.max(
      MIN_FONT_SIZE,
      Math.min(MAX_FONT_SIZE, Math.min(availW * 0.18, availH * 0.4)),
    );
    let rows = buildWrapRows(items, size, availW, size * 0.18, measureText);
    for (
      let attempt = 0;
      attempt < 48 && rows.length * measureHeight(size) * 1.06 > availH;
      attempt += 1
    ) {
      size *= 0.9;
      if (size < MIN_FONT_SIZE) {
        break;
      }
      rows = buildWrapRows(items, size, availW, size * 0.18, measureText);
    }
    const gap = size * 0.18;
    const lineHeight = measureHeight(size) * 1.06;
    let y = cy - (rows.length * lineHeight) / 2 + lineHeight / 2;
    const placed: PlacedWord[] = [];
    for (const row of rows) {
      const rowWidth =
        row.reduce(
          (sum, item) => sum + measureText(item.text, size, FONT_FAMILY).width,
          0,
        ) +
        gap * Math.max(0, row.length - 1);
      let x = cx - rowWidth / 2;
      for (const item of row) {
        const width = measureText(item.text, size, FONT_FAMILY).width;
        placed.push({
          word: {
            text: item.text,
            indexInLine: item.indexInLine,
            source: "synthetic" as const,
          },
          x: x + width / 2,
          y,
          fontSize: size,
          rotate: 0,
          scale: 1,
          opacity: 1,
          zIndex: 1,
        });
        x += width + gap;
      }
      y += lineHeight;
    }
    return placed;
  }

  private layoutStack(
    items: { text: string; indexInLine: number }[],
    availW: number,
    availH: number,
    cx: number,
    cy: number,
    measureText: MeasureText,
  ): PlacedWord[] {
    let fontSize = MAX_FONT_SIZE;
    let expanded = items;
    for (let k = 0; k < 40; k += 1) {
      expanded = expandTokens(items, fontSize, availW, measureText);
      const totalH = expanded.length * measureHeight(fontSize) * 1.05;
      if (totalH <= availH && expanded.length > 0) break;
      fontSize *= 0.92;
      if (fontSize < MIN_FONT_SIZE) break;
    }
    const totalH = expanded.length * measureHeight(fontSize) * 1.05;
    let y = cy - totalH / 2 + measureHeight(fontSize) / 2;
    return expanded.map((it) => {
      const word = { text: it.text, indexInLine: it.indexInLine, source: "synthetic" as const };
      const px = cx;
      const py = y;
      y += measureHeight(fontSize) * 1.05;
      return { word, x: px, y: py, fontSize, rotate: 0, scale: 1, opacity: 1, zIndex: 1 };
    });
  }

  private layoutFlow(
    items: { text: string; indexInLine: number }[],
    availW: number,
    availH: number,
    cx: number,
    cy: number,
    measureText: MeasureText,
  ): PlacedWord[] {
    let fontSize = Math.min(availH * 0.22, MAX_FONT_SIZE);
    fontSize = Math.max(MIN_FONT_SIZE, fontSize);
    const gap = fontSize * 0.2;

    let rows = buildWrapRows(items, fontSize, availW, gap, measureText);
    for (let k = 0; k < 40 && rows.length * measureHeight(fontSize) * 1.06 > availH; k += 1) {
      fontSize *= 0.92;
      if (fontSize < MIN_FONT_SIZE) break;
      rows = buildWrapRows(items, fontSize, availW, gap, measureText);
    }

    const totalH = rows.length * measureHeight(fontSize) * 1.06;
    let y = cy - totalH / 2 + measureHeight(fontSize) / 2;
    const placed: PlacedWord[] = [];
    for (const row of rows) {
      const rowW =
        row.reduce((a, it) => a + measureText(it.text, fontSize, FONT_FAMILY).width, 0) +
        gap * Math.max(0, row.length - 1);
      let x = cx - rowW / 2;
      for (const it of row) {
        const m = measureText(it.text, fontSize, FONT_FAMILY);
        const word = { text: it.text, indexInLine: it.indexInLine, source: "synthetic" as const };
        placed.push({
          word,
          x: x + m.width / 2,
          y,
          fontSize,
          rotate: 0,
          scale: 1,
          opacity: 1,
          zIndex: 1,
        });
        x += m.width + gap;
      }
      y += measureHeight(fontSize) * 1.06;
    }
    return placed;
  }

  private layoutHero(
    items: { text: string; indexInLine: number }[],
    availW: number,
    availH: number,
    cx: number,
    cy: number,
    measureText: MeasureText,
  ): PlacedWord[] {
    let longestIdx = 0;
    let longestLen = 0;
    for (let i = 0; i < items.length; i += 1) {
      if (items[i].text.length > longestLen) {
        longestLen = items[i].text.length;
        longestIdx = i;
      }
    }

    const key = items[longestIdx];
    let keyFontSize = Math.max(
      MIN_FONT_SIZE,
      Math.min(MAX_FONT_SIZE * 0.6, availH * 0.5),
    );
    let keyChunks = splitTextToWidth(
      key.text,
      keyFontSize,
      availW * 0.82,
      measureText,
    );
    for (
      let attempt = 0;
      attempt < 40 &&
      keyChunks.length * measureHeight(keyFontSize) * 1.05 > availH * 0.55;
      attempt += 1
    ) {
      keyFontSize *= 0.9;
      if (keyFontSize < MIN_FONT_SIZE) {
        break;
      }
      keyChunks = splitTextToWidth(
        key.text,
        keyFontSize,
        availW * 0.82,
        measureText,
      );
    }

    const keyLineHeight = measureHeight(keyFontSize) * 1.05;
    const keyHeight = keyChunks.length * keyLineHeight;
    let keyY = cy - keyHeight / 2 + keyLineHeight / 2;
    const placed: PlacedWord[] = [];
    for (const chunk of keyChunks) {
      placed.push({
        word: { text: chunk, indexInLine: key.indexInLine, source: "synthetic" as const },
        x: cx,
        y: keyY,
        fontSize: keyFontSize,
        rotate: 0,
        scale: 1,
        opacity: 1,
        zIndex: 2,
      });
      keyY += keyLineHeight;
    }

    const others = items.filter((_, i) => i !== longestIdx);
    if (others.length > 0) {
      const sub = fitFontSize(
        others.map((it) => it.text).join(" "),
        availW * 0.7,
        availH * 0.3,
        measureText,
        MIN_FONT_SIZE,
        Math.floor(MAX_FONT_SIZE * 0.35),
      );
      const subItems = expandTokens(others, sub, availW * 0.7, measureText);
      let y = cy + keyHeight / 2 + sub * 0.8;
      y = clamp01(y, measureHeight(sub) / 2, availH - measureHeight(sub) / 2);
      for (const it of subItems) {
        const word = { text: it.text, indexInLine: it.indexInLine, source: "synthetic" as const };
        placed.push({
          word,
          x: cx,
          y,
          fontSize: sub,
          rotate: 0,
          scale: 0.85,
          opacity: 0.6,
          zIndex: 1,
        });
        y += measureHeight(sub) * 1.05;
      }
    }
    return placed;
  }

  private layoutDiagonal(
    items: { text: string; indexInLine: number }[],
    availW: number,
    availH: number,
    cx: number,
    cy: number,
    measureText: MeasureText,
  ): PlacedWord[] {
    const angleDeg = 18;
    const angle = (angleDeg * Math.PI) / 180;
    const horizontalBudget = availW / Math.max(0.2, Math.abs(Math.cos(angle)));

    let fontSize = Math.min(availH * 0.2, MAX_FONT_SIZE);
    fontSize = Math.max(MIN_FONT_SIZE, fontSize);
    let gap = fontSize * 0.25;

    let expanded = expandTokens(items, fontSize, horizontalBudget, measureText);
    let totalW =
      expanded.reduce(
        (sum, item) => sum + measureText(item.text, fontSize, FONT_FAMILY).width,
        0,
      ) +
      gap * Math.max(0, expanded.length - 1);

    while (totalW > horizontalBudget && fontSize > MIN_FONT_SIZE) {
      fontSize *= 0.92;
      gap = fontSize * 0.25;
      expanded = expandTokens(items, fontSize, horizontalBudget, measureText);
      totalW =
        expanded.reduce(
          (sum, item) => sum + measureText(item.text, fontSize, FONT_FAMILY).width,
          0,
        ) +
        gap * Math.max(0, expanded.length - 1);
    }

    let x = cx - totalW / 2;
    const placed: PlacedWord[] = [];
    for (const it of expanded) {
      const m = measureText(it.text, fontSize, FONT_FAMILY);
      const px = x + m.width / 2;
      x += m.width + gap;
      const word = { text: it.text, indexInLine: it.indexInLine, source: "synthetic" as const };
      placed.push({
        word,
        x: px,
        y: cy,
        fontSize,
        rotate: angleDeg,
        scale: 1,
        opacity: 1,
        zIndex: 1,
      });
    }
    return placed;
  }

  private layoutColumn(
    items: { text: string; indexInLine: number }[],
    availW: number,
    availH: number,
    cx: number,
    cy: number,
    measureText: MeasureText,
  ): PlacedWord[] {
    const colW = Math.min(availW * 0.5, Math.max(availW * 0.25, 160));
    let fontSize = Math.max(
      MIN_FONT_SIZE,
      Math.min(
        Math.floor(MAX_FONT_SIZE * 0.6),
        Math.floor(availH / Math.max(1, items.length) / 1.18),
      ),
    );
    let expanded = expandTokens(items, fontSize, colW, measureText);
    for (
      let attempt = 0;
      attempt < 40 && expanded.length * measureHeight(fontSize) * 1.06 > availH;
      attempt += 1
    ) {
      fontSize *= 0.92;
      if (fontSize < MIN_FONT_SIZE) {
        break;
      }
      expanded = expandTokens(items, fontSize, colW, measureText);
    }

    const totalH = expanded.length * measureHeight(fontSize) * 1.06;
    let y = cy - totalH / 2 + measureHeight(fontSize) / 2;
    y = clamp01(y, measureHeight(fontSize) / 2, availH - measureHeight(fontSize) / 2);
    const placed: PlacedWord[] = [];
    for (const it of expanded) {
      const word = { text: it.text, indexInLine: it.indexInLine, source: "synthetic" as const };
      placed.push({
        word,
        x: cx,
        y,
        fontSize,
        rotate: 0,
        scale: 1,
        opacity: 1,
        zIndex: 1,
      });
      y += measureHeight(fontSize) * 1.06;
    }
    return placed;
  }
}
