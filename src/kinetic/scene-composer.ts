// SceneComposer for KINETIC K2.4.
// Pure, deterministic composition. A shot director selects a measured
// composition; this module turns it into atmosphere, depth, light and text
// layers. Neighboring lyric lines are never added automatically.

import type {
  KineticTheme,
  KineticViewSize,
} from "./kinetic-types.ts";
import type {
  ComposeInput,
  SceneComposition,
  SceneLayer,
  SceneRecipe,
  SceneStrategy,
} from "./scene-types.ts";
import { defaultCameraState } from "./camera.ts";
import { ShotDirector } from "./shot-director.ts";
import {
  LEGACY_SHOT_MAP,
  SHOT_IDS,
  type ShotId,
  type ShotPlan,
} from "./shot-types.ts";
import { obbFromCenter, safeRect } from "./geometry.ts";
import { buildSafeFallback, hashShotSeed } from "./shot-library.ts";
import { buildLineContext } from "./line-context.ts";

const MAX_CACHE_ENTRIES = 160;

function clampOpacity(value: number): number {
  return Math.min(1, Math.max(0, value));
}

function normalizeStrategy(strategy: SceneStrategy | string | undefined): ShotId | undefined {
  if (!strategy) return undefined;
  if (strategy in LEGACY_SHOT_MAP) {
    return LEGACY_SHOT_MAP[strategy];
  }
  return SHOT_IDS.includes(strategy as ShotId) ? (strategy as ShotId) : undefined;
}

function recipeFor(plan: ShotPlan): SceneRecipe {
  return {
    variant: plan.backdrop.variant,
    lightX: plan.backdrop.lightX,
    lightY: plan.backdrop.lightY,
    lightRadius: plan.backdrop.lightRadius,
    depth: plan.backdrop.depth,
    tint: plan.backdrop.tint,
  };
}

function emptyScene(
  theme: KineticTheme,
  viewSize: KineticViewSize,
): SceneComposition {
  const recipe: SceneRecipe = {
    variant: "EMPTY",
    lightX: 0.5,
    lightY: 0.42,
    lightRadius: 0.5,
    depth: 0.45,
    tint: theme.accent,
  };
  const layers: SceneLayer[] = [
    {
      kind: "atmosphere",
      zIndex: 0,
      opacity: 1,
      words: [],
      cameraParallax: 0,
      background: theme.background,
      recipe,
    },
    {
      kind: "depth",
      zIndex: 1,
      opacity: 1,
      words: [],
      cameraParallax: 0.18,
      recipe,
    },
    {
      kind: "light",
      zIndex: 2,
      opacity: 0.55,
      words: [],
      cameraParallax: 0.12,
      glow: theme.glow,
      recipe,
    },
  ];
  return {
    layers,
    camera: defaultCameraState(),
    cameraTarget: defaultCameraState(),
    cameraPlan: {
      behavior: "hold",
      target: defaultCameraState(),
      driftX: 0,
      driftY: 0,
    },
    background: theme.background,
    layoutId: "EMPTY",
    shotId: "EMPTY",
    focalBounds: obbFromCenter(viewSize.width / 2, viewSize.height / 2, 1, 1, 0),
    focalVisible: 1,
    focalPolicy: "CONTAIN",
    safeRect: safeRect(viewSize.width, viewSize.height),
    backdrop: null,
    transition: { kind: "none", progress: 1, durationMs: 0 },
    changedAt: Date.now(),
  };
}

export class SceneComposer {
  private readonly director = new ShotDirector();
  private cache = new Map<string, SceneComposition>();

  compose(input: ComposeInput): SceneComposition {
    const {
      track,
      activeLine,
      viewSize,
      theme,
      measureText,
      reducedMotion,
    } = input;

    if (!activeLine || activeLine.words.length === 0) {
      return emptyScene(theme, viewSize);
    }

    // Before the first real canvas measurement the controller reports 1x1.
    // Compose on a neutral layout viewport so the scene stays complete until
    // the actual size arrives, instead of rejecting every measured plan.
    const layoutViewSize =
      viewSize.width >= 16 && viewSize.height >= 16
        ? viewSize
        : { ...viewSize, width: 800, height: 600 };

    const forced = normalizeStrategy(input.strategy);
    const audio = input.audio;
    // K2.7a: audio energy is still forwarded to the shot director for future
    // non-geometric uses, but it is NOT part of the composition identity: the
    // cache key no longer contains an energy tier, so the same line can never
    // be re-laid-out by a change in loudness.
    const energy = audio
      ? Math.max(audio.low, audio.mid, audio.high, audio.rms)
      : 0;
    const key = [
      forced ?? "auto",
      input.previousShot ?? "none",
      track.trackId,
      activeLine.index,
      activeLine.text,
      Math.round(layoutViewSize.width),
      Math.round(layoutViewSize.height),
      viewSize.dpr,
      reducedMotion ? "reduced" : "motion",
      JSON.stringify(theme),
    ].join("|");

    const cached = this.cache.get(key);
    if (cached) {
      return cached;
    }

    // Line context is only needed when a composition is actually built, so it
    // is resolved after the cache lookup instead of on every call.
    const lineContext = buildLineContext(track).contexts.find(
      (c) => c.index === activeLine.index,
    );

    const buildInput = {
      line: activeLine,
      viewSize: layoutViewSize,
      measureText,
      labelText: track.artistName || "KAY / KINETIC",
      theme,
      reducedMotion,
    };
    let plan = this.director.direct({
      ...buildInput,
      trackId: track.trackId,
      energy,
      previousShot: input.previousShot ?? null,
      forcedShot: forced,
      lineContext,
    });
    if (!plan.valid) {
      plan = buildSafeFallback(
        buildInput,
        hashShotSeed(`${track.trackId}|${activeLine.index}|fallback|${layoutViewSize.width}`),
      );
    }
    if (!plan.valid) {
      return emptyScene(theme, viewSize);
    }

    const recipe = recipeFor(plan);
    const layers: SceneLayer[] = [
      {
        kind: "atmosphere",
        zIndex: 0,
        opacity: 1,
        words: [],
        cameraParallax: 0,
        background: theme.background,
        recipe,
      },
      {
        kind: "depth",
        zIndex: 1,
        opacity: 1,
        words: [],
        cameraParallax: 0.22,
        recipe,
      },
      {
        kind: "light",
        zIndex: 2,
        opacity: reducedMotion ? 0.34 : 0.58,
        words: [],
        cameraParallax: 0.14,
        glow: theme.glow,
        recipe,
      },
      {
        kind: "foreground",
        zIndex: 3,
        opacity: reducedMotion ? 0.92 : 1,
        words: plan.units.map((word) => ({
          ...word,
          opacity: clampOpacity(word.opacity),
          zIndex: word.zIndex + 10,
        })),
        cameraParallax: 1,
      },
    ];

    const composition: SceneComposition = {
      layers,
      camera: defaultCameraState(),
      cameraTarget: plan.camera.target,
      cameraPlan: plan.camera,
      background: theme.background,
      layoutId: plan.id,
      shotId: plan.id,
      focalBounds: plan.focalBounds,
      focalVisible: plan.focalVisible,
      focalPolicy: plan.focalPolicy,
      safeRect: plan.safeRect,
      backdrop: plan.backdrop,
      transition: { kind: "none", progress: 1, durationMs: 0 },
      changedAt: Date.now(),
    };

    this.cache.set(key, composition);
    this.evictOldest();
    return composition;
  }

  // Deterministic bounded eviction. A wholesale clear() could throw away the
  // entry the active line depends on and force a rebuild with different inputs,
  // so only the oldest entries are dropped and the newest ones are kept.
  private evictOldest(): void {
    while (this.cache.size > MAX_CACHE_ENTRIES) {
      const oldest = this.cache.keys().next();
      if (oldest.done === true) {
        return;
      }
      this.cache.delete(oldest.value);
    }
  }

  clear(): void {
    this.cache.clear();
  }
}
