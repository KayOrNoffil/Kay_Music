import { memo, useEffect, useRef, useState } from "react";
import { convertFileSrc, invoke } from "@tauri-apps/api/core";
import { createArtworkCache, visibleArtworkUrl } from "../../player/artwork-cache";
import {
  getCachedVkArtworkKey,
  resolveVkArtworkKey,
} from "../../player/vk-artwork";
import {
  getCachedSoundcloudArtworkKey,
  isSoundcloudArtworkUrl,
  resolveSoundcloudArtworkKey,
} from "../../player/soundcloud-artwork";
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
  /** Optional provider artwork URL resolved through the Rust artwork cache. */
  remoteArtworkUrl?: string | null;
  className?: string;
}

export const ArtworkThumb = memo(function ArtworkThumb(props: ArtworkThumbProps) {
  const rootRef = useRef<HTMLElement | null>(null);
  const [visible, setVisible] = useState(false);
  const cachedRemoteKey = (url: string | null | undefined): string | null =>
    isSoundcloudArtworkUrl(url)
      ? getCachedSoundcloudArtworkKey(url)
      : getCachedVkArtworkKey(url);
  const resolveRemoteKey = (url: string): Promise<string | null> =>
    isSoundcloudArtworkUrl(url)
      ? resolveSoundcloudArtworkKey(url)
      : resolveVkArtworkKey(url);
  const [remoteKey, setRemoteKey] = useState<string | null>(() =>
    props.artworkKey || props.fallbackArtworkKey
      ? null
      : cachedRemoteKey(props.remoteArtworkUrl),
  );
  useEffect(() => {
    if (
      props.artworkKey ||
      props.fallbackArtworkKey ||
      !props.remoteArtworkUrl
    ) {
      return;
    }
    const cached = cachedRemoteKey(props.remoteArtworkUrl);
    if (cached) {
      setRemoteKey(cached);
      setVisible(true);
      return;
    }
    if (typeof IntersectionObserver === "undefined") {
      setVisible(true);
      return;
    }
    const node = rootRef.current;
    if (!node) {
      setVisible(true);
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setVisible(true);
          observer.disconnect();
        }
      },
      { rootMargin: "160px" },
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, [props.artworkKey, props.fallbackArtworkKey, props.remoteArtworkUrl]);
  useEffect(() => {
    if (
      !visible ||
      props.artworkKey ||
      props.fallbackArtworkKey ||
      !props.remoteArtworkUrl
    ) {
      return;
    }
    let disposed = false;
    void resolveRemoteKey(props.remoteArtworkUrl).then((key) => {
      if (!disposed) {
        setRemoteKey(key);
      }
    });
    return () => {
      disposed = true;
    };
  }, [
    visible,
    props.artworkKey,
    props.fallbackArtworkKey,
    props.remoteArtworkUrl,
  ]);
  const effectiveKey = props.artworkKey ?? remoteKey;
  const src = useArtworkSrc(effectiveKey, props.fallbackArtworkKey);
  if (src) {
    return (
      <img
        ref={(node) => {
          rootRef.current = node;
        }}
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
      ref={(node) => {
        rootRef.current = node;
      }}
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
});
