// Library virtualization: pure window math must keep every row reachable,
// clamp transient values and never produce out-of-range slices.
import assert from "node:assert/strict";
import { test } from "node:test";
import { computeVirtualWindow } from "../../src/ui/virtual-list.ts";

test("initial viewport renders enough rows to fill the list", () => {
  const w = computeVirtualWindow({
    scrollTop: 0,
    viewportHeight: 640,
    itemCount: 20000,
    rowHeight: 65,
    overscan: 4,
  });
  assert.equal(w.start, 0);
  assert.ok(w.end >= Math.ceil(640 / 65));
  assert.equal(w.topHeight, 0);
  assert.equal(
    w.bottomHeight,
    (20000 - w.end) * 65,
  );
});

test("scrolling to the middle keeps the window inside the list", () => {
  const w = computeVirtualWindow({
    scrollTop: 65 * 10000,
    viewportHeight: 650,
    itemCount: 20000,
    rowHeight: 65,
    overscan: 6,
  });
  assert.ok(w.start <= 10000);
  assert.ok(w.end > 10000);
  assert.equal(w.topHeight, w.start * 65);
  assert.equal(w.bottomHeight, (20000 - w.end) * 65);
  assert.ok(w.end <= 20000);
});

test("overscan never underflows or exceeds itemCount", () => {
  const w = computeVirtualWindow({
    scrollTop: 0,
    viewportHeight: 100,
    itemCount: 3,
    rowHeight: 65,
    overscan: 50,
  });
  assert.equal(w.start, 0);
  assert.equal(w.end, 3);
  assert.equal(w.bottomHeight, 0);
});

test("empty list and invalid inputs are safe", () => {
  assert.deepEqual(
    computeVirtualWindow({
      scrollTop: 100,
      viewportHeight: 600,
      itemCount: 0,
      rowHeight: 65,
    }),
    { start: 0, end: 0, topHeight: 0, bottomHeight: 0 },
  );
  const w = computeVirtualWindow({
    scrollTop: Number.NaN,
    viewportHeight: Number.NaN,
    itemCount: 10,
    rowHeight: 0,
  });
  assert.equal(w.start, 0);
  assert.ok(w.end <= 10);
  assert.ok(Number.isFinite(w.topHeight));
  assert.ok(Number.isFinite(w.bottomHeight));
});

test("a shrinking list cannot leave the window past the end", () => {
  const w = computeVirtualWindow({
    scrollTop: 65 * 500,
    viewportHeight: 640,
    itemCount: 40,
    rowHeight: 65,
    overscan: 4,
  });
  assert.ok(w.start <= 40);
  assert.ok(w.end <= 40);
  assert.equal(w.topHeight, w.start * 65);
});
