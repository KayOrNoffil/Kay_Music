// SC-06: SoundCloud personal library, playlists and read-only account views.
// No stream URLs or tokens cross the IPC boundary.
import { useCallback, useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { ArtworkThumb } from "./components/ArtworkThumb";
import {
  LIBRARY_RENDER_LIMIT,
  clipVisibleTracks,
  formatTrackDuration,
} from "../player/library";
import type { TrackSnapshot } from "../player/queue";
import {
  soundcloudErrorText,
  soundcloudItemArtworkUrl,
  soundcloudItemDurationMs,
  soundcloudItemKey,
  soundcloudItemMetaParts,
  soundcloudItemSubtitle,
  soundcloudItemTitle,
  type SoundCloudPlaylistDto,
  type SoundCloudSearchItemDto,
} from "../player/soundcloud-catalog";
import {
  mergeSoundCloudLibraryPage,
  soundcloudItemToSnapshot,
  soundcloudLibrarySectionLabel,
  soundcloudPlaylistToSnapshots,
  type SoundCloudLibraryPageDto,
  type SoundCloudLibrarySection,
} from "../player/soundcloud-library";
import { soundcloudMutationErrorText } from "../player/soundcloud-mutations";

const SECTIONS: readonly SoundCloudLibrarySection[] = [
  "liked",
  "history",
  "own_tracks",
  "followings",
  "playlists",
];

export interface SoundcloudLibraryPanelProps {
  connected: boolean;
  onPlayResults?: (snapshots: TrackSnapshot[], selectedId: string) => void;
  onEnqueueTrack?: (snapshot: TrackSnapshot) => void;
}

export function SoundcloudLibraryPanel({
  connected,
  onPlayResults,
  onEnqueueTrack,
}: SoundcloudLibraryPanelProps) {
  const [section, setSection] = useState<SoundCloudLibrarySection>("liked");
  const [page, setPage] = useState<SoundCloudLibraryPageDto | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [actionBusy, setActionBusy] = useState<string | null>(null);
  const [playlist, setPlaylist] = useState<SoundCloudPlaylistDto | null>(null);
  const [playlistLoading, setPlaylistLoading] = useState(false);

  const loadPage = useCallback(
    async (target: SoundCloudLibrarySection, offset: number, append: boolean) => {
      if (append) setLoadingMore(true);
      else setLoading(true);
      setError(null);
      try {
        const next = await invoke<SoundCloudLibraryPageDto>(
          "soundcloud_library_page",
          { section: target, offset, limit: 25 },
        );
        setPage((previous) =>
          append
            ? mergeSoundCloudLibraryPage(previous, next, soundcloudItemKey)
            : next,
        );
      } catch (cause) {
        setError(soundcloudErrorText(cause));
      } finally {
        setLoading(false);
        setLoadingMore(false);
      }
    },
    [],
  );

  useEffect(() => {
    setPlaylist(null);
    if (!connected) {
      setPage(null);
      setError(null);
      return;
    }
    void loadPage(section, 0, false);
  }, [connected, section, loadPage]);

  const openPlaylist = async (item: SoundCloudSearchItemDto) => {
    if (item.result_type !== "playlist") return;
    setPlaylistLoading(true);
    setError(null);
    try {
      const next = await invoke<SoundCloudPlaylistDto>(
        "soundcloud_playlist_get",
        { playlistId: item.data.id },
      );
      setPlaylist(next);
    } catch (cause) {
      setError(soundcloudErrorText(cause));
    } finally {
      setPlaylistLoading(false);
    }
  };

  const playTrack = (item: SoundCloudSearchItemDto) => {
    const snapshot = soundcloudItemToSnapshot(item);
    if (snapshot && onPlayResults) {
      onPlayResults([snapshot], snapshot.id);
    }
  };

  const enqueueItem = (item: SoundCloudSearchItemDto) => {
    const snapshot = soundcloudItemToSnapshot(item);
    if (snapshot && onEnqueueTrack) {
      onEnqueueTrack(snapshot);
    }
  };

  const toggleLike = async (item: SoundCloudSearchItemDto) => {
    if (item.result_type !== "track") return;
    const nextLiked = section !== "liked";
    setActionBusy(`like:${item.data.id}`);
    setError(null);
    try {
      await invoke("soundcloud_track_like", {
        trackId: item.data.id,
        liked: nextLiked,
      });
      if (section === "liked" || section === "history") {
        await loadPage(section, 0, false);
      }
    } catch (cause) {
      setError(soundcloudMutationErrorText(cause));
    } finally {
      setActionBusy(null);
    }
  };

  const unfollow = async (item: SoundCloudSearchItemDto) => {
    if (item.result_type !== "user") return;
    if (
      typeof window !== "undefined" &&
      typeof window.confirm === "function" &&
      !window.confirm(`Отписаться от ${item.data.username}?`)
    ) {
      return;
    }
    setActionBusy(`follow:${item.data.id}`);
    setError(null);
    try {
      await invoke("soundcloud_follow", {
        userId: item.data.id,
        following: false,
      });
      await loadPage("followings", 0, false);
    } catch (cause) {
      setError(soundcloudMutationErrorText(cause));
    } finally {
      setActionBusy(null);
    }
  };

  const deletePlaylist = async (item: SoundCloudSearchItemDto) => {
    if (item.result_type !== "playlist") return;
    if (
      typeof window !== "undefined" &&
      typeof window.confirm === "function" &&
      !window.confirm(
        `Удалить плейлист «${item.data.title}»? Это действие изменит ваш аккаунт SoundCloud.`,
      )
    ) {
      return;
    }
    setActionBusy(`playlist:${item.data.id}`);
    setError(null);
    try {
      await invoke("soundcloud_playlist_delete", {
        playlistId: item.data.id,
      });
      if (playlist?.id === item.data.id) setPlaylist(null);
      await loadPage("playlists", 0, false);
    } catch (cause) {
      setError(soundcloudMutationErrorText(cause));
    } finally {
      setActionBusy(null);
    }
  };

  if (!connected) {
    return (
      <section className="sc-library-panel" aria-label="Личная библиотека SoundCloud">
        <div className="sc-library-head">
          <p className="sc-library-eyebrow">ЛИЧНАЯ БИБЛИОТЕКА SOUNDCLOUD</p>
          <p className="sc-library-copy">
            Подключите аккаунт SoundCloud, чтобы видеть лайки, историю, свои
            треки, подписки и плейлисты. Поиск доступен и без подключения.
          </p>
        </div>
      </section>
    );
  }

  if (playlist) {
    const snapshots = soundcloudPlaylistToSnapshots(playlist);
    return (
      <section className="sc-library-panel" aria-label="Плейлист SoundCloud">
        <div className="sc-library-head">
          <div>
            <p className="sc-library-eyebrow">ПЛЕЙЛИСТ SOUNDCLOUD</p>
            <h3 className="sc-library-title">{playlist.title}</h3>
            {playlist.description && (
              <p className="sc-library-copy">{playlist.description}</p>
            )}
          </div>
          <button
            type="button"
            className="vk-search-button"
            onClick={() => setPlaylist(null)}
          >
            НАЗАД
          </button>
        </div>
        <div className="sc-library-actions">
          <button
            type="button"
            className="vk-search-button"
            disabled={snapshots.length === 0 || !onPlayResults}
            onClick={() =>
              onPlayResults && snapshots[0] &&
              onPlayResults(snapshots, snapshots[0].id)
            }
          >
            ИГРАТЬ ПЛЕЙЛИСТ
          </button>
          <span className="sc-library-meta">
            {playlist.track_count ?? snapshots.length} треков
            {playlist.owner_name ? ` · ${playlist.owner_name}` : ""}
          </span>
        </div>
        {playlistLoading && <p className="vk-search-empty">ЗАГРУЗКА…</p>}
        {error && (
          <div className="vk-search-notice error" role="alert">
            {error}
          </div>
        )}
        <ul className="vk-search-list">
          {clipVisibleTracks(playlist.tracks, LIBRARY_RENDER_LIMIT).visible.map((entry) => {
            const track = entry.track;
            const snapshot = soundcloudItemToSnapshot({
              result_type: "track",
              data: track,
            });
            return (
              <li key={`pl:${entry.position}:${track.id}`} className="vk-search-row">
                <ArtworkThumb
                  artworkKey={null}
                  remoteArtworkUrl={track.artwork_url}
                  className="artwork-thumb vk-search-thumb"
                />
                <div className="vk-search-row-copy">
                  <span className="vk-search-title">{track.title}</span>
                  {track.artist && (
                    <span className="vk-search-artist">{track.artist}</span>
                  )}
                </div>
                {track.duration_ms !== null && (
                  <span className="vk-search-duration">
                    {formatTrackDuration(track.duration_ms)}
                  </span>
                )}
                <div className="sc-row-actions">
                  <button
                    type="button"
                    className="vk-search-button"
                    disabled={!track.can_resolve_stream || !snapshot}
                    onClick={() => {
                      if (snapshot && onPlayResults) {
                        onPlayResults(snapshots, snapshot.id);
                      }
                    }}
                  >
                    ▶
                  </button>
                  <button
                    type="button"
                    className="vk-search-button"
                    disabled={!track.can_resolve_stream || !snapshot}
                    onClick={() => {
                      if (snapshot && onEnqueueTrack) onEnqueueTrack(snapshot);
                    }}
                  >
                    ＋
                  </button>
                </div>
              </li>
            );
          })}
        </ul>
      </section>
    );
  }

  return (
    <section className="sc-library-panel" aria-label="Личная библиотека SoundCloud">
      <div className="sc-library-head">
        <div>
          <p className="sc-library-eyebrow">ЛИЧНАЯ БИБЛИОТЕКА SOUNDCLOUD</p>
          <p className="sc-library-copy">
            Только чтение из аккаунта; воспроизведение и очередь — через основной
            Player Core.
          </p>
        </div>
      </div>
      <div className="sc-search-tabs" role="tablist" aria-label="Разделы личной библиотеки SoundCloud">
        {SECTIONS.map((candidate) => (
          <button
            key={candidate}
            type="button"
            role="tab"
            aria-selected={section === candidate}
            className={section === candidate ? "sc-search-tab active" : "sc-search-tab"}
            onClick={() => setSection(candidate)}
          >
            {soundcloudLibrarySectionLabel(candidate)}
          </button>
        ))}
      </div>
      {loading && <p className="vk-search-empty">ЗАГРУЗКА…</p>}
      {playlistLoading && <p className="vk-search-empty">ЗАГРУЗКА ПЛЕЙЛИСТА…</p>}
      {error && (
        <div className="vk-search-notice error" role="alert">
          {error}
        </div>
      )}
      {page && !loading && page.items.length === 0 && (
        <p className="vk-search-empty">В этом разделе пока ничего нет.</p>
      )}
      {page && page.items.length > 0 && (
        <ul className="vk-search-list">
          {page.items.map((item) => {
            const durationMs = soundcloudItemDurationMs(item);
            const meta = soundcloudItemMetaParts(item);
            return (
              <li key={soundcloudItemKey(item)} className="vk-search-row">
                <ArtworkThumb
                  artworkKey={null}
                  remoteArtworkUrl={soundcloudItemArtworkUrl(item)}
                  className="artwork-thumb vk-search-thumb"
                />
                <div className="vk-search-row-copy">
                  <span className="vk-search-title">{soundcloudItemTitle(item)}</span>
                  {soundcloudItemSubtitle(item) && (
                    <span className="vk-search-artist">
                      {soundcloudItemSubtitle(item)}
                    </span>
                  )}
                  {meta.length > 0 && (
                    <span className="sc-search-meta">{meta.join(" · ")}</span>
                  )}
                </div>
                {durationMs !== null && (
                  <span className="vk-search-duration">
                    {formatTrackDuration(durationMs)}
                  </span>
                )}
                <div className="sc-row-actions">
                  {item.result_type === "track" && (
                    <>
                      <button
                        type="button"
                        className="vk-search-button"
                        disabled={!item.data.can_resolve_stream || !onPlayResults}
                        onClick={() => playTrack(item)}
                      >
                        ▶
                      </button>
                      <button
                        type="button"
                        className="vk-search-button"
                        disabled={!item.data.can_resolve_stream || !onEnqueueTrack}
                        onClick={() => enqueueItem(item)}
                      >
                        ＋
                      </button>
                      <button
                        type="button"
                        className="vk-search-button"
                        disabled={actionBusy === `like:${item.data.id}`}
                        onClick={() => void toggleLike(item)}
                      >
                        {section === "liked" ? "УБРАТЬ ЛАЙК" : "ЛАЙК"}
                      </button>
                    </>
                  )}
                  {item.result_type === "user" && section === "followings" && (
                    <button
                      type="button"
                      className="vk-search-button"
                      disabled={actionBusy === `follow:${item.data.id}`}
                      onClick={() => void unfollow(item)}
                    >
                      ОТПИСАТЬСЯ
                    </button>
                  )}
                  {item.result_type === "playlist" && (
                    <>
                      <button
                        type="button"
                        className="vk-search-button"
                        onClick={() => void openPlaylist(item)}
                      >
                        ОТКРЫТЬ
                      </button>
                      {section === "playlists" && (
                        <button
                          type="button"
                          className="vk-search-button"
                          disabled={actionBusy === `playlist:${item.data.id}`}
                          onClick={() => void deletePlaylist(item)}
                        >
                          УДАЛИТЬ
                        </button>
                      )}
                    </>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      )}
      {page?.has_more && page.next_offset !== null && (
        <div className="sc-search-more">
          <button
            type="button"
            className="vk-search-button"
            disabled={loadingMore}
            onClick={() => void loadPage(section, page.next_offset!, true)}
          >
            {loadingMore ? "ЗАГРУЗКА…" : "ПОКАЗАТЬ ЕЩЁ"}
          </button>
        </div>
      )}
    </section>
  );
}
