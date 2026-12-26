// Dev-only performance HUD.
//
// Loaded exclusively via a dynamic import guarded by `import.meta.env.DEV`
// (see main.tsx), so the production bundle never contains this module.
// It is plain DOM (no React), updates text at 4 Hz and only measures with a
// single requestAnimationFrame callback, keeping its own overhead minimal.
//
// Long Tasks are reported only when the browser actually supports the
// `longtask` PerformanceObserver entry type; otherwise the HUD honestly shows
// "N/A" instead of inventing a metric.

export interface PerfHudSnapshot {
  fpsCurrent: number | null;
  fpsAverage: number | null;
  frameMsAvg: number | null;
  frameMsP95: number | null;
  frameMsMax: number | null;
  droppedFrames: number;
  totalFrames: number;
  hidden: boolean;
  longTasksSupported: boolean;
  longTaskCount: number;
  longTaskTotalMs: number;
  longTaskMaxMs: number;
  heapMb: number | null;
  uptimeSec: number;
}

const WINDOW_FRAMES = 120; // ~2 s at 60 fps
const UI_INTERVAL_MS = 250;
const DROPPED_THRESHOLD_MS = 25;

export function installPerfHud(): void {
  if (document.getElementById("kay-perf-hud")) {
    return;
  }

  const intervals = new Float64Array(WINDOW_FRAMES);
  let intervalCount = 0;
  let intervalCursor = 0;
  let lastFrameAt = 0;
  let startedAt = performance.now();
  let totalFrames = 0;
  let droppedFrames = 0;
  let lastUiAt = 0;
  let lastFpsCurrent: number | null = null;
  let lastAvgFps: number | null = null;

  let longTasksSupported = false;
  let longTaskCount = 0;
  let longTaskTotalMs = 0;
  let longTaskMaxMs = 0;
  if (typeof PerformanceObserver !== "undefined") {
    const types = (PerformanceObserver as unknown as { supportedEntryTypes?: string[] })
      .supportedEntryTypes;
    longTasksSupported = Array.isArray(types) && types.includes("longtask");
    if (longTasksSupported) {
      try {
        const observer = new PerformanceObserver((list) => {
          for (const entry of list.getEntries()) {
            longTaskCount += 1;
            longTaskTotalMs += entry.duration;
            if (entry.duration > longTaskMaxMs) {
              longTaskMaxMs = entry.duration;
            }
          }
        });
        observer.observe({ entryTypes: ["longtask"] });
      } catch {
        longTasksSupported = false;
      }
    }
  }

  const root = document.createElement("aside");
  root.id = "kay-perf-hud";
  root.setAttribute("aria-label", "Performance HUD (dev only)");
  Object.assign(root.style, {
    position: "fixed",
    right: "12px",
    bottom: "12px",
    zIndex: "99999",
    fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace",
    fontSize: "10px",
    lineHeight: "1.45",
    color: "#d8e8ff",
    background: "rgba(8, 10, 18, 0.82)",
    border: "1px solid rgba(140, 190, 255, 0.28)",
    borderRadius: "8px",
    padding: "6px 8px",
    boxShadow: "0 4px 18px rgba(0,0,0,0.4)",
    pointerEvents: "none",
    userSelect: "none",
    maxWidth: "230px",
    whiteSpace: "pre",
  } satisfies Partial<CSSStyleDeclaration>);

  const title = document.createElement("div");
  Object.assign(title.style, {
    fontWeight: "700",
    letterSpacing: "0.08em",
    color: "#8fd0ff",
    marginBottom: "3px",
    display: "flex",
    justifyContent: "space-between",
    alignItems: "center",
    gap: "10px",
  });
  const hideButton = document.createElement("button");
  hideButton.type = "button";
  hideButton.textContent = "СКРЫТЬ";
  hideButton.setAttribute("aria-label", "Скрыть Performance HUD");
  Object.assign(hideButton.style, {
    pointerEvents: "auto",
    cursor: "pointer",
    font: "inherit",
    fontSize: "8px",
    letterSpacing: "0.06em",
    color: "#cfe6ff",
    background: "rgba(40, 60, 90, 0.6)",
    border: "1px solid rgba(140, 190, 255, 0.3)",
    borderRadius: "4px",
    padding: "1px 4px",
  });
  title.appendChild(document.createTextNode("PERF HUD (dev)"));
  title.appendChild(hideButton);
  root.appendChild(title);

  const body = document.createElement("pre");
  body.style.margin = "0";
  body.style.font = "inherit";
  body.textContent = "measuring…";
  root.appendChild(body);

  const showChip = document.createElement("button");
  showChip.type = "button";
  showChip.textContent = "PERF";
  showChip.setAttribute("aria-label", "Показать Performance HUD");
  Object.assign(showChip.style, {
    position: "fixed",
    right: "12px",
    bottom: "12px",
    zIndex: "99999",
    display: "none",
    pointerEvents: "auto",
    cursor: "pointer",
    font: "10px ui-monospace, monospace",
    color: "#8fd0ff",
    background: "rgba(8, 10, 18, 0.82)",
    border: "1px solid rgba(140, 190, 255, 0.28)",
    borderRadius: "6px",
    padding: "2px 6px",
  });
  document.body.appendChild(root);
  document.body.appendChild(showChip);

  const setVisible = (visible: boolean): void => {
    root.style.display = visible ? "block" : "none";
    showChip.style.display = visible ? "none" : "block";
  };
  hideButton.addEventListener("click", () => setVisible(false));
  showChip.addEventListener("click", () => setVisible(true));

  const resetMeasurements = (): void => {
    intervalCount = 0;
    intervalCursor = 0;
    lastFrameAt = 0;
    totalFrames = 0;
    droppedFrames = 0;
    longTaskCount = 0;
    longTaskTotalMs = 0;
    longTaskMaxMs = 0;
    lastFpsCurrent = null;
    lastAvgFps = null;
    startedAt = performance.now();
    lastUiAt = 0;
    body.textContent = "measuring…";
  };

  const heapMb = (): number | null => {
    const perf = performance as Performance & {
      memory?: { usedJSHeapSize: number };
    };
    return perf.memory
      ? Number((perf.memory.usedJSHeapSize / 1048576).toFixed(1))
      : null;
  };

  const snapshot = (): PerfHudSnapshot => {
    let sum = 0;
    let max = 0;
    for (let i = 0; i < intervalCount; i += 1) {
      const value = intervals[i];
      sum += value;
      if (value > max) max = value;
    }
    const avg = intervalCount > 0 ? sum / intervalCount : null;
    let p95: number | null = null;
    if (intervalCount > 0) {
      const sorted = Array.from(intervals.slice(0, intervalCount)).sort(
        (a, b) => a - b,
      );
      p95 = sorted[Math.min(intervalCount - 1, Math.floor(intervalCount * 0.95))];
    }
    return {
      fpsCurrent: lastFpsCurrent,
      fpsAverage: lastAvgFps,
      frameMsAvg: avg === null ? null : Number(avg.toFixed(2)),
      frameMsP95: p95 === null ? null : Number(p95.toFixed(2)),
      frameMsMax: intervalCount > 0 ? Number(max.toFixed(2)) : null,
      droppedFrames,
      totalFrames,
      hidden: document.hidden,
      longTasksSupported,
      longTaskCount,
      longTaskTotalMs: Number(longTaskTotalMs.toFixed(1)),
      longTaskMaxMs: Number(longTaskMaxMs.toFixed(1)),
      heapMb: heapMb(),
      uptimeSec: Number(((performance.now() - startedAt) / 1000).toFixed(1)),
    };
  };

  const render = (): void => {
    const snap = snapshot();
    const fps = snap.fpsCurrent === null ? "—" : snap.fpsCurrent.toFixed(0);
    const avgFps =
      snap.fpsAverage === null ? "—" : snap.fpsAverage.toFixed(1);
    const frameAvg =
      snap.frameMsAvg === null ? "—" : snap.frameMsAvg.toFixed(2);
    const frameP95 =
      snap.frameMsP95 === null ? "—" : snap.frameMsP95.toFixed(1);
    const frameMax =
      snap.frameMsMax === null ? "—" : snap.frameMsMax.toFixed(1);
    const longTaskLine = snap.longTasksSupported
      ? `LongTasks: ${snap.longTaskCount} / ${snap.longTaskTotalMs.toFixed(0)} ms (max ${snap.longTaskMaxMs.toFixed(0)})`
      : "LongTasks: N/A (unsupported)";
    const lines = [
      `FPS now ${fps}  avg ${avgFps}`,
      `Frame ${frameAvg} ms  p95 ${frameP95}  max ${frameMax}`,
      `Frames ${snap.totalFrames}  dropped>25ms ${snap.droppedFrames}`,
      longTaskLine,
      `Heap ${snap.heapMb === null ? "N/A" : `${snap.heapMb.toFixed(1)} MB`}  up ${snap.uptimeSec.toFixed(0)}s${snap.hidden ? "  hidden" : ""}`,
    ];
    const text = lines.join("\n");
    if (body.textContent !== text) {
      body.textContent = text;
    }
  };

  const onFrame = (now: number): void => {
    if (lastFrameAt !== 0) {
      const delta = now - lastFrameAt;
      if (delta > 0 && delta < 1000) {
        intervals[intervalCursor] = delta;
        intervalCursor = (intervalCursor + 1) % WINDOW_FRAMES;
        if (intervalCount < WINDOW_FRAMES) intervalCount += 1;
        totalFrames += 1;
        if (delta > DROPPED_THRESHOLD_MS) droppedFrames += 1;
      }
    }
    lastFrameAt = now;

    if (now - lastUiAt >= UI_INTERVAL_MS) {
      lastUiAt = now;
      // Current FPS from the recent frame intervals (not from UI cadence).
      let recentSum = 0;
      let recentCount = 0;
      const lookback = Math.min(intervalCount, 30);
      for (let i = 0; i < lookback; i += 1) {
        const index =
          (intervalCursor - 1 - i + WINDOW_FRAMES) % WINDOW_FRAMES;
        recentSum += intervals[index];
        recentCount += 1;
      }
      if (recentCount > 0 && recentSum > 0) {
        lastFpsCurrent = (recentCount * 1000) / recentSum;
      }
      const elapsedSec = (now - startedAt) / 1000;
      lastAvgFps = elapsedSec > 0 ? totalFrames / elapsedSec : null;
      render();
    }
    frameId = requestAnimationFrame(onFrame);
  };

  let frameId = 0;
  frameId = requestAnimationFrame(onFrame);

  const onVisibility = (): void => {
    if (document.hidden) {
      // Nothing to sample while hidden; rAF is throttled by the browser.
    } else {
      lastFrameAt = 0;
    }
  };
  document.addEventListener("visibilitychange", onVisibility);

  // Expose a dev-only inspection hook (used by the measurement harness/tests).
  (window as unknown as { __kayPerfHud?: unknown }).__kayPerfHud = {
    snapshot,
    reset: resetMeasurements,
    setVisible,
    stop: () => {
      cancelAnimationFrame(frameId);
      document.removeEventListener("visibilitychange", onVisibility);
      root.remove();
      showChip.remove();
    },
  };
}

// Allow re-installation after HMR/reload without duplicating the HUD.
export function ensurePerfHud(): void {
  installPerfHud();
}
