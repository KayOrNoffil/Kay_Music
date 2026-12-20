// D3.2 — Global theme integration tests: CSS -> visual palette adapter,
// KINETIC/Canvas theme-driven rendering, accent propagation and wiring.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import {
  buildVisualTheme,
  DEFAULT_CANVAS_THEME,
} from "../../src/ui/visual-theme.ts";
import {
  DEFAULT_KINETIC_THEME,
} from "../../src/kinetic/kinetic-types.ts";
import { resolveTypeStyle } from "../../src/kinetic/typography.ts";
import { shotBuildInputFor } from "../../src/kinetic/shot-director.ts";
import { buildShot } from "../../src/kinetic/shot-library.ts";
import { SHOT_IDS } from "../../src/kinetic/shot-types.ts";
import { KineticController } from "../../src/kinetic/kinetic-controller.ts";
import { KineticCanvasRenderer } from "../../src/kinetic/kinetic-canvas-renderer.ts";

const root = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../..",
);

function themeVarMaps() {
  const css = readFileSync(path.join(root, "src/styles/themes.css"), "utf8");
  const lightAt = css.indexOf('[data-theme="light"]');
  assert.ok(lightAt > 0);
  const darkCss = css.slice(0, lightAt);
  const lightCss = css.slice(lightAt);
  const parse = (text) => {
    const map = new Map();
    for (const match of text.matchAll(/(--[a-zA-Z0-9-]+)\s*:\s*([^;]+);/g)) {
      map.set(match[1].trim(), match[2].trim());
    }
    return map;
  };
  return { dark: parse(darkCss), light: parse(lightCss), css };
}

const measureText = (text, fontSize) => ({
  width: text.length * fontSize * 0.58,
  height: fontSize * 1.18,
});

const makeLine = (text = "WE ARE MADE OF LIGHT") => ({
  index: 0,
  text,
  words: text
    .split(/\s+/)
    .filter(Boolean)
    .map((t, i) => ({ text: t, indexInLine: i, source: "synthetic" })),
});

const lightTheme = buildVisualTheme((name) => {
  const { light } = themeVarMaps();
  return light.get(name) ?? "";
}).kinetic;

test("1. visual theme adapter reads both CSS themes and resolves nested var()", () => {
  const { dark, light } = themeVarMaps();
  const darkTheme = buildVisualTheme((name) => dark.get(name) ?? "");
  const lightTheme = buildVisualTheme((name) => light.get(name) ?? "");

  assert.equal(darkTheme.canvas.bgTop, "#07050d");
  assert.equal(darkTheme.canvas.bgBottom, "#040308");
  assert.equal(darkTheme.canvas.particle, "rgba(216, 204, 255, 0.8)");
  assert.equal(darkTheme.kinetic.background, "#07050d");
  assert.equal(darkTheme.kinetic.text, "#f5f3ff");
  assert.equal(darkTheme.kinetic.accent, "#a78bfa");
  assert.equal(darkTheme.kinetic.accentText, "#a78bfa");
  assert.equal(darkTheme.kinetic.lightComposite, "screen");
  assert.equal(darkTheme.kinetic.wordGlowScale, 1);

  // Light palette is an independent visual design, not an inversion/dimming.
  assert.equal(lightTheme.canvas.bgTop, "#fbf9ff");
  assert.equal(lightTheme.canvas.bgMid, "#f2eef9");
  assert.equal(lightTheme.canvas.bgBottom, "#e7e0f2");
  assert.ok(lightTheme.canvas.particle !== darkTheme.canvas.particle);
  assert.equal(lightTheme.kinetic.background, "#f4f0fa");
  assert.equal(lightTheme.kinetic.text, "#1b1628");
  assert.equal(lightTheme.kinetic.mutedText, "#443d57");
  assert.equal(lightTheme.kinetic.accent, "#7561af"); // resolved --color-accent-strong
  assert.equal(lightTheme.kinetic.accentText, "#7561af");
  assert.equal(lightTheme.kinetic.lightComposite, "source-over");
  assert.equal(lightTheme.kinetic.glowComposite, "source-over");
  assert.ok(lightTheme.kinetic.vignetteEdge !== darkTheme.kinetic.vignetteEdge);
  assert.ok(lightTheme.kinetic.phraseShadowCore !== darkTheme.kinetic.phraseShadowCore);
  assert.ok(lightTheme.kinetic.wordGlowScale < 1);
});

test("2. adapter follows dynamic accent tokens and safe fallbacks", () => {
  const { light } = themeVarMaps();
  const map = new Map(light);
  map.set("--color-accent", "#FB7185");
  map.set("--color-accent-strong", "#AD4E5C");
  map.set("--color-accent-shadow", "rgba(251, 113, 133, 0.18)");
  const theme = buildVisualTheme((name) => map.get(name) ?? "").kinetic;
  assert.equal(theme.accent, "#AD4E5C");
  assert.equal(theme.accentText, "#AD4E5C");
  assert.equal(theme.glow, "rgba(251, 113, 133, 0.18)");

  const fallback = buildVisualTheme(() => "");
  assert.deepEqual(fallback.canvas, DEFAULT_CANVAS_THEME);
  assert.equal(fallback.kinetic.background, DEFAULT_KINETIC_THEME.background);
});

test("3. typography accent/label roles use accentText with backward-compatible fallback", () => {
  const lightThemeWithText = { ...lightTheme, accentText: "#AD4E5C" };
  assert.equal(resolveTypeStyle("accent", lightThemeWithText).fill, "#AD4E5C");
  assert.equal(resolveTypeStyle("label", lightThemeWithText).fill, "#AD4E5C");
  const legacy = { ...DEFAULT_KINETIC_THEME, accent: "#123456" };
  delete legacy.accentText;
  assert.equal(resolveTypeStyle("accent", legacy).fill, "#123456");
  assert.equal(resolveTypeStyle("display", lightTheme).fill, lightTheme.text);
  assert.equal(resolveTypeStyle("support", lightTheme).fill, lightTheme.mutedText);
});

test("4. every KINETIC shot receives the light theme palette", () => {
  const view = { width: 1440, height: 900, dpr: 1 };
  const line = makeLine();
  for (const id of SHOT_IDS) {
    const input = shotBuildInputFor(
      line,
      view,
      measureText,
      "KAY / KINETIC",
      lightTheme,
      false,
    );
    const plan = buildShot(id, input, 7);
    assert.ok(plan.valid, `${id} must be valid in light theme`);
    assert.equal(plan.backdrop.tint, lightTheme.accent, `${id} backdrop tint`);
    assert.ok(plan.units.length > 0, `${id} units`);
    for (const unit of plan.units) {
      const allowed = new Set([
        lightTheme.text,
        lightTheme.accentText,
        lightTheme.accent,
        lightTheme.mutedText,
        null,
      ]);
      if (unit.fill !== undefined) {
        assert.ok(
          allowed.has(unit.fill),
          `${id} word fill ${unit.fill} must come from the light theme`,
        );
      }
      if (unit.stroke !== undefined && unit.stroke !== null) {
        assert.equal(unit.stroke, lightTheme.text, `${id} echo stroke`);
      }
    }
  }
});

test("5. controller setTheme invalidates composition and swaps KINETIC palette live", () => {
  const controller = new KineticController();
  controller.updateTrack({
    source: "LIVE",
    timeline: {
      kind: "timed",
      lines: [{ text: "WE ARE MADE OF LIGHT", startTime: 0, endTime: 5 }],
      plain: "WE ARE MADE OF LIGHT",
      hasWordSync: false,
    },
    activeIndex: 0,
    plainText: "WE ARE MADE OF LIGHT",
    state: "FOUND",
    trackName: "Test Song",
    artistName: "Test Artist",
    albumName: "Test Album",
  });
  controller.updatePlayback({ source: "LIVE", playing: true });
  const view = { width: 1200, height: 800, dpr: 1 };
  controller.setViewSize(view);

  const darkState = controller.getRenderState(measureText);
  assert.equal(darkState.scene?.background, "#07050d");
  assert.ok(
    darkState.placedWords.some((w) => w.fill === "#f5f3ff" || w.fill === "#a78bfa"),
  );

  controller.setTheme(lightTheme);
  const lightState = controller.getRenderState(measureText);
  assert.equal(lightState.scene?.background, lightTheme.background);
  assert.notEqual(lightState.scene?.background, darkState.scene?.background);
  const fills = lightState.placedWords.map((w) => w.fill);
  assert.ok(
    fills.some((f) => f === lightTheme.text || f === lightTheme.accentText),
    `light state fills: ${fills.join(", ")}`,
  );
  assert.ok(!fills.includes("#f5f3ff"), "stale dark text color must not remain");
  assert.equal(controller.getTheme().background, lightTheme.background);
});

test("6. KINETIC renderer uses light theme backdrop, gradients, vignette and blending", () => {
  const controller = new KineticController();
  controller.setTheme(lightTheme);
  controller.updateTrack({
    source: "LIVE",
    timeline: {
      kind: "timed",
      lines: [{ text: "WE ARE MADE OF LIGHT", startTime: 0, endTime: 5 }],
      plain: "WE ARE MADE OF LIGHT",
      hasWordSync: false,
    },
    activeIndex: 0,
    plainText: "WE ARE MADE OF LIGHT",
    state: "FOUND",
    trackName: "Test Song",
    artistName: "Test Artist",
    albumName: "Test Album",
  });
  controller.setViewSize({ width: 800, height: 600, dpr: 1 });
  const state = controller.getRenderState(measureText);

  const gradients = [];
  const compositeOps = [];
  const fills = [];
  const makeGradient = (type, args) => {
    const stops = [];
    const gradient = {
      type,
      args,
      stops,
      addColorStop(offset, color) {
        stops.push([offset, color]);
      },
    };
    gradients.push(gradient);
    return gradient;
  };
  const calls = [];
  let composite = "source-over";
  const ctx = {
    calls,
    gradients,
    compositeOps,
    fills,
    fillStyle: null,
    strokeStyle: null,
    font: null,
    letterSpacing: null,
    textAlign: null,
    textBaseline: null,
    lineWidth: 1,
    get globalAlpha() { return this._alpha; },
    set globalAlpha(v) { this._alpha = v; },
    get globalCompositeOperation() { return composite; },
    set globalCompositeOperation(v) { composite = v; compositeOps.push(v); },
    save: () => calls.push("save"),
    restore: () => calls.push("restore"),
    translate: () => {},
    scale: () => {},
    rotate: () => {},
    beginPath: () => {},
    arc: () => {},
    moveTo: () => {},
    lineTo: () => {},
    closePath: () => {},
    stroke: () => {},
    fill: () => {},
    fillRect: () => { fills.push(ctx.fillStyle); },
    clearRect: () => {},
    setTransform: () => {},
    measureText: (text) => ({ width: text.length * 8 }),
    fillText: () => {},
    strokeText: () => {},
    createLinearGradient: (...args) => makeGradient("linear", args),
    createRadialGradient: (...args) => makeGradient("radial", args),
  };

  const renderer = new KineticCanvasRenderer();
  renderer.setTheme(lightTheme);
  renderer.render(ctx, state, 800, 600, 500);

  const allStops = gradients.flatMap((g) => g.stops.map(([, c]) => c));
  assert.ok(allStops.includes(lightTheme.surface), "light atmosphere surface stop");
  assert.ok(allStops.includes(lightTheme.background), "light atmosphere background stop");
  assert.ok(allStops.includes(lightTheme.backgroundBottom), "light atmosphere bottom stop");
  assert.ok(allStops.includes(lightTheme.vignetteEdge), "light vignette edge");
  assert.ok(allStops.includes(lightTheme.phraseShadowCore), "light phrase shadow");
  assert.ok(fills.includes(lightTheme.background), "light base background fill");
  assert.ok(
    compositeOps.includes("source-over"),
    "light theme must not rely on additive screen glow",
  );
  assert.ok(!allStops.includes("#040308"), "dark hardcoded bottom must not leak");
});

test("7. CSS defines complete dark/light visual token sets and canvas is not dimmed", () => {
  const { dark, light, css } = themeVarMaps();
  const adapterSource = readFileSync(path.join(root, "src/ui/visual-theme.ts"), "utf8");
  const vars = new Set(
    [...adapterSource.matchAll(/--visual-[a-zA-Z0-9-]+/g)].map((m) => m[0]),
  );
  assert.ok(vars.size > 30);
  for (const name of vars) {
    assert.ok(dark.has(name), `dark theme missing ${name}`);
    assert.ok(light.has(name), `light theme missing ${name}`);
  }
  assert.match(css, /:root,\s*\[data-theme="dark"\]/);
  assert.match(light.get("--color-canvas-opacity") ?? "", /^1$/);
  assert.equal(dark.get("--color-canvas-opacity"), "1");
});

test("8. runtime wiring: App applies visual theme to Canvas/KINETIC on appearance change", () => {
  const app = readFileSync(path.join(root, "src/App.tsx"), "utf8");
  const visualizer = readFileSync(path.join(root, "src/visualizer.ts"), "utf8");
  const renderer = readFileSync(
    path.join(root, "src/kinetic/kinetic-canvas-renderer.ts"),
    "utf8",
  );
  assert.match(app, /readVisualThemeFromDocument\(\)/);
  assert.match(app, /new KayVisualizer\(canvas, \{\}, visualTheme\.canvas\)/);
  assert.match(app, /visualizer\.setTheme\(visualTheme\.canvas\)/);
  assert.match(app, /visualizer\.setKineticTheme\(visualTheme\.kinetic\)/);
  assert.match(app, /controller\.setTheme\(visualTheme\.kinetic\)/);
  assert.match(app, /\[appearance, measureText, viewSizeFromCanvas\]/);
  assert.doesNotMatch(visualizer, /#07050d|#0d0819|#040308/);
  assert.doesNotMatch(visualizer, /rgba\(125,211,252,0\.9\)|rgba\(196,181,253,0\.9\)/);
  assert.match(visualizer, /theme\.bgTop/);
  assert.match(visualizer, /this\.theme\.particle/);
  assert.match(renderer, /this\.theme\.backgroundBottom/);
  assert.match(renderer, /this\.theme\.vignetteEdge/);
  assert.match(renderer, /this\.theme\.lightComposite/);
  assert.doesNotMatch(renderer, /gradient\.addColorStop\(1, "#040308"\)/);
});
