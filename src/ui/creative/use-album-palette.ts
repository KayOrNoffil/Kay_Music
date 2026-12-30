// D8 — React adapter that samples the current album artwork when available.
// Falls back to a deterministic palette derived from the track/album seed.

import { useEffect, useMemo, useState } from "react";
import { useArtworkSrc } from "../components/ArtworkThumb.tsx";
import {
  getCachedRemoteArtworkKey,
  resolveRemoteArtworkKey,
} from "../../player/remote-artwork.ts";
import {
  deriveFallbackAlbumPalette,
  loadAlbumPaletteFromUrl,
  type AlbumPalette,
} from "./album-palette.ts";
import {
  normalizeRemoteArtworkUrl,
  selectActiveAlbumPalette,
  selectAlbumArtworkKey,
  selectResolvedRemoteArtworkKey,
  type AlbumPaletteSample,
  type RemoteArtworkKeyState,
} from "./album-palette-selection.ts";

export function useAlbumPalette(
  seed: string,
  artworkKey: string | null | undefined,
  fallbackArtworkKey: string | null | undefined,
  enabled: boolean,
  remoteArtworkUrl: string | null | undefined = null,
): AlbumPalette | null {
  const remoteUrl = normalizeRemoteArtworkUrl(remoteArtworkUrl);
  const [remote, setRemote] = useState<RemoteArtworkKeyState | null>(() => {
    if (!enabled || artworkKey || !remoteUrl) {
      return null;
    }
    const cached = getCachedRemoteArtworkKey(remoteUrl);
    return cached ? { url: remoteUrl, key: cached } : null;
  });

  useEffect(() => {
    if (!enabled || artworkKey || !remoteUrl) {
      return;
    }
    const cached = getCachedRemoteArtworkKey(remoteUrl);
    if (cached) {
      setRemote({ url: remoteUrl, key: cached });
      return;
    }
    let disposed = false;
    void resolveRemoteArtworkKey(remoteUrl).then((key) => {
      if (!disposed) {
        setRemote({ url: remoteUrl, key });
      }
    });
    return () => {
      disposed = true;
    };
  }, [enabled, artworkKey, remoteUrl]);

  const remoteKey = selectResolvedRemoteArtworkKey(remote, remoteUrl);
  const effectiveKey = selectAlbumArtworkKey(artworkKey, remoteKey);
  const fallback = useMemo(() => deriveFallbackAlbumPalette(seed), [seed]);
  const url = useArtworkSrc(
    enabled ? effectiveKey : null,
    enabled ? fallbackArtworkKey : null,
  );
  const [sampled, setSampled] = useState<AlbumPaletteSample | null>(null);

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

  return selectActiveAlbumPalette(enabled, seed, url, fallback, sampled);
}
