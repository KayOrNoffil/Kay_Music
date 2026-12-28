// Canvas 2D renderer for KINETIC K2.4.
// Draws KAY-native atmosphere, depth, light, and measured typography through a
// continuous camera. No WebGL, no raw PCM, no new image assets.

import type {
  KineticRenderState,
  KineticTheme,
  PlacedWord,
  TypographyRole,
  WordVisualState,
} from "./kinetic-types.ts";
import { DEFAULT_KINETIC_THEME } from "./kinetic-types.ts";
import { cameraToTransform } from "./camera.ts";
import type {
  SceneComposition,
  SceneLayer,
  SceneRecipe,
  TransitionKind,
} from "./scene-types.ts";
import { transitionFrames } from "./transitions.ts";
import { resolveTypeStyle } from "./typography.ts";
import { matchWords } from "./word-transition.ts";

interface DrawFrame {
  opacity: number;
  scale: number;
  translateX: number;
  translateY: number;
  rotate: number;
}

// One foreground word in its current drawn form. Transition light aims at
// these entries, not at state.placedWords, because carried/incoming words are
// still moving and outgoing words are still visible.
interface LightWord {
  word: PlacedWord;
  wordState: WordVisualState | undefined;
  visibility: number;
  revealEnabled: boolean;
}

const IDENTITY_FRAME: DrawFrame = {
  opacity: 1,
  scale: 1,
  translateX: 0,
  translateY: 0,
  rotate: 0,
};

// Word-level motion budget (K2.8). Everything here is a small, bounded offset
// applied on top of the locked composition: the layout never changes, so a
// change of the sung word can never move the phrase.
const WORD_PENDING_ALPHA = 0.10;   // not-yet-sung words stay as a faint ghost
const WORD_PAST_DIM = 0.24;        // already-sung words lose contrast, stay legible
const WORD_ACTIVE_SCALE = 0.05;    // +5% on the word being sung
const WORD_REVEAL_SCALE = 0.028;   // 2.8% entrance scale
const WORD_REVEAL_RISE_EM = 0.05;  // entrance rise, in em of the word's font size
const WORD_GLOW_ALPHA = 0.34;      // local glow behind the active word
const LIGHT_FOLLOW_TAU_SEC = 0.55; // ambient light eases toward the phrase

function clamp01(value: number): number {
  return Math.min(1, Math.max(0, value));
}

function isTextLayer(layer: SceneLayer): boolean {
  return layer.kind === "foreground" || layer.kind === "secondary";
}

function easeOutCubic(value: number): number {
  const t = clamp01(value);
  return 1 - Math.pow(1 - t, 3);
}

function lerp(current: number, target: number, amount: number): number {
  return current + (target - current) * clamp01(amount);
}

function revealFor(state: KineticRenderState, word: PlacedWord): number {
  if (state.motionClock.reducedMotion || !state.motionClock.playing) {
    return 1;
  }
  const role = word.role ?? "display";
  const rank = word.revealRank ?? (role === "display" || role === "accent" ? 0 : 3);
  const delayMs = Math.max(0, rank) * 55;
  const durationMs = role === "display" || role === "accent" ? 380 : 240;
  const ageMs = state.lineAgeMs ?? 10000;
  return easeOutCubic((ageMs - delayMs) / durationMs);
}

// Per-word state lookup. Word states are index-aligned with the active line's
// words (indexInLine order), while a layer can hold several roles drawn in
// z-order, so resolution always goes through indexInLine.
function retiringState(
  state: KineticRenderState,
  scene: SceneComposition,
): KineticRenderState {
  return {
    ...state,
    scene,
    previousScene: null,
    wordStates: undefined,
    activeWordIndex: null,
    lineAgeMs: 10000,
    retiringScenes: [],
  };
}

function wordStateFor(
  state: KineticRenderState,
  word: PlacedWord,
): WordVisualState | undefined {
  const states = state.wordStates;
  if (!states || states.length === 0) return undefined;
  const index = word.word.indexInLine;
  if (!Number.isInteger(index) || index < 0 || index >= states.length) {
    return undefined;
  }
  return states[index];
}

// A left/right-aligned word is anchored at its glyph edge, not its visual
// centre. Light aim and the word glow must follow the glyph, otherwise the
// light sits at the safe-area edge for edge-aligned shots (LEDGER).
function wordCenterX(
  word: PlacedWord,
  reveal: number,
  active: number,
): number {
  const scale =
    word.scale *
    (1 - WORD_REVEAL_SCALE + WORD_REVEAL_SCALE * reveal) *
    (1 + WORD_ACTIVE_SCALE * active);
  const half = ((word.textWidth ?? 0) * scale) / 2;
  if (word.align === "left") return word.x + half;
  if (word.align === "right") return word.x - half;
  return word.x;
}

export class KineticCanvasRenderer {
  private theme: KineticTheme = { ...DEFAULT_KINETIC_THEME };
  private gradientCache = new Map<string, CanvasGradient>();
  private gradientSize = "";
  // K2.8.4: font state caches removed — ctx.save()/restore() invalidates the
  // context state while a renderer-level cache cannot know about it (see
  // applyFont). Font and letter spacing are now assigned unconditionally.
  private readonly glowSprites = new Map<string, { canvas: unknown; size: number }>();
  // Ambient light follows the phrase instead of a fixed scene point. The pose is
  // eased with a long time constant so appearing words never snap it.
  private lightX = 0.5;
  private lightY = 0.45;
  private lightTargetX = 0.5;
  private lightTargetY = 0.45;
  private lightInitialised = false;
  private lastLightAtMs = 0;
  // KINETIC-08: a shot change gets its own aim, independent of the word set
  // used for drawing. aimFrom stays fixed for the whole transition; aimTo is
  // the settled incoming phrase. Re-entering a transition starts a new one.
  private aimTransition: {
    scene: SceneComposition;
    previous: SceneComposition;
    fromX: number;
    fromY: number;
  } | null = null;
  private readonly layerOrder = new WeakMap<SceneComposition, SceneLayer[]>();
  private readonly retiringSnapshots = new Map<
    SceneComposition,
    { canvas: unknown; width: number; height: number }
  >();
  private readonly wordOrder = new WeakMap<PlacedWord[], PlacedWord[]>();

  setTheme(theme: Partial<KineticTheme>): void {
    this.theme = { ...this.theme, ...theme };
    this.gradientCache.clear();
    this.gradientSize = "";
    this.glowSprites.clear();
    this.retiringSnapshots.clear();
  }

  render(
    ctx: CanvasRenderingContext2D,
    state: KineticRenderState,
    width: number,
    height: number,
    elapsedMs: number,
  ): void {
    const scene = state.scene;
    if (!scene) {
      this.drawLegacy(ctx, state, width, height);
      return;
    }

    const transition = scene.transition;
    const previous = state.previousScene;
    const activeTransition =
      previous !== null &&
      previous !== undefined &&
      transition.kind !== "none" &&
      transition.progress < 1;
    const p = clamp01(transition.progress);
    const ease = easeOutCubic(p);
    const transitionWords =
      activeTransition && previous
        ? this.resolveTransitionWords(state, scene, previous, width, height)
        : null;

    // KINETIC-08: the light follows the incoming phrase, never the ephemeral
    // carried/outgoing word set that is assembled only for drawing. The target
    // stays continuous across a shot change through its own interpolation.
    this.updateLightAim(state, width, height, elapsedMs);

    // Backdrop crossfade: the incoming scene's atmosphere/depth/light is drawn
    // opaque, then the outgoing scene's is blended over it with (1 - ease).
    // This keeps the background in step with the text during a shot change
    // instead of hard-swapping the light and gradient under moving words.
    this.drawBackdrop(ctx, state, scene, width, height, elapsedMs, 1);
    if (activeTransition && previous) {
      this.drawBackdrop(ctx, state, previous, width, height, elapsedMs, 1 - ease);
    }
    // Compositions that are receding into the background (layered transition).
    // They are drawn under the phrase shadow and the vignette, which is what
    // makes them read as depth rather than as a competing layer.
    this.drawRetiringScenes(ctx, state, width, height);
    this.drawPhraseShadow(ctx, width, height, 0.9);
    this.drawVignette(ctx, width, height, 1);

    if (activeTransition && previous) {
      const layerOpacity = clamp01(scene.layers.find((layer) => layer.kind === "foreground")?.opacity ?? 1);

      ctx.save();
      this.applyCamera(ctx, state.camera, width, height, 1);

      for (const entry of transitionWords ?? []) {
        this.drawWord(
          ctx,
          entry.word,
          state,
          layerOpacity,
          entry.revealEnabled,
          entry.wordState,
        );
      }

      ctx.restore();
    } else {
      this.drawTextScene(ctx, scene, state, width, height, IDENTITY_FRAME, true);
    }

    const activeLine = state.activeLine;
    if (!activeLine || state.placedWords.length === 0) {
      this.drawEmpty(ctx, state, width, height);
    }
  }

  private drawLegacy(
    ctx: CanvasRenderingContext2D,
    state: KineticRenderState,
    width: number,
    height: number,
  ): void {
    this.fillBaseBackground(ctx, width, height);
    if (!state.activeLine || state.placedWords.length === 0) {
      this.drawEmpty(ctx, state, width, height);
      return;
    }
    ctx.save();
    this.applyCamera(ctx, state.camera, width, height, 1);
    for (const word of state.placedWords) {
      this.drawWord(ctx, word, state, 1, true);
    }
    ctx.restore();
  }

  private drawBackdrop(
    ctx: CanvasRenderingContext2D,
    state: KineticRenderState,
    scene: SceneComposition,
    width: number,
    height: number,
    elapsedMs: number,
    alpha: number,
  ): void {
    const atmosphere = scene.layers.find((layer) => layer.kind === "atmosphere");
    const depth = scene.layers.find((layer) => layer.kind === "depth");
    const light = scene.layers.find((layer) => layer.kind === "light");
    const recipe = atmosphere?.recipe ?? depth?.recipe ?? light?.recipe ?? null;
    const a = clamp01(alpha);
    if (a <= 0.002) return;

    this.fillBaseBackground(ctx, width, height, a);
    this.drawAtmosphere(ctx, width, height, recipe, a);
    this.drawDepth(ctx, state, width, height, depth, elapsedMs, a);
    this.drawLight(ctx, state, width, height, light, elapsedMs, a);
  }

  private fillBaseBackground(
    ctx: CanvasRenderingContext2D,
    width: number,
    height: number,
    alpha: number = 1,
  ): void {
    ctx.save();
    ctx.globalAlpha = clamp01(alpha);
    ctx.globalCompositeOperation = "source-over";
    ctx.fillStyle = this.theme.background;
    ctx.fillRect(0, 0, width, height);
    ctx.restore();
  }

  private drawAtmosphere(
    ctx: CanvasRenderingContext2D,
    width: number,
    height: number,
    recipe: SceneRecipe | null,
    alpha: number = 1,
  ): void {
    const backgroundBottom = this.theme.backgroundBottom ?? "#040308";
    const key = `atmosphere|${width}|${height}|${recipe?.variant ?? "base"}|${this.theme.background}|${this.theme.surface}|${backgroundBottom}`;
    let gradient = this.gradientCache.get(key);
    if (!gradient) {
      gradient = ctx.createLinearGradient(0, 0, width * 0.35, height);
      gradient.addColorStop(0, this.theme.surface);
      gradient.addColorStop(0.46, this.theme.background);
      gradient.addColorStop(1, backgroundBottom);
      this.cacheGradient(key, gradient, width, height);
    }
    ctx.save();
    ctx.globalAlpha = clamp01(alpha);
    ctx.fillStyle = gradient;
    ctx.fillRect(0, 0, width, height);
    ctx.restore();
  }

  private drawDepth(
    ctx: CanvasRenderingContext2D,
    state: KineticRenderState,
    width: number,
    height: number,
    layer: SceneLayer | undefined,
    elapsedMs: number,
    alpha: number = 1,
  ): void {
    const recipe = layer?.recipe;
    if (!recipe) return;
    const factor = layer?.cameraParallax ?? 0.22;
    const offsetX = -state.camera.x * factor;
    const offsetY = -state.camera.y * factor;
    const tint = recipe.tint;
    const pulse = state.motionClock.reducedMotion ? 0 : Math.sin(elapsedMs * 0.00018) * 0.018;
    const a = clamp01(alpha);

    ctx.save();
    ctx.translate(offsetX, offsetY);
    ctx.globalAlpha = (0.12 + recipe.depth * 0.08) * a;
    ctx.strokeStyle = tint;
    ctx.lineWidth = 1;
    const cx = width * recipe.lightX;
    const cy = height * recipe.lightY;
    const radius = Math.max(width, height) * (0.28 + recipe.depth * 0.1 + pulse);
    ctx.beginPath();
    ctx.arc(cx, cy, radius, -0.15 * Math.PI, 0.8 * Math.PI);
    ctx.stroke();
    ctx.globalAlpha = 0.08 * a;
    ctx.beginPath();
    ctx.arc(width - cx * 0.35, height * 0.72, radius * 0.62, Math.PI * 0.9, Math.PI * 1.85);
    ctx.stroke();
    ctx.globalAlpha = 0.06 * a;
    ctx.fillStyle = tint;
    ctx.beginPath();
    ctx.arc(cx, cy, radius * 0.72, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  private drawLight(
    ctx: CanvasRenderingContext2D,
    state: KineticRenderState,
    width: number,
    height: number,
    layer: SceneLayer | undefined,
    _elapsedMs: number,
    alpha: number = 1,
  ): void {
    const recipe = layer?.recipe;
    if (!recipe) return;
    const reduced = state.motionClock.reducedMotion;
    const audio = state.audio;
    const energy = reduced
      ? 0
      : clamp01(typeof audio.energy === "number" ? audio.energy : 0);
    const transient = reduced
      ? 0
      : clamp01(typeof audio.transient === "number" ? audio.transient : 0);

    // Shot identity keeps a third of the authored light position; the rest
    // follows the phrase (K2.8). Both parts are already in screen space.
    const mix = 0.72;
    const nx = recipe.lightX * (1 - mix) + this.lightX * mix;
    const ny = recipe.lightY * (1 - mix) + this.lightY * mix;
    const cx = nx * width;
    const cy = ny * height;

    // Bounded musical response: radius +/-3%, brightness x1.42 at most.
    const radius =
      Math.max(width, height) * recipe.lightRadius * (0.98 + energy * 0.03 + transient * 0.02);
    // Fixed gradient stops: brightness is modulated by globalAlpha only, so the
    // cached gradient can never carry a stale energy value (K2.7 P-6).
    const coreAlpha = this.theme.lightCoreAlpha ?? 0.26;
    const midAlpha = this.theme.lightMidAlpha ?? 0.11;
    const lightComposite = (this.theme.lightComposite ?? "screen") as GlobalCompositeOperation;
    const key = `light|${Math.round(recipe.lightRadius * 100)}|${recipe.tint}|${width}|${height}|${coreAlpha}|${midAlpha}`;
    let gradient = this.gradientCache.get(key);
    if (!gradient) {
      const g = ctx.createRadialGradient(0, 0, 0, 0, 0, Math.max(1, radius));
      g.addColorStop(0, this.hexToRgba(recipe.tint, coreAlpha));
      g.addColorStop(0.38, this.hexToRgba(recipe.tint, midAlpha));
      g.addColorStop(1, "rgba(0,0,0,0)");
      gradient = g;
      this.cacheGradient(key, gradient, width, height);
    }
    ctx.save();
    ctx.globalCompositeOperation = lightComposite;
    ctx.globalAlpha =
      (layer?.opacity ?? 0.58) *
      (0.62 + energy * 0.16 + transient * 0.1) *
      clamp01(alpha);
    ctx.translate(cx, cy);
    ctx.fillStyle = gradient;
    ctx.beginPath();
    ctx.arc(0, 0, Math.max(1, radius), 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  private drawVignette(
    ctx: CanvasRenderingContext2D,
    width: number,
    height: number,
    alpha: number = 1,
  ): void {
    const vignetteMid = this.theme.vignetteMid ?? "rgba(0,0,0,0.12)";
    const vignetteEdge = this.theme.vignetteEdge ?? "rgba(0,0,0,0.68)";
    const key = `vignette|${width}|${height}|${vignetteMid}|${vignetteEdge}`;
    let gradient = this.gradientCache.get(key);
    if (!gradient) {
      const radius = Math.max(width, height) * 0.78;
      gradient = ctx.createRadialGradient(
        width / 2,
        height / 2,
        Math.min(width, height) * 0.24,
        width / 2,
        height / 2,
        radius,
      );
      gradient.addColorStop(0, "rgba(0,0,0,0)");
      gradient.addColorStop(0.62, vignetteMid);
      gradient.addColorStop(1, vignetteEdge);
      this.cacheGradient(key, gradient, width, height);
    }
    ctx.save();
    ctx.globalAlpha = clamp01(alpha);
    ctx.fillStyle = gradient;
    ctx.fillRect(0, 0, width, height);
    ctx.restore();
  }

  private drawTextScene(
    ctx: CanvasRenderingContext2D,
    scene: SceneComposition,
    state: KineticRenderState,
    width: number,
    height: number,
    frame: DrawFrame,
    revealEnabled: boolean,
  ): void {
    if (frame.opacity <= 0.001) return;
    const layers = this.sortedTextLayers(scene);

    for (const layer of layers) {
      ctx.save();
      this.applyCamera(ctx, state.camera, width, height, layer.cameraParallax);
      this.applyTransitionFrame(ctx, frame, width, height);
      const words = this.sortedWords(layer.words);
      for (const word of words) {
        this.drawWord(
          ctx,
          word,
          state,
          clamp01(layer.opacity * frame.opacity),
          revealEnabled,
          wordStateFor(state, word),
        );
      }
      ctx.restore();
    }
  }

  private drawWord(
    ctx: CanvasRenderingContext2D,
    word: PlacedWord,
    state: KineticRenderState,
    layerOpacity: number,
    revealEnabled: boolean,
    wordState?: WordVisualState,
  ): void {
    // Single ownership: typography transforms come from the locked composition
    // (K2.7a) plus the bounded word-level factors computed from the word
    // timeline (K2.8). Audio never modulates typography.
    const role: TypographyRole = word.role ?? "display";
    const style = resolveTypeStyle(role, this.theme);
    const fill = word.fill ?? style.fill;
    const stroke = word.stroke ?? style.stroke;
    const weight = word.fontWeight ?? style.weight;
    const family = word.fontFamily ?? style.family;
    const tracking = word.letterSpacingEm ?? style.letterSpacingEm;

    const reveal = wordState
      ? wordState.reveal
      : revealEnabled
        ? revealFor(state, word)
        : 1;
    const active = wordState ? wordState.active : 0;
    const past = wordState ? wordState.past : 0;

    const scale =
      word.scale *
      (1 - WORD_REVEAL_SCALE + WORD_REVEAL_SCALE * reveal) *
      (1 + WORD_ACTIVE_SCALE * active);
    let opacity = word.opacity * layerOpacity * style.opacity;
    opacity *= WORD_PENDING_ALPHA + (1 - WORD_PENDING_ALPHA) * reveal;
    opacity *= 1 - WORD_PAST_DIM * past;
    // The focal word keeps a slightly higher floor so the phrase never loses
    // its anchor even after the sung word has moved on.
    if (role === "display" || role === "accent") {
      opacity = Math.max(opacity, 0.55 * layerOpacity * style.opacity * reveal);
    }
    const offsetY = (1 - reveal) * word.fontSize * WORD_REVEAL_RISE_EM;
    const rotate = word.rotate;
    const fontPx = Math.max(1, word.fontSize);

    // Local glow under the word being sung: one cached sprite, additive, low
    // alpha. Never applied to more than the active word so the frame stays calm.
    if (wordState && wordState.active > 0.02) {
      this.drawWordGlow(ctx, word, active, opacity, reveal);
    }

    ctx.save();
    ctx.translate(word.x, word.y + offsetY);
    ctx.rotate(((rotate * Math.PI) / 180));
    ctx.scale(scale, scale);
    ctx.globalAlpha = clamp01(opacity);
    this.applyFont(ctx, weight, fontPx, family, tracking);
    ctx.textAlign = word.align ?? "center";
    ctx.textBaseline = "middle";
    if (fill) {
      ctx.fillStyle = fill;
      ctx.fillText(word.word.text, 0, 0);
    }
    if (stroke) {
      ctx.strokeStyle = stroke;
      ctx.lineWidth = Math.max(0.6, fontPx * (word.strokeWidthEm ?? style.strokeWidthEm));
      ctx.strokeText(word.word.text, 0, 0);
    }
    ctx.restore();
  }

  // Setting ctx.font parses a font string; only do it when it actually changes.
  private applyFont(
    ctx: CanvasRenderingContext2D,
    weight: number,
    fontPx: number,
    family: string,
    tracking: number,
  ): void {
    // K2.8.4: the font state used to be cached per renderer (lastFont), but
    // ctx.save()/restore() in drawWord reset the context back to the browser
    // default (10px sans-serif) while the cache still claimed the font was
    // current — 72% of support words were drawn at 10px in the live app. The
    // renderer also draws into several contexts (main canvas, offscreen
    // snapshots), which a single cached string cannot represent. Correctness
    // beats the micro-optimisation: the font and letter spacing are assigned
    // unconditionally on every word.
    ctx.font = `${weight} ${fontPx.toFixed(1)}px ${family}`;
    const trackingContext = ctx as CanvasRenderingContext2D & {
      letterSpacing?: string;
    };
    if ("letterSpacing" in trackingContext) {
      trackingContext.letterSpacing = `${(tracking * fontPx).toFixed(2)}px`;
    }
  }

  // Soft light pool behind the active word. Uses a cached radial sprite so no
  // gradient is rebuilt per frame; skipped when the context (or the offscreen
  // canvas factory) is unavailable, e.g. in unit tests.
  private drawWordGlow(
    ctx: CanvasRenderingContext2D,
    word: PlacedWord,
    active: number,
    opacity: number,
    reveal = 1,
  ): void {
    if (typeof (ctx as { drawImage?: unknown }).drawImage !== "function") return;
    const radius =
      (word.textWidth ?? word.fontSize * word.word.text.length * 0.55) * 0.75 +
      word.fontSize * 0.9;
    if (!(radius > 2)) return;
    const sprite = this.glowSprite(radius, word.fill ?? this.theme.accentText ?? this.theme.accent);
    if (!sprite) return;
    const size = sprite.size;
    const glowComposite = (this.theme.glowComposite ?? "screen") as GlobalCompositeOperation;
    ctx.save();
    ctx.globalCompositeOperation = glowComposite;
    ctx.globalAlpha = clamp01(
      WORD_GLOW_ALPHA * active * opacity * (this.theme.wordGlowScale ?? 1),
    );
    ctx.drawImage(
      sprite.canvas as CanvasImageSource,
      wordCenterX(word, reveal, active) - size / 2,
      word.y - size / 2,
      size,
      size,
    );
    ctx.restore();
  }

  // Layered transition: each retiring composition is snapshotted once, then
  // composited with a bounded recede profile (pull back, sink slightly, lose
  // contrast, dissolve). Snapshotting keeps old scenes from being re-simulated
  // every frame and guarantees their state is frozen while they leave.
  private drawRetiringScenes(
    ctx: CanvasRenderingContext2D,
    state: KineticRenderState,
    width: number,
    height: number,
  ): void {
    const items = state.retiringScenes;
    if (!items || items.length === 0) {
      if (this.retiringSnapshots.size > 0) this.retiringSnapshots.clear();
      return;
    }
    // Prune snapshots that are no longer on screen.
    if (this.retiringSnapshots.size > items.length) {
      for (const key of [...this.retiringSnapshots.keys()]) {
        if (!items.some((item) => item.scene === key)) {
          this.retiringSnapshots.delete(key);
        }
      }
    }
    for (const item of items) {
      const p = clamp01(item.progress);
      const ease = easeOutCubic(p);
      if (ease >= 0.999) continue;
      const snapshot = this.retiringSnapshot(item.scene, state, width, height);
      ctx.save();
      const scale = 1 - 0.055 * ease;
      ctx.translate(width / 2, height / 2 + height * 0.018 * ease);
      ctx.scale(scale, scale);
      ctx.translate(-width / 2, -height / 2);
      ctx.globalAlpha = clamp01((1 - ease) * 0.85 * clamp01(item.opacity));
      if (snapshot) {
        ctx.drawImage(snapshot.canvas as CanvasImageSource, 0, 0, width, height);
      } else {
        // No offscreen canvas available (unit tests / restricted env): draw the
        // retiring text directly with the same alpha.
        this.drawTextScene(
          ctx,
          item.scene,
          retiringState(state, item.scene),
          width,
          height,
          IDENTITY_FRAME,
          true,
        );
      }
      ctx.restore();
    }
  }

  private retiringSnapshot(
    scene: SceneComposition,
    state: KineticRenderState,
    width: number,
    height: number,
  ): { canvas: unknown; width: number; height: number } | null {
    const cached = this.retiringSnapshots.get(scene);
    if (cached) return cached;
    if (typeof document === "undefined" || typeof document.createElement !== "function") {
      return null;
    }
    const scale = Math.min(1, 960 / Math.max(1, width));
    const canvasW = Math.max(2, Math.round(width * scale));
    const canvasH = Math.max(2, Math.round(height * scale));
    let snapshot: { canvas: unknown; width: number; height: number } | null = null;
    try {
      const canvas = document.createElement("canvas");
      canvas.width = canvasW;
      canvas.height = canvasH;
      const g = canvas.getContext("2d");
      if (g) {
        g.setTransform(scale, 0, 0, scale, 0, 0);
        this.drawTextScene(
          g,
          scene,
          retiringState(state, scene),
          width,
          height,
          IDENTITY_FRAME,
          true,
        );
        // Contrast drop: pull the leaving composition toward the background.
        g.setTransform(1, 0, 0, 1, 0, 0);
        g.globalCompositeOperation = "source-atop";
        g.globalAlpha = 0.32;
        g.fillStyle = this.theme.background;
        g.fillRect(0, 0, canvasW, canvasH);
        snapshot = { canvas, width: canvasW, height: canvasH };
      }
    } catch {
      snapshot = null;
    }
    if (this.retiringSnapshots.size > 4) this.retiringSnapshots.clear();
    if (snapshot) this.retiringSnapshots.set(scene, snapshot);
    return snapshot;
  }

  // Sorting is stable per scene object; cache it so the draw loop allocates
  // nothing per frame.
  private sortedTextLayers(scene: SceneComposition): SceneLayer[] {
    const cached = this.layerOrder.get(scene);
    if (cached) return cached;
    const layers = scene.layers
      .filter(isTextLayer)
      .sort((a, b) => a.zIndex - b.zIndex);
    this.layerOrder.set(scene, layers);
    return layers;
  }

  private sortedWords(words: PlacedWord[]): PlacedWord[] {
    const cached = this.wordOrder.get(words);
    if (cached) return cached;
    const sorted = [...words].sort((a, b) => a.zIndex - b.zIndex);
    this.wordOrder.set(words, sorted);
    return sorted;
  }

  private glowSprite(
    radius: number,
    color: string,
  ): { canvas: unknown; size: number } | null {
    if (typeof document === "undefined" || typeof document.createElement !== "function") {
      return null;
    }
    const rounded = Math.round(radius / 8) * 8;
    if (!(rounded > 0)) return null;
    const key = `${rounded}|${color}`;
    const cached = this.glowSprites.get(key);
    if (cached) return cached;
    const size = Math.round(rounded * 2);
    const canvas = document.createElement("canvas");
    canvas.width = size;
    canvas.height = size;
    const g = canvas.getContext("2d");
    if (!g) return null;
    const gradient = g.createRadialGradient(
      size / 2,
      size / 2,
      0,
      size / 2,
      size / 2,
      size / 2,
    );
    gradient.addColorStop(0, this.hexToRgba(color, 0.5));
    gradient.addColorStop(0.45, this.hexToRgba(color, 0.16));
    gradient.addColorStop(1, "rgba(0,0,0,0)");
    g.fillStyle = gradient;
    g.fillRect(0, 0, size, size);
    const sprite = { canvas, size };
    if (this.glowSprites.size > 24) this.glowSprites.clear();
    this.glowSprites.set(key, sprite);
    return sprite;
  }

  // Build the foreground that is actually being drawn during a shot change.
  // The renderer and the light aim share this list so a carried word's
  // interpolated position, an outgoing word's fade, and an incoming word's
  // entrance cannot drift from the light target.
  private resolveTransitionWords(
    state: KineticRenderState,
    scene: SceneComposition,
    previous: SceneComposition,
    width: number,
    height: number,
  ): LightWord[] {
    const p = clamp01(scene.transition.progress);
    const ease = easeOutCubic(p);
    const frames = transitionFrames(
      scene.transition.kind as TransitionKind,
      scene.transition.progress,
      width,
      height,
    );
    const prevForeground =
      previous.layers.find((layer) => layer.kind === "foreground")?.words ?? [];
    const nextForeground =
      scene.layers.find((layer) => layer.kind === "foreground")?.words ?? [];
    const { matches, outgoingOnly, incomingOnly } = matchWords(
      prevForeground,
      nextForeground,
    );
    const words: LightWord[] = [];

    // Matched (carried) words interpolate from outgoing to incoming position,
    // preserving spatial continuity instead of teleporting.
    for (const { outgoing, incoming } of matches) {
      const carried: PlacedWord = {
        ...incoming,
        x: lerp(outgoing.x, incoming.x, ease),
        y: lerp(outgoing.y, incoming.y, ease),
        scale: lerp(outgoing.scale, incoming.scale, ease),
        rotate: lerp(outgoing.rotate, incoming.rotate, ease),
        opacity: incoming.opacity,
      };
      words.push({
        word: carried,
        wordState: wordStateFor(state, carried),
        visibility: incoming.opacity,
        revealEnabled: true,
      });
    }

    // Outgoing-only words exit: slide with the transition frame and fade out.
    for (const word of outgoingOnly) {
      const f = frames.outgoing;
      const exiting: PlacedWord = {
        ...word,
        x: word.x + f.translateX,
        y: word.y + f.translateY,
        scale: word.scale * f.scale,
        rotate: word.rotate + f.rotate,
        opacity: word.opacity * f.opacity * (1 - p),
      };
      words.push({
        word: exiting,
        wordState: undefined,
        visibility: exiting.opacity,
        revealEnabled: false,
      });
    }

    // Incoming-only words enter: slide with the transition frame and fade in.
    for (const word of incomingOnly) {
      const f = frames.incoming;
      const entering: PlacedWord = {
        ...word,
        x: word.x + f.translateX,
        y: word.y + f.translateY,
        scale: word.scale * f.scale,
        rotate: word.rotate + f.rotate,
        opacity: word.opacity * f.opacity * p,
      };
      words.push({
        word: entering,
        wordState: wordStateFor(state, entering),
        visibility: entering.opacity,
        revealEnabled: true,
      });
    }

    return words;
  }

  // KINETIC-08: aim at the visible phrase, not at the word being sung. The
  // original Kinetic light ignores the active word; KAY previously multiplied
  // it into both the centre and the weight, so every word change moved the
  // large background pool even though the composition was locked.
  //
  // Coordinates are projected per text layer with that layer's real parallax,
  // matching drawTextScene. The revealed word also rises by offsetY before it
  // is projected, so aim follows the glyphs actually on screen.
  private phraseLightTarget(
    state: KineticRenderState,
    scene: SceneComposition,
    width: number,
    height: number,
  ): { x: number; y: number } | null {
    const camera = cameraToTransform(state.camera);
    let sum = 0;
    let sx = 0;
    let sy = 0;

    for (const layer of this.sortedTextLayers(scene)) {
      const factor = clamp01(layer.cameraParallax);
      const zoom = 1 + (camera.scale - 1) * factor;
      const rotate = (camera.rotate * factor * Math.PI) / 180;
      const cos = Math.cos(rotate);
      const sin = Math.sin(rotate);
      const opacity = clamp01(layer.opacity);

      for (const word of layer.words) {
        const ws = wordStateFor(state, word);
        const reveal = ws ? ws.reveal : 1;
        const focal = word.role === "display" || word.role === "accent";
        const weight =
          (focal ? 1.6 : 0.55) * (0.15 + reveal) * word.opacity * opacity;
        if (!(weight > 0)) continue;

        const centerX = wordCenterX(word, reveal, 0);
        const centerY =
          word.y + (1 - reveal) * word.fontSize * WORD_REVEAL_RISE_EM;
        // Rotate the glyph centre around the word anchor exactly as drawWord
        // does after its translate(word.x, word.y + offsetY) and rotate().
        const wordRotate = (word.rotate * Math.PI) / 180;
        const glyphDx = centerX - word.x;
        const gx = word.x + glyphDx * Math.cos(wordRotate);
        const gy = centerY + glyphDx * Math.sin(wordRotate);

        const dx = gx - width / 2;
        const dy = gy - height / 2;
        const px =
          width / 2 + camera.translateX * factor +
          (dx * cos - dy * sin) * zoom;
        const py =
          height / 2 + camera.translateY * factor +
          (dx * sin + dy * cos) * zoom;

        sum += weight;
        sx += px * weight;
        sy += py * weight;
      }
    }

    if (!(sum > 0)) return null;
    return {
      x: sx / sum / Math.max(1, width),
      y: sy / sum / Math.max(1, height),
    };
  }

  // Ambient light aim: a stable target for the phrase plus a separate
  // transition interpolation. The low-pass filter below still supplies the
  // long, smooth movement; KINETIC-08 only removes the steps that made the
  // filter's velocity jump.
  private updateLightAim(
    state: KineticRenderState,
    width: number,
    height: number,
    elapsedMs: number,
  ): void {
    const scene = state.scene;
    if (!scene) return;
    const phrase = this.phraseLightTarget(state, scene, width, height);
    const targetPhraseX = phrase ? phrase.x : this.lightTargetX;
    const targetPhraseY = phrase ? phrase.y : this.lightTargetY;
    let targetX = targetPhraseX;
    let targetY = targetPhraseY;

    const previous = state.previousScene;
    const transition = scene.transition;
    const activeTransition =
      previous !== null &&
      previous !== undefined &&
      transition.kind !== "none" &&
      transition.progress < 1;

    if (activeTransition && previous) {
      let aim = this.aimTransition;
      if (
        !aim ||
        aim.scene !== scene ||
        aim.previous !== previous
      ) {
        // Freeze the old target for the whole shot change. If another
        // transition interrupts this one, start from the current aim target so
        // the light never jumps back.
        aim = {
          scene,
          previous,
          fromX: this.lightInitialised ? this.lightTargetX : targetPhraseX,
          fromY: this.lightInitialised ? this.lightTargetY : targetPhraseY,
        };
        this.aimTransition = aim;
      }
      // Smoothstep rather than easeOutCubic: both ends have zero slope, so the
      // light target neither starts with a velocity step at entry nor stops
      // against one at exit.
      const p = clamp01(transition.progress);
      const amount = p * p * (3 - 2 * p);
      targetX = lerp(aim.fromX, targetPhraseX, amount);
      targetY = lerp(aim.fromY, targetPhraseY, amount);
    } else {
      this.aimTransition = null;
    }

    this.lightTargetX = targetX;
    this.lightTargetY = targetY;
    if (!this.lightInitialised) {
      this.lightX = targetX;
      this.lightY = targetY;
      this.lightInitialised = true;
      this.lastLightAtMs = elapsedMs;
      return;
    }
    const dt = Math.min(0.25, Math.max(0, (elapsedMs - this.lastLightAtMs) / 1000));
    this.lastLightAtMs = elapsedMs;
    const alpha = 1 - Math.exp(-dt / LIGHT_FOLLOW_TAU_SEC);
    this.lightX += (targetX - this.lightX) * alpha;
    this.lightY += (targetY - this.lightY) * alpha;
  }

  // A soft shadow pool behind the phrase raises text contrast without touching
  // the palette: darker core, fully transparent edge.
  private drawPhraseShadow(
    ctx: CanvasRenderingContext2D,
    width: number,
    height: number,
    strength: number,
  ): void {
    if (strength <= 0.01) return;
    const cx = this.lightX * width;
    const cy = this.lightY * height;
    const radius = Math.max(width, height) * 0.52;
    const shadowCore = this.theme.phraseShadowCore ?? "rgba(0,0,0,0.30)";
    const shadowMid = this.theme.phraseShadowMid ?? "rgba(0,0,0,0.12)";
    const key = `phrase-shadow|${width}|${height}|${shadowCore}|${shadowMid}`;
    let gradient = this.gradientCache.get(key);
    if (!gradient) {
      // K2.8.5: the gradient is cached in origin-relative space and moved with
      // translate() below. Previously its focal point was baked in at the first
      // frame, so the shadow stayed pinned while the ambient light followed the
      // phrase. The cache key no longer needs cx/cy and the gradient is still
      // built once per size/color combination instead of once per frame.
      gradient = ctx.createRadialGradient(0, 0, 0, 0, 0, radius);
      gradient.addColorStop(0, shadowCore);
      gradient.addColorStop(0.55, shadowMid);
      gradient.addColorStop(1, "rgba(0,0,0,0)");
      this.cacheGradient(key, gradient, width, height);
    }
    ctx.save();
    ctx.globalAlpha = clamp01(strength);
    ctx.translate(cx, cy);
    ctx.fillStyle = gradient;
    ctx.fillRect(-cx, -cy, width, height);
    ctx.restore();
  }

  private applyCamera(
    ctx: CanvasRenderingContext2D,
    camera: KineticRenderState["camera"],
    width: number,
    height: number,
    parallax: number,
  ): void {
    const transform = cameraToTransform(camera);
    const factor = clamp01(parallax);
    const zoom = 1 + (transform.scale - 1) * factor;
    const rotate = (transform.rotate * factor * Math.PI) / 180;
    ctx.translate(
      width / 2 + transform.translateX * factor,
      height / 2 + transform.translateY * factor,
    );
    ctx.rotate(rotate);
    ctx.scale(zoom, zoom);
    ctx.translate(-width / 2, -height / 2);
  }

  private applyTransitionFrame(
    ctx: CanvasRenderingContext2D,
    frame: DrawFrame,
    width: number,
    height: number,
  ): void {
    ctx.translate(
      width / 2 + frame.translateX,
      height / 2 + frame.translateY,
    );
    ctx.rotate((frame.rotate * Math.PI) / 180);
    ctx.scale(frame.scale, frame.scale);
    ctx.translate(-width / 2, -height / 2);
  }

  private cacheGradient(
    key: string,
    gradient: CanvasGradient,
    width: number,
    height: number,
  ): void {
    const size = `${width}|${height}`;
    if (size !== this.gradientSize) {
      this.gradientCache.clear();
      this.gradientSize = size;
    }
    this.gradientCache.set(key, gradient);
    if (this.gradientCache.size > 28) {
      this.gradientCache.clear();
    }
  }

  private hexToRgba(hex: string, alpha: number): string {
    const normalized = hex.trim();
    const match = /^#([0-9a-f]{6})$/i.exec(normalized);
    if (!match) {
      const accent = /^#([0-9a-f]{6})$/i.exec(this.theme.accent.trim());
      if (accent) {
        const value = accent[1];
        const r = parseInt(value.slice(0, 2), 16);
        const g = parseInt(value.slice(2, 4), 16);
        const b = parseInt(value.slice(4, 6), 16);
        return `rgba(${r},${g},${b},${clamp01(alpha)})`;
      }
      return `rgba(0,0,0,${clamp01(alpha)})`;
    }
    const value = match[1];
    const r = parseInt(value.slice(0, 2), 16);
    const g = parseInt(value.slice(2, 4), 16);
    const b = parseInt(value.slice(4, 6), 16);
    return `rgba(${r},${g},${b},${clamp01(alpha)})`;
  }

  private drawEmpty(
    ctx: CanvasRenderingContext2D,
    state: KineticRenderState,
    width: number,
    height: number,
  ): void {
    const label = state.track.trackName || state.track.artistName;
    if (!label) return;
    const style = resolveTypeStyle("label", this.theme);
    ctx.save();
    ctx.globalAlpha = state.motionClock.reducedMotion ? 0.5 : 0.34;
    ctx.fillStyle = this.theme.mutedText;
    ctx.font = `600 14px ${style.family}`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(label, width / 2, height / 2);
    ctx.restore();
  }
}
