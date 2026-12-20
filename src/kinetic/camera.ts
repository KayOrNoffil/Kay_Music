// Camera state for KINETIC K2.3.1.
// Plain data plus pure validation and transform helpers.
// The renderer applies transforms in a later milestone; this module does not
// depend on CanvasRenderingContext2D.

export interface CameraState {
  x: number;      // horizontal offset, px
  y: number;      // vertical offset, px
  zoom: number;   // scale factor
  rotate: number; // degrees
}

export interface CameraTransform {
  translateX: number;
  translateY: number;
  scale: number;
  rotate: number; // degrees, normalized to [-180, 180]
}

export const DEFAULT_ZOOM = 1;
export const MIN_ZOOM = 0.1;
export const MAX_ZOOM = 5;
export const MAX_ROTATE = 180;

export function defaultCameraState(): CameraState {
  return { x: 0, y: 0, zoom: DEFAULT_ZOOM, rotate: 0 };
}

function normalizeRotate(degrees: number): number {
  let r = ((degrees % 360) + 360) % 360;
  if (r >= MAX_ROTATE) {
    r -= 360;
  }
  return r; // [-180, 180)
}

export function clampCameraState(camera: Partial<CameraState>): CameraState {
  const base = defaultCameraState();
  const rawX = camera.x;
  const rawY = camera.y;
  const rawZoom = camera.zoom;
  const rawRotate = camera.rotate;
  const x =
    typeof rawX === "number" && Number.isFinite(rawX) ? rawX : base.x;
  const y =
    typeof rawY === "number" && Number.isFinite(rawY) ? rawY : base.y;
  const zoom =
    typeof rawZoom === "number" && Number.isFinite(rawZoom)
      ? Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, rawZoom))
      : base.zoom;
  const rotate =
    typeof rawRotate === "number" && Number.isFinite(rawRotate)
      ? normalizeRotate(rawRotate)
      : base.rotate;
  return { x, y, zoom, rotate };
}

export function cameraToTransform(camera: CameraState): CameraTransform {
  const clamped = clampCameraState(camera);
  return {
    translateX: clamped.x,
    translateY: clamped.y,
    scale: clamped.zoom,
    rotate: clamped.rotate,
  };
}
