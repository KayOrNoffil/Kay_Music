export const VISUAL_MODES = ["player", "lyrics", "kinetic"] as const;

export type VisualMode = (typeof VISUAL_MODES)[number];

export const MODE_LABELS: Record<VisualMode, string> = {
  player: "PLAYER",
  lyrics: "LYRICS",
  kinetic: "KINETIC",
};

export type RendererKind = "canvas2d";

export interface FrameScheduler {
  request(callback: FrameRequestCallback): number;
  cancel(id: number): void;
}

export function isVisualMode(value: unknown): value is VisualMode {
  return (
    typeof value === "string" &&
    (VISUAL_MODES as readonly string[]).includes(value)
  );
}

export function nextVisualMode(mode: VisualMode): VisualMode {
  const index = VISUAL_MODES.indexOf(mode);
  return VISUAL_MODES[(index + 1) % VISUAL_MODES.length] ?? "player";
}

export function chooseRenderer(_webgl2Available: boolean): RendererKind {
  return "canvas2d";
}

export function clampUnit(value: number): number {
  if (!Number.isFinite(value)) {
    return 0;
  }
  return Math.min(1, Math.max(0, value));
}

export function smoothValue(
  current: number,
  target: number,
  deltaSeconds: number,
  tauSeconds: number,
): number {
  if (!Number.isFinite(current) || !Number.isFinite(target)) {
    return Number.isFinite(current) ? current : 0;
  }

  const delta = Number.isFinite(deltaSeconds)
    ? Math.min(0.1, Math.max(0, deltaSeconds))
    : 0;
  const tau = Number.isFinite(tauSeconds) ? Math.max(0.001, tauSeconds) : 0.1;
  const alpha = 1 - Math.exp(-delta / tau);
  return current + (target - current) * alpha;
}

export class RenderLoop {
  private readonly scheduler: FrameScheduler;
  private frameId: number | null = null;

  constructor(scheduler: FrameScheduler) {
    this.scheduler = scheduler;
  }

  get isRunning(): boolean {
    return this.frameId !== null;
  }

  start(onFrame: (timeMs: number) => void): boolean {
    if (this.frameId !== null) {
      return false;
    }

    const tick = (timeMs: number): void => {
      this.frameId = this.scheduler.request(tick);
      onFrame(timeMs);
    };

    this.frameId = this.scheduler.request(tick);
    return true;
  }

  stop(): void {
    if (this.frameId === null) {
      return;
    }
    this.scheduler.cancel(this.frameId);
    this.frameId = null;
  }
}

export class FrameRateMeter {
  private frames = 0;
  private windowStartMs = 0;
  private lastFps = 0;

  get fps(): number {
    return this.lastFps;
  }

  tick(nowMs: number): number | null {
    if (!Number.isFinite(nowMs)) {
      return null;
    }

    if (this.windowStartMs === 0) {
      this.windowStartMs = nowMs;
      this.frames = 0;
      return null;
    }

    this.frames += 1;
    const elapsedMs = nowMs - this.windowStartMs;
    if (elapsedMs < 500) {
      return null;
    }

    this.lastFps = Math.round((this.frames * 1000) / elapsedMs);
    this.frames = 0;
    this.windowStartMs = nowMs;
    return this.lastFps;
  }

  reset(): void {
    this.frames = 0;
    this.windowStartMs = 0;
    this.lastFps = 0;
  }
}
