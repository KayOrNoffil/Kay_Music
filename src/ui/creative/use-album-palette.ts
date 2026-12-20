// D8 — React adapter that samples the current album artwork when available.
// Falls back to a deterministic palette derived from the track/album seed.

import { useEffect, useMemo, useState } from "react";
import { useArtworkSrc } from "../components/ArtworkThumb.tsx";
import {
  deriveFallbackAlbumPalette,
  loadAlbumPaletteFromUrl,
  type AlbumPalette,
} from "./album-palette.ts";

export function useAlbumPalette(
  seed: string,
  artworkKey: string | null | undefined,
  fallbackArtworkKey: string | null | undefined,
  enabled: boolean,
): AlbumPalette | null {
  const fallback = useMemo(() => deriveFallbackAlbumPalette(seed), [seed]);
  const url = useArtworkSrc(
    enabled ? artworkKey : null,
    enabled ? fallbackArtworkKey : null,
  );
  const [sampled, setSampled] = useState<{
    seed: string;
    url: string;
    palette: AlbumPalette;
  } | null>(null);

  useEffect(() => {
    if (!enabled || !url) {
      return;
    }
    let disposed = false;
    void loadAlbumPaletteFromUrl(url, seed).then((palette) => {
      if (!disposed && palette.source === "artwork") {
        setSampled({ seed, url, palette });
      }
    });
    return () => {
      disposed = true;
    };
  }, [enabled, url, seed]);

  if (!enabled) {
    return null;
  }
  if (sampled && sampled.seed === seed && sampled.url === url) {
    return sampled.palette;
  }
  return fallback;
}
