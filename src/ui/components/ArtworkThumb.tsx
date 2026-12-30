import { memo, useEffect, useRef, useState } from "react";
import { convertFileSrc, invoke } from "@tauri-apps/api/core";
import { createArtworkCache, visibleArtworkUrl } from "../../player/artwork-cache";
import {
  getCachedRemoteArtworkKey,
  resolveRemoteArtworkKey,
} from "../../player/remote-artwork";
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
  const remoteUrl = props.remoteArtworkUrl?.trim() || null;
  // Keep the URL beside its key: while a new track resolves, the old key must
  // not be displayed for the new remoteArtworkUrl.
  const [remoteResolution, setRemoteResolution] = useState<{
    url: string;
    key: string | null;
  } | null>(() => {
    if (props.artworkKey || props.fallbackArtworkKey || !remoteUrl) {
      return null;
    }
    return { url: remoteUrl, key: getCachedRemoteArtworkKey(remoteUrl) };
  });
  useEffect(() => {
    if (props.artworkKey || props.fallbackArtworkKey || !remoteUrl) {
      return;
    }
    const cached = getCachedRemoteArtworkKey(remoteUrl);
    if (cached) {
      setRemoteResolution({ url: remoteUrl, key: cached });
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
  }, [props.artworkKey, props.fallbackArtworkKey, remoteUrl]);
  useEffect(() => {
    if (
      !visible ||
      props.artworkKey ||
      props.fallbackArtworkKey ||
      !remoteUrl
    ) {
      return;
    }
    let disposed = false;
    void resolveRemoteArtworkKey(remoteUrl).then((key) => {
      if (!disposed) {
        setRemoteResolution({ url: remoteUrl, key });
      }
    });
    return () => {
      disposed = true;
    };
  }, [
    visible,
    props.artworkKey,
    props.fallbackArtworkKey,
    remoteUrl,
  ]);
  const remoteKey =
    remoteResolution && remoteResolution.url === remoteUrl
      ? remoteResolution.key
      : null;
  const effectiveKey =
    props.artworkKey ??
    (props.fallbackArtworkKey ? null : remoteKey);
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
