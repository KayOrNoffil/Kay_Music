// Fixed-height windowed list math (no React, no DOM) + a small React hook.
// Tracks are rows of a constant height in the KAY library table (density
// tokens control that height), so a spacer-based virtual list keeps the full
// library reachable by scrolling while only mounting the visible rows.

import { useEffect, useMemo, useRef, useState } from "react";
import type { RefObject } from "react";

export interface VirtualWindow {
  /** First rendered index (inclusive). */
  start: number;
  /** Last rendered index (exclusive). */
  end: number;
  /** Spacer height before the first rendered row, in px. */
  topHeight: number;
  /** Spacer height after the last rendered row, in px. */
  bottomHeight: number;
}

export interface VirtualWindowInput {
  scrollTop: number;
  viewportHeight: number;
  itemCount: number;
  rowHeight: number;
  overscan?: number;
}

/**
 * Pure range calculation. Guards every input so a transient 0-height viewport
 * or a shrinking list can never produce NaN/out-of-range slices.
 */
export function computeVirtualWindow(input: VirtualWindowInput): VirtualWindow {
  const itemCount = Math.max(0, Math.floor(input.itemCount));
  const rowHeight =
    Number.isFinite(input.rowHeight) && input.rowHeight > 0
      ? input.rowHeight
      : 1;
  if (itemCount === 0) {
    return { start: 0, end: 0, topHeight: 0, bottomHeight: 0 };
  }
  const overscan = Math.max(
    0,
    Math.floor(
      Number.isFinite(input.overscan) ? (input.overscan as number) : 6,
    ),
  );
  const scrollTop = Math.max(
    0,
    Number.isFinite(input.scrollTop) ? input.scrollTop : 0,
  );
  const viewportHeight = Math.max(
    0,
    Number.isFinite(input.viewportHeight) ? input.viewportHeight : 0,
  );

  const firstVisible = Math.floor(scrollTop / rowHeight);
  const visibleCount = Math.ceil(viewportHeight / rowHeight) + 1;
  const start = Math.max(0, Math.min(itemCount, firstVisible - overscan));
  const end = Math.min(
    itemCount,
    Math.max(start, firstVisible + visibleCount + overscan),
  );
  return {
    start,
    end,
    topHeight: start * rowHeight,
    bottomHeight: (itemCount - end) * rowHeight,
  };
}

export interface UseVirtualRowsOptions {
  count: number;
  rowHeight: number;
  overscan?: number;
  /** Scrollable container element (the list itself). */
  containerRef: RefObject<HTMLElement | null>;
  /** Reset scroll position when this key changes (search/sort changes). */
  resetKey?: string;
}

export function useVirtualRows(options: UseVirtualRowsOptions): VirtualWindow {
  const { count, rowHeight, overscan = 6, containerRef, resetKey } = options;
  const [viewport, setViewport] = useState({ scrollTop: 0, height: 640 });
  const frameRef = useRef<number | null>(null);

  useEffect(() => {
    const element = containerRef.current;
    if (!element) {
      return;
    }
    const measure = (): void => {
      setViewport((previous) => {
        const next = {
          scrollTop: element.scrollTop,
          height: element.clientHeight || previous.height,
        };
        return next.scrollTop === previous.scrollTop &&
          next.height === previous.height
          ? previous
          : next;
      });
    };
    const schedule = (): void => {
      if (frameRef.current !== null) {
        return;
      }
      frameRef.current = requestAnimationFrame(() => {
        frameRef.current = null;
        measure();
      });
    };
    measure();
    element.addEventListener("scroll", schedule, { passive: true });
    let observer: ResizeObserver | null = null;
    if (typeof ResizeObserver !== "undefined") {
      observer = new ResizeObserver(schedule);
      observer.observe(element);
    } else {
      window.addEventListener("resize", schedule);
    }
    return () => {
      element.removeEventListener("scroll", schedule);
      observer?.disconnect();
      if (typeof ResizeObserver === "undefined") {
        window.removeEventListener("resize", schedule);
      }
      if (frameRef.current !== null) {
        cancelAnimationFrame(frameRef.current);
        frameRef.current = null;
      }
    };
  }, [containerRef]);

  useEffect(() => {
    const element = containerRef.current;
    if (element && element.scrollTop !== 0) {
      element.scrollTop = 0;
      setViewport((previous) =>
        previous.scrollTop === 0 ? previous : { ...previous, scrollTop: 0 },
      );
    }
    // Only runs when the derived list identity changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [resetKey, containerRef]);

  const virtualWindow = useMemo(
    () =>
      computeVirtualWindow({
        scrollTop: viewport.scrollTop,
        viewportHeight: viewport.height,
        itemCount: count,
        rowHeight,
        overscan,
      }),
    [viewport.scrollTop, viewport.height, count, rowHeight, overscan],
  );

  return virtualWindow;
}
