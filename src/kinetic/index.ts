// KINETIC module public surface for K2.2.

export type {
  KineticSource,
  KineticSyncMode,
  KineticWord,
  KineticLine,
  KineticTrack,
  KineticPlayback,
  KineticAudioState,
  KineticViewSize,
  KineticRenderInput,
  KineticRenderState,
  PlacedWord,
  KineticLayoutResult,
  KineticTheme,
  KineticLayoutId,
} from "./kinetic-types.ts";

export { KINETIC_LAYOUT_IDS, DEFAULT_KINETIC_THEME } from "./kinetic-types.ts";
export { adaptLyricsForKinetic, type AdaptLyricsInput } from "./lyrics-adapter.ts";
export { AudioReactiveState } from "./audio-reactive-state.ts";
export { WordLayoutEngine, splitTextToWidth } from "./word-layout-engine.ts";
export { KineticCanvasRenderer } from "./kinetic-canvas-renderer.ts";
export { KineticController } from "./kinetic-controller.ts";
export type { DisplayPolicy } from "./display-policy.ts";
export {
  DISPLAY_MIN_SIZE,
  FOCAL_BLEED_MIN_VISIBLE,
  FOCAL_BLEED_MAX_WIDTH_RATIO,
  FOCAL_CONTAIN_MIN_VISIBLE,
  FOCAL_CONTAIN_MAX_WIDTH_RATIO,
  LABEL_MIN_SIZE,
  SUPPORT_MIN_SIZE,
  SUPPORT_SAFE_INSET,
  focalMinVisibleFor,
  focalPolicyForShot,
  isFocalRole,
  isOptionalRole,
  isSupportRole,
  maxFocalWidthFor,
  minimumFontForRole,
} from "./display-policy.ts";
export type {
  CompositionIssue,
  CompositionIssueCode,
} from "./composition-validation.ts";
export {
  compositionIssueMessages,
  validateComposition,
} from "./composition-validation.ts";
