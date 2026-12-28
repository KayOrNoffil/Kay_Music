// KINETIC controller for K2.4.
// Composes the lyrics adapter, shot director, typography, collision-safe
// geometry, camera director, transition engine and audio-reactive state into
// KineticRenderState consumed by the existing Canvas 2D visualizer.
// Does not depend on LyricsStage, React JSX, or DOM elements.

import type { AudioFrame } from "../audio-contract.ts";
import type {
  KineticAudioState,
  KineticLine,
  KineticPlayback,
  KineticRenderState,
  KineticTheme,
  KineticTrack,
  KineticViewSize,
} from "./kinetic-types.ts";
import { DEFAULT_KINETIC_THEME } from "./kinetic-types.ts";
import { adaptLyricsForKinetic } from "./lyrics-adapter.ts";
import type { LyricTimeline } from "../lyrics/lyrics-timeline.ts";
import type { LineData } from "../lyrics/types.ts";
import type { LyricsDisplayState } from "../lyrics/lyrics-display.ts";
import { AudioReactiveState } from "./audio-reactive-state.ts";
import { MotionClock } from "./motion-clock.ts";
import { CameraDirector } from "./camera-director.ts";
import { SceneComposer } from "./scene-composer.ts";
import { obbFromWord, type Obb } from "./geometry.ts";
// KAY KINETIC-04 temporary DEV-only diagnostics (no-op unless enabled).
import { kineticDiag } from "./kinetic-diagnostics.ts";
import type {
  SceneComposition,
  SceneTransition,
  TransitionKind,
} from "./scene-types.ts";
import { SHOT_IDS, type ShotId } from "./shot-types.ts";
import {
  advanceTransitionProgress,
  selectTransition,
  type TransitionPlan,
} from "./transitions.ts";
import {
  buildWordTimeline,
  computeWordStates,
  summarizeWordFrame,
  type WordTimeline,
} from "./word-timeline.ts";

export type MeasureText = (
  text: string,
  fontSize: number,
  fontFamily: string,
) => { width: number; height: number };

interface TransitionRuntime extends TransitionPlan {
  progress: number;
}

function emptyTrack(): KineticTrack {
  return {
    trackId: "",
    trackName: "",
    artistName: "",
    albumName: "",
    source: "DEMO",
    syncMode: "EMPTY",
    hasRealWordSync: false,
    plain: "",
    lines: [],
    activeLineIndex: null,
    updatedAt: 0,
  };
}

function emptyPlayback(): KineticPlayback {
  return {
    source: "DEMO",
    playing: false,
    positionMs: 0,
    durationMs: null,
    error: null,
  };
}

function trackIdentity(track: KineticTrack): string {
  return [
    track.source,
    track.trackId,
    track.loadId ?? "",
    track.trackName,
    track.artistName,
    track.albumName,
    track.syncMode,
    track.lines.length,
    track.plain,
  ].join("|");
}

function clamp01(value: number): number {
  return Math.min(1, Math.max(0, value));
}

function energyOf(audio: KineticAudioState): number {
  return Math.min(1, Math.max(audio.low, audio.mid, audio.high, audio.rms));
}

export class KineticController {
  private readonly audio = new AudioReactiveState();
  private readonly clock = new MotionClock();
  private readonly scene = new SceneComposer();
  private readonly cameraDirector = new CameraDirector();

  private theme: KineticTheme = { ...DEFAULT_KINETIC_THEME };
  // Serialized theme for the composition lock key; recomputed only when the
  // theme changes instead of JSON.stringify-ing it 60 times per second.
  private themeKey = JSON.stringify(DEFAULT_KINETIC_THEME);
  // Support-word bounds depend only on the locked composition, not on time.
  private supportBoundsScene: SceneComposition | null = null;
  private supportBounds: Obb[] = [];
  private track: KineticTrack = emptyTrack();
  private playback: KineticPlayback = emptyPlayback();
  private viewSize: KineticViewSize = { width: 1, height: 1, dpr: 1 };
  private reducedMotion = false;
  private lastPositionMs = 0;
  // Authoritative audio clock (ms) from the latest AudioFrame. Used for the
  // word-level timeline of line-synced lyrics; null until the first frame.
  private audioPositionMs: number | null = null;
  // performance.now() of the last AudioFrame; used to interpolate between frames.
  private audioFrameAtMs: number | null = null;
  // Cached per-line word timeline: rebuilt only when the line changes.
  private wordTimelineKey = "";
  private wordTimeline: WordTimeline | null = null;
  // Last computed word frame, kept for diagnostics (getDebugState) only.
  private lastWordFrame: { activeIndex: number | null } | null = null;
  // Audio-clock liveness, sampled per AudioFrame (30 Hz).
  private audioClockMoving = false;
  private lastAudioClockValue: number | null = null;
  private stalledAudioFrames = 0;
  // Layered scene transition stack (K2.8). Holds at most two compositions that
  // are receding into the background. A composition enters the stack only when
  // a new line arrives while its own transition is still running (or inside a
  // short gap), so the ordinary transitions are never doubled.
  private retiring: {
    scene: SceneComposition;
    startedAtMs: number;
    durationMs: number;
    opacity: number;
  }[] = [];
  private lastLineChangeAtMs = -Infinity;
  private pendingReanchor = false;

  private identity = "";
  private lastActiveLineIndex: number | null = null;
  private lineChangedAt = 0;
  private lineAnimationStartMs = 0;
  private currentScene: SceneComposition | null = null;
  private outgoingScene: SceneComposition | null = null;
  // K2.7a composition lock. The composition of the active line is built once
  // and then reused verbatim for as long as the line, the viewport, the theme
  // and the motion preference stay the same. No live signal (audio energy in
  // particular) can rebuild, mirror or re-lay-out the visible text.
  private lockedScene: SceneComposition | null = null;
  private lockedKey = "";
  private activeShotId: ShotId | null = null;
  /** D8 — user-pinned scene; null means the Shot Director stays automatic. */
  private scenePin: ShotId | null = null;
  private selectionPreviousShot: ShotId | null = null;
  private pendingLineChange = false;
  private transition: TransitionRuntime | null = null;
  // KINETIC-04 (temporary, diag only): word-frame log rate limiting.
  private diagWordFrameSig: string | null = null;
  private diagWordFrameLastElapsed: number | null = null;

  /**
   * D3.2 — apply the active visual theme. Invalidates the locked composition
   * (theme is part of its key) so the next render state uses the new palette
   * without touching layout, timing or word-sync logic.
   */
  setTheme(theme: Partial<KineticTheme>): void {
    this.theme = { ...this.theme, ...theme };
    this.themeKey = JSON.stringify(this.theme);
    this.lockedScene = null;
    this.lockedKey = "";
    this.outgoingScene = null;
    this.retiring = [];
    this.transition = null;
  }

  getTheme(): KineticTheme {
    return { ...this.theme };
  }

  /**
   * D8 — pin a scene (existing ShotId) or return to automatic selection.
   * Only invalidates the locked composition; lyric timing, word sync and the
   * camera/transition engines stay untouched.
   */
  setScenePin(shot: ShotId | null): void {
    const next = shot !== null && SHOT_IDS.includes(shot) ? shot : null;
    if (next === this.scenePin) {
      return;
    }
    this.scenePin = next;
    this.lockedScene = null;
    this.lockedKey = "";
    this.transition = null;
    this.outgoingScene = null;
    this.retiring = [];
    this.selectionPreviousShot = null;
    this.pendingLineChange = false;
    this.activeShotId = next;
    this.cameraDirector.reset();
  }

  getScenePin(): ShotId | null {
    return this.scenePin;
  }

  getActiveScene(): ShotId | null {
    return this.activeShotId;
  }

  /** D8 — advance the manual scene pin through the authored shot list. */
  cycleScene(direction: 1 | -1 = 1): ShotId {
    const current = this.scenePin ?? this.activeShotId;
    let index = current ? SHOT_IDS.indexOf(current) : -1;
    if (index < 0) {
      index = direction >= 0 ? -1 : 0;
    }
    const step = direction >= 0 ? 1 : -1;
    const nextIndex = (index + step + SHOT_IDS.length) % SHOT_IDS.length;
    const next = SHOT_IDS[nextIndex];
    this.setScenePin(next);
    return next;
  }

  updateTrack(input: {
    source: "LIVE" | "DEMO";
    timeline: LyricTimeline;
    activeIndex: number;
    plainText: string;
    state: LyricsDisplayState;
    trackName: string;
    artistName: string;
    albumName: string;
    trackPath?: string | null;
    loadId?: number | null;
    durationMs?: number | null;
    demoLines?: readonly string[];
    demoTimedLines?: readonly LineData[];
    demoIndex?: number;
  }): void {
    const next = adaptLyricsForKinetic(input);
    const nextIdentity = trackIdentity(next);
    const newTrack = this.identity === "" || nextIdentity !== this.identity;
    const nextIndex = next.activeLineIndex;
    const lineChanged = !newTrack && this.lastActiveLineIndex !== nextIndex;

    if (newTrack) {
      kineticDiag.emit("track-update", {
        newTrack: true,
        identity: nextIdentity.slice(0, 80),
      });
      this.resetForTrack(next);
    } else if (lineChanged) {
      kineticDiag.emit("transition-killed", {
        reason: "line-change",
        transitionKindBefore: this.transition?.kind ?? "none",
        transitionProgressBefore: this.transition?.progress ?? 0,
      });
      this.outgoingScene = this.currentScene;
      this.selectionPreviousShot = this.activeShotId;
      const nowMs = this.clock.getState().nowMs;
      this.captureRetiringScene(nowMs);
      this.lastLineChangeAtMs = nowMs;
      this.pendingLineChange = true;
      this.transition = null;
      this.lineChangedAt = Date.now();
      this.lineAnimationStartMs = this.clock.getState().animationMs;
    }

    this.track = next;
    this.identity = nextIdentity;
    this.lastActiveLineIndex = nextIndex;
  }

  private resetForTrack(track: KineticTrack): void {
    kineticDiag.emit("reset", {
      reason: "track-update",
      animationMsBefore: this.clock.getState().animationMs,
      playing: this.playback.playing,
      after: "animationMs=0, transition=null, retiring=[], lineAnimStart=0",
    });
    this.track = track;
    this.clock.reset();
    this.audio.reset();
    this.audioPositionMs = null;
    this.audioFrameAtMs = null;
    this.wordTimelineKey = "";
    this.wordTimeline = null;
    this.cameraDirector.reset();
    this.currentScene = null;
    this.outgoingScene = null;
    this.lockedScene = null;
    this.lockedKey = "";
    this.activeShotId = null;
    this.selectionPreviousShot = null;
    this.pendingLineChange = false;
    this.transition = null;
    this.retiring = [];
    this.lastLineChangeAtMs = -Infinity;
    this.lastActiveLineIndex = track.activeLineIndex;
    this.lineChangedAt = Date.now();
    this.lineAnimationStartMs = this.clock.getState().animationMs;
  }

  // Explicit seek signal. Re-anchor the frame clock without destroying the
  // current shot or camera pose.
  seek(positionMs: number): void {
    kineticDiag.emit("reset", {
      reason: "seek",
      positionMs,
      lastPositionMsBefore: this.lastPositionMs,
      animationMsBefore: this.clock.getState().animationMs,
      transitionKindBefore: this.transition?.kind ?? null,
      after:
        "animationMs=0, lineAnimStart=-10000, reanchored, transition=null, retiring=[]",
    });
    this.lastPositionMs = positionMs;
    this.audioPositionMs = positionMs;
    this.audioFrameAtMs = null;
    this.clock.reset();
    this.lineAnimationStartMs = -10000;
    this.cameraDirector.reanchor();
    this.transition = null;
    this.outgoingScene = null;
    this.retiring = [];
    this.pendingReanchor = false;
  }

  updatePlayback(patch: Partial<KineticPlayback>): void {
    const wasPlaying = this.playback.playing;
    if (patch.playing !== undefined) {
      this.clock.setPlaying(patch.playing);
      if (patch.playing !== wasPlaying) {
        // Pause/resume must not extend the interpolation base from the old
        // audio frame; wait for the next frame after playback restarts.
        this.audioFrameAtMs = null;
      }
      if (patch.playing && !wasPlaying) {
        this.pendingReanchor = true;
        // Resume from a stable pose: no accumulated velocity jump.
        this.cameraDirector.reanchor();
        kineticDiag.emit("resume", {
          reanchored: true,
          transitionKind: this.transition?.kind ?? "none",
          lastPositionMs: this.lastPositionMs,
        });
      }
    }
    if (patch.positionMs !== undefined) {
      const diff = Math.abs(patch.positionMs - this.lastPositionMs);
      kineticDiag.emit("update-playback", {
        source: patch.source ?? null,
        playingBefore: this.playback.playing,
        positionMs: patch.positionMs,
        lastPositionMs: this.lastPositionMs,
        diff,
        animationMs: this.clock.getState().animationMs,
        transitionKind: this.transition?.kind ?? "none",
        transitionProgress: this.transition?.progress ?? 0,
        audioPositionMs: this.audioPositionMs,
        lineAnimationStartMs: this.lineAnimationStartMs,
      });
      if (diff > 1000) {
        this.clock.reset();
        this.lineAnimationStartMs = -10000;
        this.cameraDirector.reanchor();
        this.transition = null;
        this.outgoingScene = null;
        kineticDiag.emit("reset", {
          reason: "position-diff>1000",
          diff,
          positionFrom: this.lastPositionMs,
          positionTo: patch.positionMs,
          playing: this.playback.playing,
          after:
            "animationMs=0, lineAnimStart=-10000, reanchored, transition=null",
        });
      }
      this.lastPositionMs = patch.positionMs;
      // Status events use a slightly different clock than AudioFrames. While
      // frames are fresh they own the word clock, otherwise words jitter.
      const framesFresh =
        this.audioFrameAtMs !== null &&
        performance.now() - this.audioFrameAtMs < 250;
      if (!framesFresh || diff > 1000) {
        this.audioPositionMs = patch.positionMs;
        this.audioFrameAtMs = null;
      }
    }
    this.playback = { ...this.playback, ...patch };
  }

  updateAudio(frame: AudioFrame): void {
    this.audio.update(frame);
    // The audio frame timestamp is the same clock the lyrics timeline uses, so
    // word emphasis follows the vocal rather than the render loop.
    if (Number.isFinite(frame.timestampMs) && frame.timestampMs >= 0) {
      // Liveness: a clock that keeps reporting the same value is unusable for
      // word timing (see audioClockUsable).
      // Staleness is measured in audio frames, not wall time, so the result does
      // not depend on how often the render loop runs. Six identical timestamps
      // at the 30 Hz audio rate are 200 ms without progress.
      if (this.lastAudioClockValue === null || frame.timestampMs !== this.lastAudioClockValue) {
        if (!this.audioClockMoving) {
          kineticDiag.emit("clock-moving", {
            moving: true,
            timestampMs: frame.timestampMs,
            stalledAudioFrames: this.stalledAudioFrames,
          });
        }
        this.audioClockMoving = true;
        this.stalledAudioFrames = 0;
      } else if (this.stalledAudioFrames < 1000) {
        this.stalledAudioFrames += 1;
        if (this.stalledAudioFrames >= 6) {
          if (this.audioClockMoving) {
            kineticDiag.emit("clock-moving", {
              moving: false,
              timestampMs: frame.timestampMs,
              stalledAudioFrames: this.stalledAudioFrames,
            });
          }
          this.audioClockMoving = false;
        }
      }
      this.lastAudioClockValue = frame.timestampMs;
      this.audioPositionMs = frame.timestampMs;
      this.audioFrameAtMs = performance.now();
      this.lastPositionMs = frame.timestampMs;
    }
  }

  setViewSize(viewSize: KineticViewSize): void {
    const changed =
      Math.round(viewSize.width) !== Math.round(this.viewSize.width) ||
      Math.round(viewSize.height) !== Math.round(this.viewSize.height) ||
      viewSize.dpr !== this.viewSize.dpr;
    if (!changed) {
      return;
    }
    this.viewSize = {
      width: Math.max(1, viewSize.width),
      height: Math.max(1, viewSize.height),
      dpr: Math.max(1, viewSize.dpr),
    };
    this.cameraDirector.setViewport(this.viewSize.width, this.viewSize.height);
  }

  setReducedMotion(reducedMotion: boolean): void {
    this.reducedMotion = reducedMotion;
    this.clock.setReducedMotion(reducedMotion);
    this.cameraDirector.setReducedMotion(reducedMotion);
    if (reducedMotion) {
      this.transition = null;
      this.outgoingScene = null;
      this.retiring = [];
    }
  }

  // Advance the motion clock, camera, and transition, then return the current
  // frame. Called once per animation frame by the visualizer loop.
  tick(nowMs: number, measureText: MeasureText): KineticRenderState {
    if (this.pendingReanchor) {
      this.clock.reanchor(nowMs);
      this.pendingReanchor = false;
    }
    const motionClock = this.clock.tick(nowMs);
    const audio = this.audio.getState(motionClock.nowMs);
    const scene = this.ensureScene(measureText, audio);
    this.cameraDirector.setViewport(this.viewSize.width, this.viewSize.height);
    const supportBounds = this.supportBoundsFor(scene);
    this.cameraDirector.aim(
      scene.cameraPlan,
      scene.focalBounds,
      audio,
      motionClock.deltaSec,
      motionClock.playing,
      scene.focalPolicy,
      scene.safeRect,
      supportBounds,
    );
    this.advanceTransition(motionClock);
    this.advanceRetiring(motionClock.nowMs);
    return this.buildState(scene, motionClock, audio);
  }

  // Support-word bounds are derived once per locked composition and reused for
  // every frame of that line (previously filtered+mapped on every tick).
  private supportBoundsFor(scene: SceneComposition): Obb[] {
    if (this.supportBoundsScene === scene) {
      return this.supportBounds;
    }
    const foreground = scene.layers.find((layer) => layer.kind === "foreground");
    this.supportBoundsScene = scene;
    this.supportBounds = (foreground?.words ?? [])
      .filter(
        (word) =>
          word.role === "support" ||
          word.role === "whisper" ||
          word.role === "label",
      )
      .map((word) => obbFromWord(word));
    return this.supportBounds;
  }

  // Build a render state without advancing time. Used by event-driven updates
  // (audio frames, track changes) so render reads cannot double-tick.
  getRenderState(measureText: MeasureText): KineticRenderState {
    const audio = this.audio.getState();
    const scene = this.ensureScene(measureText, audio);
    return this.buildState(scene, this.clock.getState(), audio);
  }

  // Everything a composition legitimately depends on, and nothing else. The key
  // intentionally contains no audio state: a change in loudness must never
  // invalidate a composition that is already on screen (K2.7a P-1 fix).
  private compositionLockKey(activeLine: KineticLine | null): string {
    return [
      this.identity,
      activeLine ? activeLine.index : "none",
      activeLine ? activeLine.text : "",
      Math.round(this.viewSize.width),
      Math.round(this.viewSize.height),
      this.viewSize.dpr,
      this.reducedMotion ? "reduced" : "motion",
      this.scenePin ?? "auto",
      this.themeKey,
    ].join("|");
  }

  private ensureScene(
    measureText: MeasureText,
    audio: KineticAudioState = this.audio.getState(),
  ): SceneComposition {
    const activeLine =
      this.track.activeLineIndex != null
        ? this.track.lines[this.track.activeLineIndex]
        : null;

    const lockKey = this.compositionLockKey(activeLine);
    if (this.lockedScene !== null && this.lockedKey === lockKey) {
      // Locked composition: returned verbatim, so the visible layout, focal
      // word and mirroring cannot change while this line is on screen.
      this.pendingLineChange = false;
      this.currentScene = this.lockedScene;
      this.selectionPreviousShot = this.activeShotId;
      return this.lockedScene;
    }

    const composeScene = this.scene.compose({
      track: this.track,
      activeLine,
      previousLine:
        this.track.activeLineIndex != null && this.track.activeLineIndex > 0
          ? this.track.lines[this.track.activeLineIndex - 1]
          : null,
      nextLine:
        this.track.activeLineIndex != null &&
        this.track.activeLineIndex < this.track.lines.length - 1
          ? this.track.lines[this.track.activeLineIndex + 1]
          : null,
      viewSize: this.viewSize,
      theme: this.theme,
      audio,
      measureText,
      reducedMotion: this.reducedMotion,
      strategy:
        this.scenePin ??
        (!this.pendingLineChange && this.activeShotId
          ? this.activeShotId
          : undefined),
      previousShot: this.pendingLineChange
        ? this.selectionPreviousShot
        : this.activeShotId,
    });

    const oldShot = this.selectionPreviousShot;
    this.lockedScene = composeScene;
    this.lockedKey = lockKey;
    this.currentScene = composeScene;
    this.activeShotId =
      composeScene.shotId === "EMPTY" ? null : composeScene.shotId;

    if (this.pendingLineChange) {
      this.pendingLineChange = false;
      if (
        this.outgoingScene !== null &&
        oldShot !== null &&
        composeScene.shotId !== "EMPTY" &&
        this.clock.getState().playing &&
        !this.reducedMotion
      ) {
        const nextShot = composeScene.shotId;
        this.transition = {
          ...selectTransition(
            oldShot,
            nextShot,
            energyOf(audio),
          ),
          progress: 0,
        };
        kineticDiag.emit("transition-start", {
          kind: this.transition.kind,
          durationMs: this.transition.durationMs,
          oldShot,
          nextShot,
        });
      } else {
        kineticDiag.emit("transition-killed", {
          reason: "line-change-skipped-compose",
          outgoingSceneExisted: this.outgoingScene !== null,
          oldShotExisted: oldShot !== null,
          playing: this.clock.getState().playing,
          reducedMotion: this.reducedMotion,
        });
        this.transition = null;
        this.outgoingScene = null;
      }
      this.selectionPreviousShot = this.activeShotId;
    } else {
      this.selectionPreviousShot = this.activeShotId;
    }

    return composeScene;
  }

  // Snapshot the composition that is being replaced, but only when it is still
  // doing something visually useful: an interrupted transition, or a line that
  // has been on screen for a very short time. Otherwise the ordinary transition
  // owns the outgoing scene and a second copy would double the text.
  private captureRetiringScene(nowMs: number): void {
    if (this.reducedMotion) return;
    const scene = this.outgoingScene ?? this.currentScene;
    if (!scene || scene.shotId === "EMPTY") return;
    const interrupted =
      this.transition !== null &&
      this.transition.progress < 1 &&
      this.transition.progress > 0;
    // Screen time the outgoing line actually had. Short-lived lines were still
    // arriving when they were replaced, so they must recede instead of vanish.
    const shownForMs = nowMs - this.lastLineChangeAtMs;
    const justArrived = Number.isFinite(shownForMs) && shownForMs < 900;
    if (!interrupted && !justArrived) return;
    const now = nowMs;

    const progress =
      this.transition !== null ? clamp01(this.transition.progress) : 1;
    const capture: SceneComposition = {
      ...scene,
      camera: this.cameraDirector.getState(),
      transition: { kind: "none", progress: 1, durationMs: 0 },
    };
    this.retiring.push({
      scene: capture,
      startedAtMs: now,
      // A composition that was already half gone recedes faster; rapid line
      // changes therefore never stack slow, heavy backgrounds.
      durationMs: interrupted ? 520 : 760,
      opacity: 1 - 0.35 * progress,
    });
    while (this.retiring.length > 2) {
      this.retiring.shift();
    }
  }

  private advanceRetiring(nowMs: number): void {
    if (this.retiring.length === 0) return;
    const next: typeof this.retiring = [];
    for (const item of this.retiring) {
      const elapsed = Math.max(0, nowMs - item.startedAtMs);
      if (elapsed >= item.durationMs) continue;
      next.push({ ...item, opacity: item.opacity });
    }
    this.retiring = next;
  }

  private advanceTransition(motionClock: ReturnType<MotionClock["getState"]>): void {
    if (!this.transition) {
      return;
    }
    if (this.reducedMotion) {
      kineticDiag.emit("transition-killed", {
        reason: "reduced-motion",
        transitionKindBefore: this.transition.kind,
        progress: this.transition.progress,
      });
      this.transition = null;
      this.outgoingScene = null;
      return;
    }
    this.transition.progress = advanceTransitionProgress(
      this.transition.progress,
      motionClock.deltaSec,
      this.transition.durationMs,
      motionClock.playing,
      motionClock.reducedMotion,
    );
    if (this.transition.progress >= 1) {
      kineticDiag.emit("transition-complete", {
        kind: this.transition.kind,
      });
      this.transition = null;
      this.outgoingScene = null;
    }
  }

  private buildState(
    scene: SceneComposition,
    motionClock: ReturnType<MotionClock["getState"]>,
    audio: KineticAudioState,
  ): KineticRenderState {
    const transition: SceneTransition = this.transition
      ? {
          kind: this.transition.kind as TransitionKind,
          progress: this.transition.progress,
          durationMs: this.transition.durationMs,
        }
      : { kind: "none", progress: 1, durationMs: 0 };

    const renderedScene: SceneComposition = {
      ...scene,
      camera: this.cameraDirector.getState(),
      transition,
    };
    const foregroundWords =
      renderedScene.layers.find((layer) => layer.kind === "foreground")?.words ?? [];

    const activeLine =
      this.track.activeLineIndex != null
        ? this.track.lines[this.track.activeLineIndex] ?? null
        : null;
    const wordFrame = this.resolveWordFrame(activeLine, motionClock);

    return {
      track: this.track,
      playback: this.playback,
      audio,
      activeLine:
        this.track.activeLineIndex != null
          ? this.track.lines[this.track.activeLineIndex] ?? null
          : null,
      placedWords: foregroundWords,
      layoutId: renderedScene.layoutId,
      changedAt: renderedScene.changedAt,
      camera: this.cameraDirector.getState(),
      motionClock,
      motionPreset: renderedScene.shotId === "EMPTY" ? null : renderedScene.shotId,
      scene: renderedScene,
      previousScene: this.transition ? this.outgoingScene : null,
      lineChangedAt: this.lineChangedAt,
      lineAgeMs: Math.max(0, motionClock.animationMs - this.lineAnimationStartMs),
      wordTimeline: wordFrame.timeline,
      wordStates: wordFrame.states,
      activeWordIndex: wordFrame.activeIndex,
      retiringScenes: this.retiringSceneViews(),
    };
  }

  // Line-relative word timeline + bounded per-word states. The timeline is
  // cached per line (it only depends on the text and the line start), while the
  // states are cheap 0..1 factors recomputed from the current time.
  private resolveWordFrame(
    activeLine: KineticLine | null,
    motionClock: ReturnType<MotionClock["getState"]>,
  ): { timeline: WordTimeline | null; states: KineticRenderState["wordStates"]; activeIndex: number | null } {
    if (!activeLine || activeLine.words.length === 0) {
      return { timeline: null, states: [], activeIndex: null };
    }

    const lineStartAbs =
      typeof activeLine.startMs === "number" && Number.isFinite(activeLine.startMs)
        ? activeLine.startMs
        : null;
    const nextLine =
      this.track.activeLineIndex != null
        ? this.track.lines[this.track.activeLineIndex + 1] ?? null
        : null;
    const lineEndAbs =
      typeof activeLine.endMs === "number" && Number.isFinite(activeLine.endMs)
        ? activeLine.endMs
        : nextLine && typeof nextLine.startMs === "number"
          ? nextLine.startMs
          : null;

    const key = [
      this.track.trackId,
      activeLine.index,
      activeLine.text,
      activeLine.words.length,
      lineStartAbs ?? "none",
      lineEndAbs ?? "none",
      activeLine.words[0]?.source ?? "none",
    ].join("|");
    if (this.wordTimelineKey !== key || this.wordTimeline === null) {
      this.wordTimeline = buildWordTimeline(
        activeLine,
        lineStartAbs ?? 0,
        lineEndAbs,
      );
      this.wordTimelineKey = key;
    }

    // Prefer the audio clock: it is the same timebase as the lyric timeline, so
    // a word starts exactly when the vocal starts it. It is used only while it
    // can actually time this line (present, inside the line's window, moving);
    // a missing or stalled clock falls back to the line-relative motion clock
    // so words never freeze.
    const audioDriven = this.audioClockUsable(lineStartAbs, lineEndAbs);
    const elapsedMs = Math.max(
      0,
      audioDriven
        ? this.smoothAudioPositionMs() - (lineStartAbs as number)
        : motionClock.animationMs - this.lineAnimationStartMs,
    );

    const states = computeWordStates(this.wordTimeline, elapsedMs, {
      reducedMotion: this.reducedMotion,
    });
    const frame = summarizeWordFrame(this.wordTimeline, states, elapsedMs);
    this.lastWordFrame = { activeIndex: frame.activeIndex };
    this.diagResolveWordFrame(
      activeLine,
      motionClock,
      audioDriven,
      lineStartAbs,
      lineEndAbs,
      elapsedMs,
      frame.activeIndex,
    );
    return {
      timeline: this.wordTimeline,
      states,
      activeIndex: frame.activeIndex,
    };
  }

  // KAY KINETIC-04 (temporary, diag only): rate-limited word-frame logging.
  // Logs on source switch, word change, ~50ms-relevant elapsed change or any
  // jump >= 220ms — i.e. exactly the evidence D3 needs.
  private diagResolveWordFrame(
    activeLine: KineticLine,
    motionClock: ReturnType<MotionClock["getState"]>,
    audioDriven: boolean,
    lineStartAbs: number | null,
    lineEndAbs: number | null,
    elapsedMs: number,
    activeIndex: number | null,
  ): void {
    if (!kineticDiag.isEnabled()) {
      return;
    }
    const sig = [
      audioDriven ? "audio" : "motion",
      activeLine.index,
      activeIndex,
      Math.round(elapsedMs / 50),
    ].join("|");
    const deltaVsPrev =
      this.diagWordFrameLastElapsed === null
        ? 0
        : elapsedMs - this.diagWordFrameLastElapsed;
    if (sig !== this.diagWordFrameSig || Math.abs(deltaVsPrev) >= 220) {
      kineticDiag.emit("word-frame", {
        clockSource: audioDriven ? "audio" : "motion",
        audioClockUsable: audioDriven,
        audioPositionMs: this.audioPositionMs,
        animationMs: motionClock.animationMs,
        lineAnimationStartMs: this.lineAnimationStartMs,
        lineStartAbs,
        lineEndAbs,
        elapsedAudioBase:
          lineStartAbs !== null && this.audioPositionMs !== null
            ? this.audioPositionMs - lineStartAbs
            : null,
        elapsedMotionBase: motionClock.animationMs - this.lineAnimationStartMs,
        elapsedUsed: elapsedMs,
        elapsedDeltaVsPrev: deltaVsPrev,
        activeWordIndex: activeIndex,
        playing: this.playback.playing,
        audioClockMoving: this.audioClockMoving,
        line: activeLine.index,
      });
      this.diagWordFrameSig = sig;
    }
    this.diagWordFrameLastElapsed = elapsedMs;
  }

  // AudioFrames arrive at about 30 Hz; advance the position on every rendered
  // frame. Capped so a stalled source cannot run ahead.
  private smoothAudioPositionMs(): number {
    const position = this.audioPositionMs as number;
    if (!this.playback.playing || this.audioFrameAtMs === null) return position;
    const sinceFrame = performance.now() - this.audioFrameAtMs;
    return position + Math.min(100, Math.max(0, sinceFrame));
  }

  /**
   * True when the audio clock can time this line.
   *
   * Four conditions, each of which fails on its own in practice:
   * 1. a position exists;
   * 2. it points inside this line (with a small tolerance for late line
   *    commits and seeks);
   * 3. a paused clock may stand still, a playing clock may not;
   * 4. a playing clock must still be advancing (see updateAudio). Without this
   *    a source that reports a constant timestamp freezes the active word on
   *    word 0 for the whole line.
   */
  private audioClockUsable(lineStartAbs: number | null, lineEndAbs: number | null): boolean {
    if (lineStartAbs === null) return false;
    const position = this.audioPositionMs;
    if (position === null) return false;
    const toleranceMs = 1500;
    if (position < lineStartAbs - toleranceMs) return false;
    if (lineEndAbs !== null && position > lineEndAbs + toleranceMs) return false;
    if (!this.playback.playing) return true;
    return this.audioClockMoving;
  }

  private retiringSceneViews(): KineticRenderState["retiringScenes"] {
    if (this.retiring.length === 0) return [];
    const now = this.clock.getState().nowMs;
    return this.retiring.map((item) => ({
      scene: item.scene,
      progress: clamp01((now - item.startedAtMs) / Math.max(1, item.durationMs)),
      opacity: item.opacity,
    }));
  }

  getDebugState(): {
    shotId: ShotId | "EMPTY" | null;
    transition: string;
    camera: ReturnType<CameraDirector["getState"]>;
    // K2.8.1: word-timing diagnostics. The mode is the single most useful
    // signal when "words do not follow the vocal": REAL means the source
    // supplied word timestamps, SEQUENTIAL means they were derived.
    wordMode: "REAL" | "SEQUENTIAL" | null;
    activeWord: string | null;
    activeWordIndex: number | null;
    audioClockMs: number | null;
  } {
    const timeline = this.wordTimeline;
    const line =
      this.track.activeLineIndex != null
        ? this.track.lines[this.track.activeLineIndex] ?? null
        : null;
    const modes = new Set((timeline?.timings ?? []).map((timing) => timing.source));
    const wordMode =
      timeline === null
        ? null
        : modes.has("real")
          ? "REAL"
          : "SEQUENTIAL";
    const activeIndex =
      this.lastWordFrame !== null ? this.lastWordFrame.activeIndex : null;
    return {
      shotId: this.currentScene?.shotId ?? null,
      transition: this.transition?.kind ?? "none",
      camera: this.cameraDirector.getState(),
      wordMode,
      activeWord:
        activeIndex !== null ? line?.words[activeIndex]?.text ?? null : null,
      activeWordIndex: activeIndex,
      audioClockMs: this.audioPositionMs,
    };
  }

  dispose(): void {
    this.audio.reset();
    this.scene.clear();
    this.cameraDirector.reset();
    this.currentScene = null;
    this.outgoingScene = null;
    this.lockedScene = null;
    this.lockedKey = "";
    this.transition = null;
    this.retiring = [];
  }
}
