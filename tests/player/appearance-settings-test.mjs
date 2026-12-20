// D3 — Theme engine, accent presets/custom color, density and persistence tests.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import {
  ACCENT_PRESETS,
  APPEARANCE_SCHEMA_VERSION,
  DEFAULT_APPEARANCE,
  contrastRatio,
  createDefaultAppearance,
  deriveAccentTokens,
  getAccentPreset,
  isValidAccentHex,
  normalizeAccentHex,
  resolveAccentColor,
  sanitizeAppearance,
} from "../../src/ui/appearance.ts";
import {
  APPEARANCE_STORAGE_KEY,
  loadAppearance,
  saveAppearance,
} from "../../src/ui/appearance-storage.ts";
import {
  THEME_COLOR_META,
  applyAppearanceToDocument,
} from "../../src/ui/theme-engine.ts";

const root = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../..",
);

function memoryStorage() {
  const data = new Map();
  return {
    getItem: (key) => (data.has(key) ? data.get(key) : null),
    setItem: (key, value) => data.set(key, String(value)),
    dump: () => Object.fromEntries(data.entries()),
  };
}

function fakeDocument() {
  const props = new Map();
  let metaContent = "#07050D";
  const meta = {
    setAttribute: (name, value) => {
      if (name === "content") metaContent = value;
    },
  };
  return {
    documentElement: {
      dataset: {},
      style: {
        setProperty: (name, value) => props.set(name, value),
        colorScheme: "",
      },
    },
    querySelector: (selector) =>
      selector === 'meta[name="theme-color"]' ? meta : null,
    readMeta: () => metaContent,
    props,
  };
}

test("1. defaults: dark, KAY purple preset, comfortable density, schema v1", () => {
  assert.deepEqual(DEFAULT_APPEARANCE, {
    schemaVersion: 1,
    theme: "dark",
    accent: { type: "preset", preset: "kay-purple" },
    density: "comfortable",
  });
  assert.equal(APPEARANCE_SCHEMA_VERSION, 1);
  const a = createDefaultAppearance();
  const b = createDefaultAppearance();
  assert.notEqual(a, b);
  a.accent.preset = "blue";
  assert.equal(b.accent.preset, "kay-purple");
});

test("2. accent presets: required set, valid colors, KAY purple default", () => {
  const ids = ACCENT_PRESETS.map((p) => p.id);
  assert.deepEqual(ids, [
    "kay-purple",
    "blue",
    "teal",
    "green",
    "amber",
    "rose",
  ]);
  assert.equal(ACCENT_PRESETS.length, 6);
  for (const preset of ACCENT_PRESETS) {
    assert.equal(isValidAccentHex(preset.color), true, preset.id);
    assert.equal(isValidAccentHex(preset.deep), true, preset.id);
    assert.ok(preset.label.length > 0);
  }
  assert.equal(getAccentPreset("kay-purple").color, "#A78BFA");
  for (const preset of ACCENT_PRESETS) {
    const settings = {
      schemaVersion: 1,
      theme: "dark",
      density: "comfortable",
      accent: { type: "preset", preset: preset.id },
    };
    assert.equal(resolveAccentColor(settings), preset.color);
  }
});

test("3. custom accent validation and normalization", () => {
  assert.equal(normalizeAccentHex("#abc"), "#AABBCC");
  assert.equal(normalizeAccentHex("123456"), "#123456");
  assert.equal(normalizeAccentHex("#a78bfa"), "#A78BFA");
  assert.equal(normalizeAccentHex("  #FFF  "), "#FFFFFF");
  for (const bad of [
    "",
    "#",
    "#12",
    "#12345",
    "#GGGGGG",
    "red",
    null,
    undefined,
    42,
    "#1234567",
  ]) {
    assert.equal(normalizeAccentHex(bad), null, String(bad));
    assert.equal(isValidAccentHex(bad), false, String(bad));
  }
  const custom = {
    schemaVersion: 1,
    theme: "dark",
    density: "comfortable",
    accent: { type: "custom", color: "#3a7bd5" },
  };
  assert.equal(resolveAccentColor(custom), "#3A7BD5");
  const sanitized = sanitizeAppearance(custom);
  assert.deepEqual(sanitized.accent, { type: "custom", color: "#3A7BD5" });
});

test("4. sanitizeAppearance: valid values preserved, invalid fall back safely", () => {
  const valid = sanitizeAppearance({
    schemaVersion: 1,
    theme: "light",
    density: "compact",
    accent: { type: "preset", preset: "teal" },
  });
  assert.deepEqual(valid, {
    schemaVersion: 1,
    theme: "light",
    density: "compact",
    accent: { type: "preset", preset: "teal" },
  });

  assert.deepEqual(
    sanitizeAppearance({ schemaVersion: 2, theme: "light" }),
    createDefaultAppearance(),
  );
  assert.deepEqual(sanitizeAppearance(null), createDefaultAppearance());
  assert.deepEqual(sanitizeAppearance("garbage"), createDefaultAppearance());

  const partial = sanitizeAppearance({
    schemaVersion: 1,
    theme: "neon",
    density: "tiny",
    accent: { type: "preset", preset: "unknown" },
  });
  assert.equal(partial.theme, "dark");
  assert.equal(partial.density, "comfortable");
  assert.deepEqual(partial.accent, { type: "preset", preset: "kay-purple" });

  const badCustom = sanitizeAppearance({
    schemaVersion: 1,
    theme: "dark",
    density: "comfortable",
    accent: { type: "custom", color: "not-a-color" },
  });
  assert.deepEqual(badCustom.accent, { type: "preset", preset: "kay-purple" });
});

test("5. accent token derivation: theme-aware contrast and independent statuses", () => {
  const dark = deriveAccentTokens("#A78BFA", "dark", "#6D28D9");
  assert.equal(dark["--color-accent"], "#A78BFA");
  assert.equal(dark["--color-accent-deep"], "#6D28D9");
  assert.match(dark["--color-accent-subtle"], /^rgba\(167, 139, 250, 0\.08\)$/);
  assert.equal(dark["--color-accent-contrast"], "#0B0714");

  const light = deriveAccentTokens("#A78BFA", "light", "#6D28D9");
  assert.ok(
    contrastRatio(light["--color-accent-strong"], "#FFFFFF") >= 4.5,
    "light accent-strong must stay readable on white",
  );
  assert.ok(contrastRatio(light["--color-accent-hover"], "#FFFFFF") >= 4.5);
  assert.ok(
    Number(dark["--color-accent-soft"].match(/, ([0-9.]+)\)$/)?.[1]) >
      0,
  );
  for (const preset of ACCENT_PRESETS) {
    for (const theme of ["dark", "light"]) {
      const tokens = deriveAccentTokens(preset.color, theme, preset.deep);
      assert.equal(tokens["--color-accent"], preset.color);
      assert.equal(tokens["--color-accent-deep"], preset.deep);
      assert.equal(tokens["--color-accent-contrast"], "#0B0714");
      assert.ok(tokens["--color-accent-subtle"]);
      assert.ok(tokens["--color-accent-muted"]);
      assert.ok(tokens["--color-now-playing"]);
      // Accent derivation never touches semantic status names.
      assert.equal("--color-danger" in tokens, false);
      assert.equal("--color-success" in tokens, false);
      assert.equal("--color-warning" in tokens, false);
    }
  }
  const customDark = deriveAccentTokens("#123456", "dark");
  const customLight = deriveAccentTokens("#123456", "light");
  assert.equal(customDark["--color-accent"], "#123456");
  assert.notEqual(
    customDark["--color-accent-strong"],
    customLight["--color-accent-strong"],
  );
  assert.ok(
    contrastRatio(customLight["--color-accent-strong"], "#FFFFFF") >= 4.5,
  );
});

test("6. persistence: roundtrip, missing/corrupted fallback, schema mismatch", () => {
  const storage = memoryStorage();
  assert.deepEqual(loadAppearance(storage), createDefaultAppearance());

  const next = {
    schemaVersion: 1,
    theme: "light",
    density: "compact",
    accent: { type: "custom", color: "#3A7BD5" },
  };
  assert.equal(saveAppearance(next, storage), true);
  assert.deepEqual(loadAppearance(storage), next);
  assert.ok(storage.dump()[APPEARANCE_STORAGE_KEY]);

  storage.setItem(APPEARANCE_STORAGE_KEY, "{not json");
  assert.deepEqual(loadAppearance(storage), createDefaultAppearance());

  storage.setItem(
    APPEARANCE_STORAGE_KEY,
    JSON.stringify({ schemaVersion: 99, theme: "light" }),
  );
  assert.deepEqual(loadAppearance(storage), createDefaultAppearance());

  storage.setItem(
    APPEARANCE_STORAGE_KEY,
    JSON.stringify({
      schemaVersion: 1,
      theme: "light",
      density: "compact",
      accent: { type: "preset", preset: "rose" },
    }),
  );
  assert.equal(loadAppearance(storage).accent.preset, "rose");

  const failingStorage = {
    getItem: () => null,
    setItem: () => {
      throw new Error("quota");
    },
  };
  assert.equal(saveAppearance(next, failingStorage), false);
  assert.equal(loadAppearance(null).theme, "dark");
});

test("7. theme engine: DOM attributes, color-scheme, meta theme-color, CSS vars", () => {
  const doc = fakeDocument();
  const dark = createDefaultAppearance();
  applyAppearanceToDocument(dark, doc);
  assert.equal(doc.documentElement.dataset.theme, "dark");
  assert.equal(doc.documentElement.dataset.density, "comfortable");
  assert.equal(doc.documentElement.dataset.accentType, "preset");
  assert.equal(doc.documentElement.dataset.accentPreset, "kay-purple");
  assert.equal(doc.documentElement.style.colorScheme, "dark");
  assert.equal(doc.readMeta(), THEME_COLOR_META.dark);
  assert.equal(doc.props.get("--color-accent"), "#A78BFA");
  assert.equal(doc.props.get("--color-accent-deep"), "#6D28D9");

  const lightCompact = {
    schemaVersion: 1,
    theme: "light",
    density: "compact",
    accent: { type: "preset", preset: "teal" },
  };
  applyAppearanceToDocument(lightCompact, doc);
  assert.equal(doc.documentElement.dataset.theme, "light");
  assert.equal(doc.documentElement.dataset.density, "compact");
  assert.equal(doc.documentElement.dataset.accentPreset, "teal");
  assert.equal(doc.documentElement.style.colorScheme, "light");
  assert.equal(doc.readMeta(), THEME_COLOR_META.light);
  assert.equal(doc.props.get("--color-accent"), "#2DD4BF");
  assert.ok(
    contrastRatio(doc.props.get("--color-accent-strong"), "#FFFFFF") >= 4.5,
  );

  const custom = {
    schemaVersion: 1,
    theme: "light",
    density: "comfortable",
    accent: { type: "custom", color: "#336699" },
  };
  applyAppearanceToDocument(custom, doc);
  assert.equal(doc.documentElement.dataset.accentType, "custom");
  assert.equal("accentPreset" in doc.documentElement.dataset, false);
  assert.equal(doc.props.get("--color-accent"), "#336699");
  assert.equal(doc.readMeta(), THEME_COLOR_META.light);
});

test("8. rapid theme switching keeps the last committed state in DOM and storage", () => {
  const storage = memoryStorage();
  const doc = fakeDocument();
  const states = [
    { ...createDefaultAppearance(), theme: "light" },
    { ...createDefaultAppearance(), theme: "dark", density: "compact" },
    {
      ...createDefaultAppearance(),
      theme: "light",
      accent: { type: "preset", preset: "amber" },
    },
  ];
  for (const state of states) {
    applyAppearanceToDocument(state, doc);
    saveAppearance(state, storage);
  }
  assert.deepEqual(loadAppearance(storage), states[2]);
  assert.equal(doc.documentElement.dataset.theme, "light");
  assert.equal(doc.documentElement.dataset.accentPreset, "amber");
  assert.equal(doc.documentElement.dataset.density, "comfortable");
});

test("9. density is scoped to Library and uses tokenized row spacing", () => {
  const tokensCss = readFileSync(path.join(root, "src/styles/tokens.css"), "utf8");
  const appCss = readFileSync(path.join(root, "src/App.css"), "utf8");
  assert.match(
    tokensCss,
    /\[data-density="compact"\]\s+\.library-layer:not\(\.playlists-layer\):not\(\.queue-layer\)/,
  );
  assert.match(tokensCss, /--density-row-padding-y:\s*7px/);
  assert.match(tokensCss, /--density-row-gap:\s*12px/);
  const rowRule = appCss.slice(
    appCss.indexOf(".library-row {"),
    appCss.indexOf(".library-list li:last-child"),
  );
  assert.match(rowRule, /padding:\s*var\(--density-row-padding-y\)/);
  assert.match(rowRule, /gap:\s*var\(--density-row-gap\)/);
});

test("10. theme CSS defines dark baseline and independent light tokens", () => {
  const themesCss = readFileSync(path.join(root, "src/styles/themes.css"), "utf8");
  assert.match(themesCss, /:root,\s*\[data-theme="dark"\]/);
  assert.match(themesCss, /\[data-theme="light"\]/);
  for (const token of [
    "--color-bg-primary",
    "--color-surface-primary",
    "--color-text-primary",
    "--color-accent",
    "--color-border-subtle",
  ]) {
    const occurrences = themesCss.split(`${token}:`).length - 1;
    assert.ok(occurrences >= 2, `${token} must be defined in both themes`);
  }
  const lightBlock = themesCss.slice(themesCss.indexOf('[data-theme="light"]'));
  assert.match(lightBlock, /--color-bg-primary:\s*#f1eef7/);
  assert.match(lightBlock, /--color-text-primary:\s*#1b1628/);
  assert.doesNotMatch(lightBlock, /#ffffff;\s*\/\* primary background/);
});

test("11. integration: Settings UI, storage hydration and CSS wiring exist", () => {
  const appSource = readFileSync(path.join(root, "src/App.tsx"), "utf8");
  const settingsSource = readFileSync(
    path.join(root, "src/ui/SettingsPanel.tsx"),
    "utf8",
  );
  const mainSource = readFileSync(path.join(root, "src/main.tsx"), "utf8");
  const settingsCss = readFileSync(
    path.join(root, "src/styles/settings.css"),
    "utf8",
  );
  assert.match(appSource, /import "\.\/styles\/settings\.css";/);
  assert.match(appSource, /SettingsPanel/);
  assert.match(appSource, /applyAppearanceToDocument\(appearance\)/);
  assert.match(appSource, /saveAppearance\(appearance\)/);
  assert.match(appSource, /loadAppearance\(\)/);
  assert.match(mainSource, /applyAppearanceToDocument\(loadAppearance\(\)\)/);
  assert.ok(
    mainSource.indexOf("applyAppearanceToDocument") <
      mainSource.indexOf("createRoot"),
    "theme must apply before first render to avoid startup flash",
  );
  assert.match(settingsSource, /role="radiogroup"/);
  assert.match(settingsSource, /type="color"/);
  assert.match(settingsSource, /normalizeAccentHex\(draftColor\)/);
  assert.doesNotMatch(settingsCss, /!important/);
  assert.match(settingsCss, /var\(--color-surface-primary\)/);
});


test("12. light palette: readable text contrast on light surfaces", () => {
  const themesCss = readFileSync(path.join(root, "src/styles/themes.css"), "utf8");
  const lightBlock = themesCss.slice(themesCss.indexOf('[data-theme="light"]'));
  const readHex = (name) => {
    const match = new RegExp(`${name}:\\s*(#[0-9a-fA-F]{6})`).exec(lightBlock);
    assert.ok(match, `${name} must be a solid hex in light theme`);
    return match[1];
  };
  const bg = readHex("--color-bg-primary");
  const surface = readHex("--color-surface-primary");
  for (const name of [
    "--color-text-primary",
    "--color-text-strong",
    "--color-text-body",
    "--color-text-secondary",
    "--color-text-soft",
    "--color-text-muted",
    "--color-text-dim",
  ]) {
    const color = readHex(name);
    assert.ok(
      contrastRatio(color, bg) >= 4.5,
      `${name} ${color} must reach 4.5:1 on ${bg}`,
    );
    assert.ok(
      contrastRatio(color, surface) >= 4.5,
      `${name} ${color} must reach 4.5:1 on ${surface}`,
    );
  }
  assert.ok(contrastRatio(readHex("--color-text-subtle"), surface) >= 4.5);
  assert.ok(contrastRatio(readHex("--color-text-subtle"), bg) >= 4.0);
  // Surfaces are distinct, not one flat white.
  assert.notEqual(bg, surface);
  assert.notEqual(readHex("--color-bg-secondary"), surface);
  assert.notEqual(readHex("--color-surface-secondary"), surface);
  // Light shadows are soft/neutral, not heavy black overlays.
  assert.doesNotMatch(lightBlock, /rgba\(0,\s*0,\s*0,\s*0\.[456]/);
});

test("13. playback bar coverage: theme-aware dock, controls, progress, accent", () => {
  const appCss = readFileSync(path.join(root, "src/App.css"), "utf8");
  const themesCss = readFileSync(path.join(root, "src/styles/themes.css"), "utf8");
  const darkBlock = themesCss.slice(
    themesCss.indexOf(':root,'),
    themesCss.indexOf('[data-theme="light"]'),
  );
  const lightBlock = themesCss.slice(themesCss.indexOf('[data-theme="light"]'));
  const rule = (selector) => {
    const chunks = [];
    let from = 0;
    while (true) {
      const at = appCss.indexOf(`${selector} {`, from);
      if (at === -1) break;
      const open = appCss.indexOf("{", at);
      const end = appCss.indexOf("}", open);
      chunks.push(appCss.slice(open + 1, end));
      from = end + 1;
    }
    assert.ok(chunks.length > 0, `${selector} rule must exist`);
    return chunks.join("\n");
  };
  assert.match(rule(".dock"), /background:\s*var\(--color-surface-dock\)/);
  assert.match(rule(".dock"), /border:\s*1px solid var\(--color-dock-border\)/);
  assert.match(rule(".dock"), /box-shadow:\s*var\(--shadow-dock\)/);
  assert.match(rule(".dock"), /backdrop-filter:\s*blur\(var\(--blur-dock\)\)/);
  assert.match(rule(".dock-track-copy p"), /color:\s*var\(--color-text-primary\)/);
  assert.match(rule(".progress-track"), /background:\s*var\(--color-track\)/);
  assert.match(rule(".progress-fill"), /var\(--color-accent\)/);
  assert.match(rule(".progress-meta"), /color:\s*var\(--color-text-muted\)/);
  for (const selector of [".skip-button", ".mode-icon-button", ".volume-toggle"]) {
    const body = rule(selector);
    assert.match(body, /var\(--color-control-(bg|border)\)|var\(--color-surface-control\)/);
    assert.match(body, /color:\s*var\(--color-text-secondary\)/);
  }
  assert.match(rule(".queue-toggle"), /border:\s*1px solid var\(--color-control-border\)/);
  assert.match(rule(".source-switch"), /background:\s*var\(--color-control-bg\)/);
  assert.match(rule(".artwork-thumb"), /border:\s*1px solid var\(--color-border-subtle\)/);
  assert.match(rule(".play-button"), /var\(--color-accent-deep\)/);
  assert.match(rule(".mode-button.active"), /border-color:\s*var\(--color-accent-border\)/);
  assert.match(rule(".kay-button"), /border:\s*1px solid var\(--color-accent-border\)/);
  assert.match(rule(".library-list"), /box-shadow:\s*var\(--shadow-card\)/);
  const settingsCss = readFileSync(path.join(root, "src/styles/settings.css"), "utf8");
  const settingsGroupAt = settingsCss.indexOf(".settings-group {");
  const settingsGroupBody = settingsCss.slice(settingsGroupAt, settingsCss.indexOf("}", settingsGroupAt));
  assert.match(settingsGroupBody, /box-shadow:\s*var\(--shadow-card\)/);
  assert.match(darkBlock, /--color-surface-dock:\s*rgba\(9, 6, 17, 0\.72\)/);
  assert.match(lightBlock, /--color-surface-dock:\s*#ffffff/);
  assert.match(lightBlock, /--color-dock-border:\s*rgba\(60, 48, 92, 0\.26\)/);
  assert.match(lightBlock, /--color-control-bg:\s*#f5f2fa/);
  assert.match(lightBlock, /--shadow-dock:/);
});

test("14. KINETIC chrome is separate from the dark artistic scene and follows theme/accent", () => {
  const appSource = readFileSync(path.join(root, "src/App.tsx"), "utf8");
  const appCss = readFileSync(path.join(root, "src/App.css"), "utf8");
  assert.match(appSource, /className="kinetic-chrome"/);
  assert.match(appSource, /className="kinetic-chip accent"/);
  assert.match(appSource, /kineticSyncLabel/);
  assert.match(appCss, /\.app\.mode-kinetic \.visual-canvas\s*\{\s*opacity:\s*1;/);
  assert.match(appCss, /\[data-theme="light"\] \.app\.mode-kinetic \.topbar/);
  assert.doesNotMatch(
    appCss,
    /\[data-theme="light"\] \.app\.mode-kinetic \.brand\s*,/,
    "light kinetic topbar must use theme surface, not forced light text",
  );
  const chromeAt = appCss.indexOf(".kinetic-chrome {");
  const chromeBody = appCss.slice(chromeAt, appCss.indexOf(".kinetic-chrome-title", chromeAt));
  assert.match(chromeBody, /background:\s*var\(--color-surface-dock\)/);
  assert.match(chromeBody, /border:\s*1px solid var\(--color-border-default\)/);
  assert.match(chromeBody, /color:\s*var\(--color-text-primary\)/);
  const chipAt = appCss.indexOf(".kinetic-chip.accent {");
  const chipBody = appCss.slice(chipAt, appCss.indexOf("}", chipAt));
  assert.match(chipBody, /var\(--color-accent\)/);
  assert.match(chipBody, /var\(--color-accent-strong\)/);
});

test("15. light theme accent presets stay readable and interactive surfaces visible", () => {
  for (const preset of ACCENT_PRESETS) {
    const tokens = deriveAccentTokens(preset.color, "light", preset.deep);
    assert.ok(
      contrastRatio(tokens["--color-accent-strong"], "#FFFFFF") >= 5.0,
      `${preset.id} strong accent must reach 5:1 on white`,
    );
    assert.ok(
      contrastRatio(tokens["--color-accent-hover"], "#FFFFFF") >= 5.0,
      `${preset.id} hover accent must reach 5:1 on white`,
    );
    assert.ok(
      contrastRatio(tokens["--color-accent-contrast"], preset.color) >= 4.5,
      `${preset.id} foreground must contrast with accent fill`,
    );
    // Light tints must be stronger than dark ones for visibility on white.
    const darkTokens = deriveAccentTokens(preset.color, "dark", preset.deep);
    assert.ok(
      Number(tokens["--color-accent-active"].match(/, ([0-9.]+)\)$/)?.[1]) >
        Number(darkTokens["--color-accent-active"].match(/, ([0-9.]+)\)$/)?.[1]),
    );
  }
});
