import { useEffect, useState } from "react";
import { convertFileSrc, invoke } from "@tauri-apps/api/core";
import { createArtworkCache, visibleArtworkUrl } from "../../player/artwork-cache";
import { MusicNoteIcon } from "../shell/icons";

// Shared artwork resolution (extracted from App.tsx in D7 so Queue/Playlist
// surfaces reuse the exact same cache and rendering instead of duplicating it).
export const artworkUrlCache = createArtworkCache(async (key) => {
  const path = await invoke<string>("artwork_file_path", { key });
  return convertFileSrc(path);
});

export function useArtworkSrc(
  key: string | null | undefined,
  fallbackArtworkKey: string | null | undefined,
): string | null {
  const effectiveKey = key ?? fallbackArtworkKey ?? null;
  const [resolved, setResolved] = useState<{
    key: string;
    url: string | null;
  } | null>(null);
  useEffect(() => {
    if (!effectiveKey || !("__TAURI_INTERNALS__" in window)) {
      setResolved(null);
      return;
    }
    const cached = artworkUrlCache.getCachedUrl(effectiveKey);
    if (cached !== null) {
      setResolved({ key: effectiveKey, url: cached });
      return;
    }
    let disposed = false;
    void artworkUrlCache.resolve(effectiveKey).then((url) => {
      if (!disposed) {
        setResolved({ key: effectiveKey, url });
      }
    });
    return () => {
      disposed = true;
    };
  }, [effectiveKey]);

  return visibleArtworkUrl(
    effectiveKey,
    effectiveKey ? artworkUrlCache.getCachedUrl(effectiveKey) : null,
    resolved,
  );
}

export interface ArtworkThumbProps {
  artworkKey: string | null | undefined;
  fallbackArtworkKey?: string | null;
  className?: string;
}

export function ArtworkThumb(props: ArtworkThumbProps) {
  const src = useArtworkSrc(props.artworkKey, props.fallbackArtworkKey);
  if (src) {
    return (
      <img
        className={props.className ?? "artwork-thumb"}
        src={src}
        alt=""
        loading="lazy"
      />
    );
  }
  const isAlbumMark = (props.className ?? "").includes("album-mark");
  return (
    <span
      className={
        props.className
          ? `${props.className} placeholder`
          : "artwork-thumb placeholder"
      }
      aria-hidden="true"
    >
      {isAlbumMark ? <span /> : <MusicNoteIcon />}
    </span>
  );
}
