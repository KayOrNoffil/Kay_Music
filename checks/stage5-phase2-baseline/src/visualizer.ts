import type { AudioFrame } from "./audio-contract";
import {
  FrameRateMeter,
  RenderLoop,
  chooseRenderer,
  clampUnit,
  smoothValue,
  type FrameScheduler,
  type RendererKind,
  type VisualMode,
} from "./visual-engine-core";

const TAU = Math.PI * 2;
const PARTICLE_COUNT = 72;
const BAR_COUNT = 64;
const WAVE_COUNT = 96;
const KINETIC_WORDS = ["PULSE", "SIGNAL", "MOTION", "VIOLET"] as const;
const KINETIC_LAYOUT = [
  { x: 0.08, y: -0.18, scale: 1.0, rotate: -0.04, speed: 0.7, phase: 0.0 },
  { x: 0.2, y: 0.02, scale: 0.74, rotate: 0.03, speed: 0.9, phase: 1.4 },
  { x: -0.14, y: 0.17, scale: 0.62, rotate: -0.05, speed: 1.1, phase: 2.2 },
  { x: 0.16, y: 0.3, scale: 0.5, rotate: 0.04, speed: 0.8, phase: 3.6 },
] as const;

const browserScheduler: FrameScheduler = {
  request: (callback) => window.requestAnimationFrame(callback),
  cancel: (id) => window.cancelAnimationFrame(id),
};

export interface VisualizerCallbacks {
  onFps?: (fps: number) => void;
}

export class KayVisualizer {
  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D;
  private readonly loop: RenderLoop;
  private readonly callbacks: VisualizerCallbacks;
  private readonly fpsMeter = new FrameRateMeter();
  private readonly wave = new Float32Array(WAVE_COUNT);
  private readonly resizeHandler = (): void => this.resize();
  private readonly frame = (nowMs: number): void => {
    const deltaSeconds =
      this.lastFrameAt === 0
        ? 1 / 60
        : Math.min(0.05, Math.max(0, (nowMs - this.lastFrameAt) / 1000));
    this.lastFrameAt = nowMs;
    this.drawFrame(nowMs, deltaSeconds, true);
  };

  private mode: VisualMode = "player";
  private rendererKind: RendererKind = chooseRenderer(false);
  private width = 1;
  private height = 1;
  private dpr = 1;
  private centerX = 0;
  private centerY = 0;
  private targetRms = 0;
  private targetPeak = 0;
  private targetLow = 0;
  private targetMid = 0;
  private targetHigh = 0;
  private smoothRms = 0;
  private smoothPeak = 0;
  private smoothLow = 0;
  private smoothMid = 0;
  private smoothHigh = 0;
  private lastAudioAt = 0;
  private lastFrameAt = 0;
  private elapsed = 0;
  private running = false;
  private particles = new Float32Array(0);
  private bgGradient: CanvasGradient | null = null;
  private glowGradient: CanvasGradient | null = null;
  private vignetteGradient: CanvasGradient | null = null;
  private kineticFont = "";

  constructor(canvas: HTMLCanvasElement, callbacks: VisualizerCallbacks = {}) {
    const context = canvas.getContext("2d", {
      alpha: false,
      desynchronized: true,
    });

    if (!context) {
      throw new Error("Canvas 2D is unavailable");
    }

    this.canvas = canvas;
    this.ctx = context;
    this.callbacks = callbacks;
    this.loop = new RenderLoop(browserScheduler);
    this.initWave();
    this.resize();
    window.addEventListener("resize", this.resizeHandler);
    this.drawStatic();
  }

  get renderer(): RendererKind {
    return this.rendererKind;
  }

  start(): boolean {
    if (this.running) {
      return false;
    }

    this.running = true;
    this.lastFrameAt = 0;
    this.fpsMeter.reset();
    return this.loop.start(this.frame);
  }

  stop(): void {
    this.running = false;
    this.loop.stop();
    this.callbacks.onFps?.(0);
  }

  destroy(): void {
    this.stop();
    window.removeEventListener("resize", this.resizeHandler);
  }

  setMode(mode: VisualMode): void {
    this.mode = mode;
    if (!this.running) {
      this.drawStatic();
    }
  }

  pushAudio(frame: AudioFrame): void {
    this.targetRms = clampUnit(frame.rms);
    this.targetPeak = clampUnit(frame.peak);
    this.targetLow = clampUnit(frame.low);
    this.targetMid = clampUnit(frame.mid);
    this.targetHigh = clampUnit(frame.high);
    this.lastAudioAt = performance.now();
  }

  private resize(): void {
    const rect = this.canvas.getBoundingClientRect();
    const width = Math.max(1, Math.round(rect.width));
    const height = Math.max(1, Math.round(rect.height));
    const dpr = Math.min(3, Math.max(1, window.devicePixelRatio || 1));
    const pixelWidth = Math.max(1, Math.round(width * dpr));
    const pixelHeight = Math.max(1, Math.round(height * dpr));

    if (this.canvas.width !== pixelWidth || this.canvas.height !== pixelHeight) {
      this.canvas.width = pixelWidth;
      this.canvas.height = pixelHeight;
    }

    this.width = width;
    this.height = height;
    this.dpr = dpr;
    this.centerX = width * 0.5;
    this.centerY = height * 0.46;
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    this.buildGradients();
    this.initParticles();

    if (!this.running) {
      this.drawStatic();
    }
  }

  private buildGradients(): void {
    const ctx = this.ctx;
    const background = ctx.createLinearGradient(0, 0, 0, this.height);
    background.addColorStop(0, "#07050d");
    background.addColorStop(0.45, "#0d0819");
    background.addColorStop(1, "#040308");
    this.bgGradient = background;

    const glowRadius = Math.max(this.width, this.height) * 0.58;
    const glow = ctx.createRadialGradient(0, 0, 0, 0, 0, glowRadius);
    glow.addColorStop(0, "rgba(167,139,250,0.30)");
    glow.addColorStop(0.32, "rgba(139,92,246,0.16)");
    glow.addColorStop(0.68, "rgba(56,189,248,0.06)");
    glow.addColorStop(1, "rgba(0,0,0,0)");
    this.glowGradient = glow;

    const vignetteRadius = Math.max(this.width, this.height) * 0.76;
    const vignette = ctx.createRadialGradient(0, 0, 0, 0, 0, vignetteRadius);
    vignette.addColorStop(0, "rgba(0,0,0,0)");
    vignette.addColorStop(0.58, "rgba(0,0,0,0.08)");
    vignette.addColorStop(1, "rgba(0,0,0,0.72)");
    this.vignetteGradient = vignette;

    this.kineticFont = `900 ${Math.round(Math.min(this.width, this.height) * 0.115)}px "Inter", "Helvetica Neue", sans-serif`;
  }

  private initParticles(): void {
    if (this.particles.length !== PARTICLE_COUNT * 4) {
      this.particles = new Float32Array(PARTICLE_COUNT * 4);
    }

    let seed = 0x9e3779b9;
    const random = (): number => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed / 4294967296;
    };

    for (let index = 0; index < PARTICLE_COUNT; index += 1) {
      const offset = index * 4;
      this.particles[offset] = random() * this.width;
      this.particles[offset + 1] = random() * this.height;
      this.particles[offset + 2] = 0.6 + random() * 1.7;
      this.particles[offset + 3] = random() * TAU;
    }
  }

  private initWave(): void {
    for (let index = 0; index < WAVE_COUNT; index += 1) {
      const t = index / (WAVE_COUNT - 1);
      this.wave[index] =
        Math.sin(t * Math.PI * 6) * 0.46 +
        Math.sin(t * Math.PI * 13 + 1.2) * 0.26 +
        Math.sin(t * Math.PI * 23) * 0.16;
    }
  }

  private drawStatic(): void {
    this.drawFrame(performance.now(), 0, false);
  }

  private drawFrame(nowMs: number, deltaSeconds: number, advance: boolean): void {
    const ctx = this.ctx;
    const background = this.bgGradient;
    const vignette = this.vignetteGradient;
    if (!background || !vignette) {
      return;
    }

    const silent = this.lastAudioAt === 0 || nowMs - this.lastAudioAt > 900;
    const idleRms = 0.11 + 0.025 * Math.sin(this.elapsed * 0.9);
    const idlePeak = idleRms + 0.04 + 0.015 * Math.sin(this.elapsed * 1.3);

    if (advance) {
      this.smoothRms = smoothValue(
        this.smoothRms,
        silent ? idleRms : this.targetRms,
        deltaSeconds,
        0.09,
      );
      this.smoothPeak = smoothValue(
        this.smoothPeak,
        silent ? idlePeak : this.targetPeak,
        deltaSeconds,
        0.13,
      );
      this.smoothLow = smoothValue(
        this.smoothLow,
        silent ? idleRms : this.targetLow,
        deltaSeconds,
        0.16,
      );
      this.smoothMid = smoothValue(
        this.smoothMid,
        silent ? idleRms : this.targetMid,
        deltaSeconds,
        0.16,
      );
      this.smoothHigh = smoothValue(
        this.smoothHigh,
        silent ? idleRms * 0.7 : this.targetHigh,
        deltaSeconds,
        0.16,
      );
      this.elapsed += deltaSeconds;
    }

    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.globalCompositeOperation = "source-over";
    ctx.globalAlpha = 1;
    ctx.fillStyle = background;
    ctx.fillRect(0, 0, this.width, this.height);

    this.drawParticles();
    this.drawGlow();

    if (this.mode === "lyrics") {
      this.drawLyrics();
    } else if (this.mode === "kinetic") {
      this.drawKinetic();
    } else {
      this.drawPlayer();
    }

    ctx.fillStyle = vignette;
    ctx.fillRect(0, 0, this.width, this.height);

    if (advance) {
      const fps = this.fpsMeter.tick(nowMs);
      if (fps !== null) {
        this.callbacks.onFps?.(fps);
      }
    }
  }

  private drawParticles(): void {
    const ctx = this.ctx;
    const width = this.width;
    const height = this.height;
    const time = this.elapsed;
    const peak = this.smoothPeak;

    ctx.save();
    ctx.fillStyle = "rgba(216,204,255,0.8)";
    for (let index = 0; index < PARTICLE_COUNT; index += 1) {
      const offset = index * 4;
      const phase = this.particles[offset + 3];
      const x =
        (this.particles[offset] + Math.sin(time * 0.12 + phase) * 18 + width) %
        width;
      const y =
        (this.particles[offset + 1] +
          Math.cos(time * 0.09 + phase) * 12 +
          height) %
        height;
      const size = this.particles[offset + 2] * (0.65 + peak * 1.6);
      ctx.globalAlpha = 0.08 + 0.34 * (0.5 + 0.5 * Math.sin(time * 0.8 + phase));
      ctx.beginPath();
      ctx.arc(x, y, size, 0, TAU);
      ctx.fill();
    }
    ctx.restore();
  }

  private drawGlow(): void {
    const gradient = this.glowGradient;
    if (!gradient) {
      return;
    }

    const ctx = this.ctx;
    const radius = Math.max(this.width, this.height) * 0.58;
    const x = this.centerX + Math.sin(this.elapsed * 0.3) * this.width * 0.02;
    const y = this.centerY + Math.cos(this.elapsed * 0.23) * this.height * 0.02;

    ctx.save();
    ctx.translate(x, y);
    ctx.globalAlpha = 0.52 + this.smoothRms * 0.36;
    ctx.fillStyle = gradient;
    ctx.beginPath();
    ctx.arc(0, 0, radius, 0, TAU);
    ctx.fill();
    ctx.restore();
  }

  private drawPlayer(): void {
    const ctx = this.ctx;
    const cx = this.centerX;
    const cy = this.centerY;
    const unit = Math.min(this.width, this.height);
    const core = unit * 0.115;
    const rms = this.smoothRms;
    const peak = this.smoothPeak;

    ctx.save();
    ctx.translate(cx, cy);

    for (let index = 0; index < BAR_COUNT; index += 1) {
      const angle = (index / BAR_COUNT) * TAU + this.elapsed * 0.1;
      const variation = 0.35 + 0.65 * (0.5 + 0.5 * Math.sin(index * 1.7 + this.elapsed * 1.1));
      const inner = core * (1.22 + peak * 0.08);
      const outer =
        inner + core * (0.1 + (0.18 + rms * 0.85 + peak * 0.3) * variation * 0.62);
      ctx.globalAlpha = 0.14 + 0.46 * variation;
      ctx.strokeStyle =
        index % 3 === 0
          ? "rgba(125,211,252,0.9)"
          : "rgba(196,181,253,0.9)";
      ctx.lineWidth = index % 4 === 0 ? 2 : 1;
      ctx.beginPath();
      ctx.moveTo(Math.cos(angle) * inner, Math.sin(angle) * inner);
      ctx.lineTo(Math.cos(angle) * outer, Math.sin(angle) * outer);
      ctx.stroke();
    }

    for (let ring = 0; ring < 3; ring += 1) {
      ctx.globalAlpha = 0.11 + 0.08 * (3 - ring) + rms * 0.08;
      ctx.strokeStyle = "rgba(216,204,255,0.8)";
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.arc(
        0,
        0,
        core * (1.55 + ring * 0.34) + rms * core * 0.18,
        0,
        TAU,
      );
      ctx.stroke();
    }

    ctx.globalAlpha = 0.92;
    ctx.fillStyle = "rgba(20,12,38,0.92)";
    ctx.beginPath();
    ctx.arc(0, 0, core, 0, TAU);
    ctx.fill();

    ctx.globalAlpha = 0.7 + peak * 0.25;
    ctx.strokeStyle = "rgba(237,233,254,0.8)";
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.arc(0, 0, core * (0.82 + peak * 0.12), 0, TAU);
    ctx.stroke();

    ctx.beginPath();
    for (let index = 0; index < WAVE_COUNT; index += 1) {
      const angle = -Math.PI / 2 + (index / (WAVE_COUNT - 1)) * TAU;
      const radius =
        core * (0.58 + this.wave[index] * 0.14 * (0.5 + rms * 1.2));
      const x = Math.cos(angle) * radius;
      const y = Math.sin(angle) * radius;
      if (index === 0) {
        ctx.moveTo(x, y);
      } else {
        ctx.lineTo(x, y);
      }
    }
    ctx.closePath();
    ctx.globalAlpha = 0.45 + rms * 0.4;
    ctx.strokeStyle = "rgba(216,204,255,0.95)";
    ctx.lineWidth = 1.2;
    ctx.stroke();
    ctx.restore();

    this.drawWaveform();
  }

  private drawWaveform(): void {
    const ctx = this.ctx;
    const width = Math.min(this.width * 0.54, 760);
    const startX = (this.width - width) * 0.5;
    const y = Math.min(
      this.height - 190,
      this.centerY + Math.min(this.width, this.height) * 0.3,
    );
    const rms = this.smoothRms;
    const peak = this.smoothPeak;

    ctx.save();
    ctx.globalAlpha = 0.18 + rms * 0.42;
    ctx.strokeStyle = "rgba(216,204,255,0.85)";
    ctx.lineWidth = 1.25;
    ctx.beginPath();
    for (let index = 0; index < WAVE_COUNT; index += 1) {
      const x = startX + (index / (WAVE_COUNT - 1)) * width;
      const waveY =
        y +
        this.wave[index] * width * 0.032 * (0.5 + rms * 1.4) +
        Math.sin(this.elapsed * 1.2 + index * 0.28) * peak * 2.5;
      if (index === 0) {
        ctx.moveTo(x, waveY);
      } else {
        ctx.lineTo(x, waveY);
      }
    }
    ctx.stroke();
    ctx.restore();
  }

  private drawLyrics(): void {
    const ctx = this.ctx;
    const cx = this.centerX;
    const cy = this.centerY;
    const unit = Math.min(this.width, this.height);
    const rms = this.smoothRms;
    const peak = this.smoothPeak;
    const columns = 18;

    ctx.save();
    for (let index = 0; index < columns; index += 1) {
      const x = (this.width * (index + 0.5)) / columns;
      const phase = this.elapsed * 0.45 + index * 0.53;
      const height = unit * (0.12 + 0.18 * (0.5 + 0.5 * Math.sin(phase)) + rms * 0.12);
      const top = cy - height * 0.5 + Math.sin(phase * 0.8) * unit * 0.08;
      ctx.globalAlpha = 0.06 + 0.13 * (0.5 + 0.5 * Math.sin(phase));
      ctx.strokeStyle =
        index % 4 === 0
          ? "rgba(125,211,252,0.7)"
          : "rgba(196,181,253,0.7)";
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(x, top);
      ctx.lineTo(x, top + height);
      ctx.stroke();
    }

    ctx.globalAlpha = 0.16 + rms * 0.16;
    ctx.strokeStyle = "rgba(216,204,255,0.8)";
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.arc(cx, cy, unit * (0.28 + rms * 0.04), -Math.PI * 0.8, Math.PI * 0.8);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(cx, cy, unit * (0.37 + peak * 0.03), Math.PI * 0.18, Math.PI * 1.82);
    ctx.stroke();

    const sweep = cy + Math.sin(this.elapsed * 0.55) * unit * 0.18;
    ctx.globalAlpha = 0.18 + peak * 0.2;
    ctx.strokeStyle = "rgba(240,171,252,0.8)";
    ctx.beginPath();
    ctx.moveTo(this.width * 0.16, sweep);
    ctx.lineTo(this.width * 0.84, sweep);
    ctx.stroke();
    ctx.restore();
  }

  private drawKinetic(): void {
    const ctx = this.ctx;
    const cx = this.centerX;
    const cy = this.centerY;
    const rms = this.smoothRms;
    const peak = this.smoothPeak;

    ctx.save();
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.font = this.kineticFont;

    for (let index = 0; index < KINETIC_WORDS.length; index += 1) {
      const layout = KINETIC_LAYOUT[index];
      const phase = this.elapsed * layout.speed + layout.phase;
      const scale =
        1 + peak * (0.12 + layout.scale * 0.18) + Math.sin(phase) * 0.035;
      const x =
        cx + layout.x * this.width + Math.sin(phase * 0.8) * this.width * 0.04;
      const y =
        cy + layout.y * this.height + Math.cos(phase * 0.65) * this.height * 0.025;

      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(layout.rotate + Math.sin(phase * 0.5) * 0.02);
      ctx.scale(scale, scale);
      ctx.globalAlpha = Math.min(
        1,
        0.2 + 0.42 * (0.5 + 0.5 * Math.sin(phase)) + rms * 0.28,
      );
      ctx.fillStyle =
        index % 2 === 0
          ? "rgba(237,233,254,0.95)"
          : "rgba(196,181,253,0.85)";
      ctx.fillText(KINETIC_WORDS[index], 0, 0);
      ctx.restore();
    }

    ctx.globalAlpha = 0.14 + peak * 0.16;
    ctx.strokeStyle = "rgba(216,204,255,0.8)";
    ctx.lineWidth = 1;
    for (let line = 0; line < 3; line += 1) {
      const y = cy - this.height * 0.26 + line * this.height * 0.26;
      ctx.beginPath();
      ctx.moveTo(this.width * 0.12, y);
      ctx.lineTo(this.width * 0.88, y);
      ctx.stroke();
    }
    ctx.restore();
  }
}
