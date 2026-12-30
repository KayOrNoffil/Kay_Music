// D8 / VK artwork — Album Color selection rules, async image decoding and
// provider routing. These use fixtures, not real VK playback; see the manual
// verification section of checks/kinetic-v2-creative-album-color-report.md.

import assert from "node:assert/strict";
import { test } from "node:test";
import {
  normalizeRemoteArtworkUrl,
  selectActiveAlbumPalette,
  selectAlbumArtworkKey,
  selectResolvedRemoteArtworkKey,
} from "../../src/ui/creative/album-palette-selection.ts";
import {
  deriveFallbackAlbumPalette,
  loadAlbumPaletteFromUrl,
} from "../../src/ui/creative/album-palette.ts";
import { remoteArtworkProvider } from "../../src/player/remote-artwork.ts";

test("album artwork precedence prefers local file, then provider artwork", () => {
  assert.equal(selectAlbumArtworkKey("local-cover", "vk-cover"), "local-cover");
  assert.equal(selectAlbumArtworkKey(null, "vk-cover"), "vk-cover");
  assert.equal(selectAlbumArtworkKey(undefined, "vk-cover"), "vk-cover");
  assert.equal(selectAlbumArtworkKey("", "vk-cover"), "vk-cover");
  assert.equal(selectAlbumArtworkKey(null, null), null);
  assert.equal(selectAlbumArtworkKey("", ""), null);
});

test("a resolved remote key is accepted only for the URL it belongs to", () => {
  const state = { url: "https://img.example/a.jpg", key: "vk-A" };
  assert.equal(
    selectResolvedRemoteArtworkKey(state, " https://img.example/a.jpg "),
    "vk-A",
  );
  assert.equal(
    selectResolvedRemoteArtworkKey(state, "https://img.example/b.jpg"),
    null,
    "track switch must not reuse the previous cover",
  );
  assert.equal(selectResolvedRemoteArtworkKey(state, null), null);
  assert.equal(selectResolvedRemoteArtworkKey(null, state.url), null);
  assert.equal(
    selectResolvedRemoteArtworkKey({ url: state.url, key: "" }, state.url),
    null,
  );
  assert.equal(normalizeRemoteArtworkUrl("  "), null);
  assert.equal(normalizeRemoteArtworkUrl(undefined), null);
});

test("Album Color shows a sample only for the matching seed and image URL", () => {
  const fallback = deriveFallbackAlbumPalette("new-seed");
  const sample = {
    seed: "old-seed",
    url: "asset://old-cover",
    palette: { primary: "#AA1122", secondary: "#22AA11", source: "artwork" },
  };
  assert.equal(
    selectActiveAlbumPalette(false, "old-seed", sample.url, fallback, sample),
    null,
  );
  assert.equal(
    selectActiveAlbumPalette(true, "old-seed", sample.url, fallback, sample),
    sample.palette,
  );
  assert.equal(
    selectActiveAlbumPalette(true, "new-seed", sample.url, fallback, sample),
    fallback,
    "a new track seed must not display the previous track palette",
  );
  assert.equal(
    selectActiveAlbumPalette(true, "old-seed", "asset://new-cover", fallback, sample),
    fallback,
    "a new image must not display the previous image palette",
  );
  assert.equal(
    selectActiveAlbumPalette(true, "old-seed", null, fallback, sample),
    fallback,
  );
  assert.equal(
    selectActiveAlbumPalette(true, "old-seed", sample.url, fallback, {
      ...sample,
      palette: { ...sample.palette, source: "fallback" },
    }),
    fallback,
  );
});

test("remote artwork routing keeps VK and SoundCloud bridges separate", () => {
  assert.equal(remoteArtworkProvider("https://i1.sndcdn.com/artworks-1.jpg"), "soundcloud");
  assert.equal(remoteArtworkProvider("https://a1.sndcdn.com/avatars-1.jpg"), "soundcloud");
  assert.equal(remoteArtworkProvider("https://sun9-1.userapi.com/cover.jpg"), "vk");
  assert.equal(remoteArtworkProvider("https://vk.com/cover.jpg"), "vk");
  assert.equal(remoteArtworkProvider("http://i1.sndcdn.com/artworks-1.jpg"), "vk");
  assert.equal(remoteArtworkProvider(null), "vk");
});

function installImageDom(mode) {
  const saved = {
    hadWindow: Object.prototype.hasOwnProperty.call(globalThis, "window"),
    window: globalThis.window,
    hadImage: Object.prototype.hasOwnProperty.call(globalThis, "Image"),
    Image: globalThis.Image,
    hadDocument: Object.prototype.hasOwnProperty.call(globalThis, "document"),
    document: globalThis.document,
  };
  const pixels = new Uint8ClampedArray(48 * 48 * 4);
  for (let index = 0; index < 48 * 48; index += 1) {
    pixels[index * 4] = 230;
    pixels[index * 4 + 1] = 30;
    pixels[index * 4 + 2] = 40;
    pixels[index * 4 + 3] = 255;
  }
  class FakeImage {
    constructor() {
      this.decoding = "";
      this.crossOrigin = "";
      this.onload = null;
      this.onerror = null;
    }

    set src(value) {
      this.currentSrc = value;
      queueMicrotask(() => {
        if (mode === "error") {
          this.onerror?.();
        } else {
          this.onload?.();
        }
      });
    }

    get src() {
      return this.currentSrc;
    }
  }
  const context = {
    drawImage() {},
    getImageData() {
      if (mode === "tainted") {
        throw new Error("canvas is tainted");
      }
      return { data: pixels, width: 48, height: 48 };
    },
  };
  globalThis.window = {};
  globalThis.Image = FakeImage;
  globalThis.document = {
    createElement: () => ({
      width: 0,
      height: 0,
      getContext: () => context,
    }),
  };
  return () => {
    if (saved.hadWindow) {
      globalThis.window = saved.window;
    } else {
      delete globalThis.window;
    }
    if (saved.hadImage) {
      globalThis.Image = saved.Image;
    } else {
      delete globalThis.Image;
    }
    if (saved.hadDocument) {
      globalThis.document = saved.document;
    } else {
      delete globalThis.document;
    }
  };
}

async function withImageDom(mode, work) {
  const restore = installImageDom(mode);
  try {
    return await work();
  } finally {
    restore();
  }
}

test("decoded image pixels produce an artwork palette", async () => {
  const seed = "VK bright cover";
  const fallback = deriveFallbackAlbumPalette(seed);
  const palette = await withImageDom("ok", () =>
    loadAlbumPaletteFromUrl("asset://vk-bright-cover", seed, 500),
  );
  assert.equal(palette.source, "artwork");
  assert.notDeepEqual(palette, fallback);
  assert.match(palette.primary, /^#[0-9A-F]{6}$/);
  assert.match(palette.secondary, /^#[0-9A-F]{6}$/);
});

test("an image load or decode failure keeps the deterministic fallback", async () => {
  const seed = "VK unavailable cover";
  const fallback = deriveFallbackAlbumPalette(seed);

  const loadError = await withImageDom("error", () =>
    loadAlbumPaletteFromUrl("asset://missing-cover", seed, 500),
  );
  assert.deepEqual(loadError, fallback);

  const tainted = await withImageDom("tainted", () =>
    loadAlbumPaletteFromUrl("asset://tainted-cover", seed, 500),
  );
  assert.deepEqual(tainted, fallback);

  const missing = await loadAlbumPaletteFromUrl(null, seed, 500);
  assert.deepEqual(missing, fallback);
});
