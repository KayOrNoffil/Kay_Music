import assert from "node:assert/strict";
import { test } from "node:test";
import {
  clampCameraState,
  cameraToTransform,
  defaultCameraState,
} from "../../src/kinetic/camera.ts";

test("camera default state", () => {
  const c = defaultCameraState();
  assert.equal(c.x, 0);
  assert.equal(c.y, 0);
  assert.equal(c.zoom, 1);
  assert.equal(c.rotate, 0);
});

test("camera state values are finite", () => {
  const c = defaultCameraState();
  assert.ok(Number.isFinite(c.x));
  assert.ok(Number.isFinite(c.y));
  assert.ok(Number.isFinite(c.zoom));
  assert.ok(Number.isFinite(c.rotate));
});

test("camera zoom bounds", () => {
  const low = clampCameraState({ zoom: 0.01 });
  assert.equal(low.zoom, 0.1);

  const high = clampCameraState({ zoom: 100 });
  assert.equal(high.zoom, 5);

  const mid = clampCameraState({ zoom: 1.5 });
  assert.equal(mid.zoom, 1.5);
});

test("camera position bounds fall back to zero when not finite", () => {
  const badX = clampCameraState({ x: NaN });
  assert.equal(badX.x, 0);
  assert.ok(Number.isFinite(badX.x));

  const badY = clampCameraState({ y: Infinity });
  assert.equal(badY.y, 0);
  assert.ok(Number.isFinite(badY.y));
});

test("camera rotation bounds are normalized to [-180, 180]", () => {
  const r1 = clampCameraState({ rotate: 450 }); // 90
  assert.equal(r1.rotate, 90);

  const r2 = clampCameraState({ rotate: -450 }); // -90
  assert.equal(r2.rotate, -90);

  const r3 = clampCameraState({ rotate: 270 }); // -90
  assert.equal(r3.rotate, -90);

  const r4 = clampCameraState({ rotate: 180 });
  assert.equal(r4.rotate, -180);

  const r5 = clampCameraState({ rotate: -180 });
  assert.equal(r5.rotate, -180);

  const bad = clampCameraState({ rotate: NaN });
  assert.equal(bad.rotate, 0);
});

test("camera transform output is deterministic", () => {
  const camera = { x: 10, y: 20, zoom: 1.5, rotate: 30 };
  const t1 = cameraToTransform(camera);
  const t2 = cameraToTransform(camera);
  assert.deepEqual(t1, t2);
  assert.deepEqual(t1, {
    translateX: 10,
    translateY: 20,
    scale: 1.5,
    rotate: 30,
  });
});

test("camera transform clamps out-of-range inputs", () => {
  const camera = { x: NaN, y: Infinity, zoom: 50, rotate: 900 };
  const t = cameraToTransform(camera);
  assert.equal(t.translateX, 0);
  assert.equal(t.translateY, 0);
  assert.equal(t.scale, 5);
  assert.equal(t.rotate, -180);
});

test("clampCameraState returns a fresh object each call", () => {
  const a = clampCameraState({ x: 5 });
  const b = clampCameraState({ x: 7 });
  assert.notStrictEqual(a, b);
  assert.equal(a.x, 5);
  assert.equal(b.x, 7);
});
