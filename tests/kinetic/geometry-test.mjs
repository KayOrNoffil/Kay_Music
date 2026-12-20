import assert from "node:assert/strict";
import { test } from "node:test";
import {
  obbFromWord,
  obbInsideRect,
  obbIntersects,
  obbVisibleFraction,
  safeRect,
  clampCameraForFocal,
} from "../../src/kinetic/geometry.ts";

const placedWord = (text, x, y, fontSize = 40, align = "center") => ({
  word: { text, indexInLine: 0, source: "synthetic" },
  x,
  y,
  fontSize,
  rotate: 0,
  scale: 1,
  opacity: 1,
  zIndex: 1,
  role: "display",
  align,
  textWidth: text.length * fontSize * 0.58,
  textHeight: fontSize * 1.18,
  fontFamily: "Inter",
  fontWeight: 900,
  letterSpacingEm: -0.025,
});

test("geometry identical boxes intersect, separated boxes do not", () => {
  const a = placedWord("hello", 400, 300);
  const b = placedWord("world", 400, 300);
  assert.ok(obbIntersects(obbFromWord(a), obbFromWord(b)));

  const c = placedWord("far", 700, 300);
  assert.ok(!obbIntersects(obbFromWord(a), obbFromWord(c)));
});

test("geometry rotated boxes are detected by OBB", () => {
  const a = placedWord("hello", 400, 300, 40, "center");
  const rotated = { ...placedWord("world", 410, 300, 40, "center"), rotate: 20 };
  assert.ok(obbIntersects(obbFromWord(a), obbFromWord(rotated)));

  const far = { ...placedWord("far", 900, 300, 40, "center"), rotate: 20 };
  assert.ok(!obbIntersects(obbFromWord(a), obbFromWord(far)));
});

test("geometry inside/outside safe rectangle", () => {
  const view = { width: 800, height: 600 };
  const safe = safeRect(view.width, view.height);
  const inside = placedWord("hello", 400, 300);
  assert.ok(obbInsideRect(obbFromWord(inside), safe));

  const outside = placedWord("hello", 10, 10, 40, "left");
  assert.ok(!obbInsideRect(obbFromWord(outside), safe));
});

test("geometry visible fraction is clamped and partial", () => {
  const full = placedWord("hello", 400, 300, 40, "center");
  assert.equal(obbVisibleFraction(obbFromWord(full), 800, 600), 1);

  const half = placedWord("hello", 75, 50, 40, "center");
  const fraction = obbVisibleFraction(obbFromWord(half), 100, 100);
  assert.ok(fraction > 0 && fraction < 1);

  const offscreen = placedWord("hello", 200, 200, 40, "center");
  assert.equal(obbVisibleFraction(obbFromWord(offscreen), 100, 100), 0);
});

test("safe rect has positive inset and bounds", () => {
  const safe = safeRect(800, 600);
  assert.ok(safe.x > 0 && safe.y > 0);
  assert.ok(safe.width < 800 && safe.height < 600);
  assert.ok(safe.x + safe.width <= 800);
  assert.ok(safe.y + safe.height <= 600);

  const custom = safeRect(800, 600, 50);
  assert.equal(custom.x, 50);
  assert.equal(custom.y, 50);
});

test("clampCameraForFocal returns bounded camera for centered focal", () => {
  const focal = obbFromWord(placedWord("hello", 400, 300, 40, "center"));
  const camera = clampCameraForFocal(
    { x: 0, y: 0, zoom: 1, rotate: 0 },
    focal,
    800,
    600,
  );
  assert.equal(camera.x, 0);
  assert.equal(camera.y, 0);
  assert.equal(camera.zoom, 1);
  assert.equal(camera.rotate, 0);

  const shifted = clampCameraForFocal(
    { x: 200, y: 100, zoom: 1.07, rotate: 5 },
    focal,
    800,
    600,
  );
  assert.ok(Math.abs(shifted.x) <= 800 * 0.08);
  assert.ok(Math.abs(shifted.y) <= 600 * 0.06);
  assert.ok(shifted.zoom >= 0.97 && shifted.zoom <= 1.07);
  assert.ok(shifted.rotate >= -2.5 && shifted.rotate <= 2.5);
});
