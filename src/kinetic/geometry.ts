// Deterministic 2D geometry for KINETIC K2.4.
// All text units carry measured bounds. Collision checks use oriented boxes
// (OBB) so rotated display type is checked correctly. No Canvas dependency.

import type { CameraState } from "./camera.ts";
import type { PlacedWord } from "./kinetic-types.ts";

export interface Point {
  x: number;
  y: number;
}

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface Obb {
  cx: number;
  cy: number;
  halfWidth: number;
  halfHeight: number;
  rotation: number; // radians
}

export interface ObbProjection {
  min: number;
  max: number;
}

export function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

export function clamp01(value: number): number {
  return clamp(value, 0, 1);
}

export function rectFromPoints(
  left: number,
  top: number,
  right: number,
  bottom: number,
): Rect {
  return {
    x: Math.min(left, right),
    y: Math.min(top, bottom),
    width: Math.max(0, Math.abs(right - left)),
    height: Math.max(0, Math.abs(bottom - top)),
  };
}

export function safeRect(width: number, height: number, inset?: number): Rect {
  const pad = inset ?? Math.max(14, Math.min(width, height) * 0.065);
  return {
    x: pad,
    y: pad,
    width: Math.max(1, width - pad * 2),
    height: Math.max(1, height - pad * 2),
  };
}

export function focalRect(width: number, height: number): Rect {
  return {
    x: width * 0.18,
    y: height * 0.14,
    width: width * 0.64,
    height: height * 0.72,
  };
}

export function obbFromCenter(
  cx: number,
  cy: number,
  width: number,
  height: number,
  rotationRadians: number,
): Obb {
  return {
    cx,
    cy,
    halfWidth: Math.max(0, width / 2),
    halfHeight: Math.max(0, height / 2),
    rotation: rotationRadians,
  };
}

export function wordTextWidth(word: PlacedWord): number {
  if (typeof word.textWidth === "number" && Number.isFinite(word.textWidth)) {
    return Math.max(0, word.textWidth);
  }
  return Math.max(0, word.fontSize * word.word.text.length * 0.58);
}

export function wordTextHeight(word: PlacedWord): number {
  if (typeof word.textHeight === "number" && Number.isFinite(word.textHeight)) {
    return Math.max(0, word.textHeight);
  }
  return Math.max(0, word.fontSize * 1.18);
}

export function wordAnchorOffset(word: PlacedWord, width: number): number {
  if (word.align === "left") {
    return width / 2;
  }
  if (word.align === "right") {
    return -width / 2;
  }
  return 0;
}

export function obbFromWord(word: PlacedWord): Obb {
  const width = wordTextWidth(word) * Math.max(0.01, word.scale);
  const height = wordTextHeight(word) * Math.max(0.01, word.scale);
  const offset = wordAnchorOffset(word, width);
  return {
    cx: word.x + offset,
    cy: word.y,
    halfWidth: Math.max(0, width / 2),
    halfHeight: Math.max(0, height / 2),
    rotation: (word.rotate * Math.PI) / 180,
  };
}

export function obbCorners(box: Obb): Point[] {
  const cos = Math.cos(box.rotation);
  const sin = Math.sin(box.rotation);
  const hw = box.halfWidth;
  const hh = box.halfHeight;
  return [
    {
      x: box.cx + cos * -hw - sin * -hh,
      y: box.cy + sin * -hw + cos * -hh,
    },
    {
      x: box.cx + cos * hw - sin * -hh,
      y: box.cy + sin * hw + cos * -hh,
    },
    {
      x: box.cx + cos * hw - sin * hh,
      y: box.cy + sin * hw + cos * hh,
    },
    {
      x: box.cx + cos * -hw - sin * hh,
      y: box.cy + sin * -hw + cos * hh,
    },
  ];
}

export function obbAxes(box: Obb): [Point, Point] {
  const cos = Math.cos(box.rotation);
  const sin = Math.sin(box.rotation);
  return [
    { x: cos, y: sin },
    { x: -sin, y: cos },
  ];
}

export function projectObb(box: Obb, axis: Point): ObbProjection {
  const corners = obbCorners(box);
  let min = Infinity;
  let max = -Infinity;
  for (const corner of corners) {
    const value = corner.x * axis.x + corner.y * axis.y;
    min = Math.min(min, value);
    max = Math.max(max, value);
  }
  return { min, max };
}

export function obbIntersects(a: Obb, b: Obb, epsilon = 0.5): boolean {
  if (a.halfWidth <= 0 || a.halfHeight <= 0 || b.halfWidth <= 0 || b.halfHeight <= 0) {
    return false;
  }
  const axes = [...obbAxes(a), ...obbAxes(b)];
  for (const axis of axes) {
    const pa = projectObb(a, axis);
    const pb = projectObb(b, axis);
    if (pa.max <= pb.min + epsilon || pb.max <= pa.min + epsilon) {
      return false;
    }
  }
  return true;
}

export function obbBounds(box: Obb): Rect {
  const corners = obbCorners(box);
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const corner of corners) {
    minX = Math.min(minX, corner.x);
    minY = Math.min(minY, corner.y);
    maxX = Math.max(maxX, corner.x);
    maxY = Math.max(maxY, corner.y);
  }
  return rectFromPoints(minX, minY, maxX, maxY);
}

export function rectIntersection(a: Rect, b: Rect): Rect {
  const left = Math.max(a.x, b.x);
  const top = Math.max(a.y, b.y);
  const right = Math.min(a.x + a.width, b.x + b.width);
  const bottom = Math.min(a.y + a.height, b.y + b.height);
  if (left >= right || top >= bottom) {
    return { x: left, y: top, width: 0, height: 0 };
  }
  return rectFromPoints(left, top, right, bottom);
}

export function rectArea(rect: Rect): number {
  return Math.max(0, rect.width) * Math.max(0, rect.height);
}

export function rectIntersectionArea(a: Rect, b: Rect): number {
  return rectArea(rectIntersection(a, b));
}

export function rectContainsRect(outer: Rect, inner: Rect, epsilon = 0.5): boolean {
  return (
    inner.x >= outer.x - epsilon &&
    inner.y >= outer.y - epsilon &&
    inner.x + inner.width <= outer.x + outer.width + epsilon &&
    inner.y + inner.height <= outer.y + outer.height + epsilon
  );
}

export function obbInsideRect(box: Obb, rect: Rect, epsilon = 0.5): boolean {
  return obbCorners(box).every(
    (corner) =>
      corner.x >= rect.x - epsilon &&
      corner.x <= rect.x + rect.width + epsilon &&
      corner.y >= rect.y - epsilon &&
      corner.y <= rect.y + rect.height + epsilon,
  );
}

export function obbVisibleFraction(
  box: Obb,
  viewportWidth: number,
  viewportHeight: number,
): number {
  return obbVisibleFractionInRect(box, {
    x: 0,
    y: 0,
    width: Math.max(0, viewportWidth),
    height: Math.max(0, viewportHeight),
  });
}

export function obbVisibleFractionInRect(box: Obb, rect: Rect): number {
  const bounds = obbBounds(box);
  const total = rectArea(bounds);
  if (total <= 0) {
    return 0;
  }
  const visible = rectIntersectionArea(bounds, rect);
  return clamp01(visible / total);
}

export function applyCameraToObb(
  box: Obb,
  camera: CameraState,
  viewportWidth: number,
  viewportHeight: number,
  parallax = 1,
): Obb {
  const factor = clamp01(parallax);
  const zoom = 1 + (camera.zoom - 1) * factor;
  const rotate = ((camera.rotate * factor) * Math.PI) / 180;
  const offsetX = camera.x * factor;
  const offsetY = camera.y * factor;
  const dx = box.cx - viewportWidth / 2;
  const dy = box.cy - viewportHeight / 2;
  const cos = Math.cos(rotate);
  const sin = Math.sin(rotate);
  return {
    cx:
      viewportWidth / 2 +
      (dx * cos - dy * sin) * zoom +
      offsetX,
    cy:
      viewportHeight / 2 +
      (dx * sin + dy * cos) * zoom +
      offsetY,
    halfWidth: box.halfWidth * zoom,
    halfHeight: box.halfHeight * zoom,
    rotation: box.rotation + rotate,
  };
}

export function clampCameraForFocal(
  camera: CameraState,
  focal: Obb,
  viewportWidth: number,
  viewportHeight: number,
  minVisible = 0.58,
  panLimitX = viewportWidth * 0.08,
  panLimitY = viewportHeight * 0.06,
): CameraState {
  let zoom = clamp(camera.zoom, 0.97, 1.07);
  let rotate = clamp(camera.rotate, -2.5, 2.5);
  let x = clamp(camera.x, -panLimitX, panLimitX);
  let y = clamp(camera.y, -panLimitY, panLimitY);

  for (let attempt = 0; attempt < 14; attempt += 1) {
    const visible = obbVisibleFraction(
      applyCameraToObb(
        focal,
        { x, y, zoom, rotate },
        viewportWidth,
        viewportHeight,
        1,
      ),
      viewportWidth,
      viewportHeight,
    );
    if (visible >= minVisible) {
      return { x, y, zoom, rotate };
    }
    x *= 0.62;
    y *= 0.62;
    zoom = 1 + (zoom - 1) * 0.72;
    rotate *= 0.7;
  }

  return { x: 0, y: 0, zoom: 1, rotate: 0 };
}

export interface CompositionCameraClamp {
  focalMinVisible: number;
  focalRect: Rect;
  supportRect: Rect;
  panLimitX?: number;
  panLimitY?: number;
  epsilon?: number;
}

// Clamp a camera candidate so the focal unit honours its display policy and
// every essential support unit stays inside the safe viewport after the camera
// transform is applied. Falls back to identity, which is always valid when the
// pre-camera composition already passed containment checks.
export function clampCameraForComposition(
  camera: CameraState,
  focal: Obb,
  supportBoxes: Obb[],
  viewportWidth: number,
  viewportHeight: number,
  options: CompositionCameraClamp,
): CameraState {
  const epsilon = options.epsilon ?? 0.5;
  let zoom = clamp(camera.zoom, 0.97, 1.07);
  let rotate = clamp(camera.rotate, -2.5, 2.5);
  let x = clamp(camera.x, -(options.panLimitX ?? viewportWidth * 0.075), options.panLimitX ?? viewportWidth * 0.075);
  let y = clamp(camera.y, -(options.panLimitY ?? viewportHeight * 0.055), options.panLimitY ?? viewportHeight * 0.055);

  for (let attempt = 0; attempt < 18; attempt += 1) {
    const candidate: CameraState = { x, y, zoom, rotate };
    const focalBox = applyCameraToObb(
      focal,
      candidate,
      viewportWidth,
      viewportHeight,
      1,
    );
    const focalVisible = obbVisibleFractionInRect(focalBox, options.focalRect);
    const supportOk = supportBoxes.every((box) =>
      obbInsideRect(
        applyCameraToObb(box, candidate, viewportWidth, viewportHeight, 1),
        options.supportRect,
        epsilon,
      ),
    );
    if (focalVisible >= options.focalMinVisible - 1e-6 && supportOk) {
      return candidate;
    }
    x *= 0.62;
    y *= 0.62;
    zoom = 1 + (zoom - 1) * 0.72;
    rotate *= 0.7;
  }

  return { x: 0, y: 0, zoom: 1, rotate: 0 };
}

export function unionObbBounds(boxes: Obb[]): Rect {
  if (boxes.length === 0) {
    return { x: 0, y: 0, width: 0, height: 0 };
  }
  let left = Infinity;
  let top = Infinity;
  let right = -Infinity;
  let bottom = -Infinity;
  for (const box of boxes) {
    const bounds = obbBounds(box);
    left = Math.min(left, bounds.x);
    top = Math.min(top, bounds.y);
    right = Math.max(right, bounds.x + bounds.width);
    bottom = Math.max(bottom, bounds.y + bounds.height);
  }
  return rectFromPoints(left, top, right, bottom);
}
