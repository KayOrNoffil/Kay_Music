import assert from "node:assert/strict";
import { test } from "node:test";
import {
  TYPOGRAPHY_ROLES,
} from "../../src/kinetic/kinetic-types.ts";
import {
  resolveTypeStyle,
  typeScaleFor,
  roleZIndex,
  LABEL_FONT_FAMILY,
} from "../../src/kinetic/typography.ts";

const theme = {
  accent: "#a78bfa",
  background: "#07050d",
  surface: "#0d0819",
  text: "#f5f3ff",
  mutedText: "#ddd6fe",
  glow: "rgba(167,139,250,0.30)",
};

test("typography roles are fixed and complete", () => {
  assert.equal(TYPOGRAPHY_ROLES.length, 6);
  assert.ok(TYPOGRAPHY_ROLES.includes("display"));
  assert.ok(TYPOGRAPHY_ROLES.includes("accent"));
  assert.ok(TYPOGRAPHY_ROLES.includes("support"));
  assert.ok(TYPOGRAPHY_ROLES.includes("whisper"));
  assert.ok(TYPOGRAPHY_ROLES.includes("label"));
  assert.ok(TYPOGRAPHY_ROLES.includes("echo"));
});

test("type scale respects viewport and keeps display large", () => {
  const scale = typeScaleFor(1440, 814);
  // Bounds follow the documented scale of K2.8.2 (support raised for
  // readability) and K2.8.4 (dense-phrase floor raised further).
  assert.ok(scale.display > 300 && scale.display <= 720);
  assert.ok(scale.support >= 25 && scale.support <= 64);
  assert.ok(scale.label >= 12 && scale.label <= 18);
  assert.ok(scale.whisper >= 20 && scale.whisper <= 42);
  assert.ok(scale.echo >= 84 && scale.echo <= 400);
  assert.ok(scale.display > scale.support);
  assert.ok(scale.support > scale.label);
});

test("resolveTypeStyle uses KAY role hierarchy", () => {
  const display = resolveTypeStyle("display", theme);
  assert.equal(display.role, "display");
  assert.equal(display.weight, 900);
  assert.equal(display.fill, theme.text);
  assert.equal(display.stroke, null);
  assert.equal(display.opacity, 1);
  assert.equal(display.uppercase, true);

  const accent = resolveTypeStyle("accent", theme);
  assert.equal(accent.fill, theme.accent);

  const support = resolveTypeStyle("support", theme);
  assert.equal(support.weight, 600);
  assert.equal(support.fill, theme.mutedText);
  assert.equal(support.opacity, 0.9);

  const whisper = resolveTypeStyle("whisper", theme);
  assert.equal(whisper.opacity, 0.58);
  assert.ok(whisper.letterSpacingEm > 0);
  assert.equal(whisper.uppercase, true);

  const label = resolveTypeStyle("label", theme);
  assert.equal(label.family, LABEL_FONT_FAMILY);
  assert.equal(label.weight, 600);
  assert.equal(label.opacity, 0.72);
  assert.equal(label.uppercase, true);

  const echo = resolveTypeStyle("echo", theme);
  assert.equal(echo.fill, null);
  assert.equal(echo.stroke, theme.text);
  assert.ok(echo.strokeWidthEm > 0);
  assert.equal(echo.uppercase, true);

  const unknown = resolveTypeStyle("not-a-role", theme);
  assert.equal(unknown.role, "support");
});

test("role z-index keeps focal above support and label", () => {
  assert.ok(roleZIndex("display") > roleZIndex("support"));
  assert.ok(roleZIndex("support") > roleZIndex("label"));
  assert.ok(roleZIndex("label") > roleZIndex("whisper"));
  assert.ok(roleZIndex("whisper") > roleZIndex("echo"));
});
