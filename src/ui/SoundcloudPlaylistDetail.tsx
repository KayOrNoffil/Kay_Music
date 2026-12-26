// SoundCloud playlist detail view inside the unified Playlists screen.
// Uses only DTOs/commands already exposed by the SoundCloud provider.
import { ArtworkThumb } from "./components/ArtworkThumb";
import { Button } from "./components/Button";
import { EmptyState } from "./components/EmptyState";
import { IconButton } from "./components/IconButton";
import {
  LIBRARY_RENDER_LIMIT,
  clipVisibleTracks,
  formatTrackDuration,
  pluralizeRu,
} from "../player/library";
import type { SoundCloudPlaylistDto } from "../player/soundcloud-catalog";
import { soundcloudPlaylistToSnapshots } from "../player/soundcloud-library";

export interface SoundcloudPlaylistDetailProps {
  playlist: SoundCloudPlaylistDto | null;
  loadingTracks: boolean;
  error: string | null;
  currentPath: string | null;
  liveActive: boolean;
  canDelete: boolean;
  onBack: () => void;
  onRefresh: () => void;
  onPlayAll: () => void;
  onPlayShuffle: () => void;
  onAddToQueue: () => void;
  onDelete: () => void;
  onEntryPlay: (index: number) => void;
  onEntryPlayNext: (index: number) => void;
  onEntryRemove?: (index: number) => void;
}

export function SoundcloudPlaylistDetail(props: SoundcloudPlaylistDetailProps) {
  const playlist = props.playlist;
  if (!playlist) {
    return (
      <div className="library-loading" role="status">
        <span className="library-spinner" aria-hidden="true" />
        <span>ЗАГРУЖАЕМ ПЛЕЙЛИСТ SOUNDCLOUD…</span>
      </div>
    );
  }
  const snapshots = soundcloudPlaylistToSnapshots(playlist);
  const entries = clipVisibleTracks(playlist.tracks, LIBRARY_RENDER_LIMIT);
  const trackCount =
    typeof playlist.track_count === "number"
      ? playlist.track_count
      : snapshots.length;

  return (
    <>
      <div className="playlist-hero">
        <IconButton
          className="playlist-back"
          onClick={props.onBack}
          label="Назад к плейлистам"
          tooltip="НАЗАД"
        >
          ←
        </IconButton>
        <ArtworkThumb
          artworkKey={null}
          remoteArtworkUrl={playlist.artwork_url}
          className="playlist-hero-art artwork-thumb"
        />
        <div className="playlist-hero-copy">
          <p className="eyebrow">
            ПЛЕЙЛИСТ SOUNDCLOUD <span>/</span>{" "}
            {pluralizeRu(trackCount, "трек", "трека", "треков")}
            {playlist.owner_name ? ` · ${playlist.owner_name}` : ""}
          </p>
          <h2 className="library-title">{playlist.title}</h2>
          {playlist.description && (
            <p className="playlist-description">{playlist.description}</p>
          )}
        </div>
        <div className="playlist-hero-actions">
          <Button
            onClick={props.onPlayAll}
            disabled={snapshots.length === 0}
          >
            ИГРАТЬ ВСЁ
          </Button>
          <Button
            variant="secondary"
            size="sm"
            onClick={props.onPlayShuffle}
            disabled={snapshots.length === 0}
          >
            СЛУЧАЙНО
          </Button>
          <Button
            variant="ghost"
            size="sm"
            onClick={props.onAddToQueue}
            disabled={snapshots.length === 0}
          >
            В ОЧЕРЕДЬ
          </Button>
          <Button
            variant="ghost"
            size="sm"
            onClick={props.onRefresh}
            disabled={props.loadingTracks}
          >
            ОБНОВИТЬ
          </Button>
          {props.canDelete && (
            <Button variant="danger" size="sm" onClick={props.onDelete}>
              УДАЛИТЬ
            </Button>
          )}
        </div>
      </div>

      {props.error && (
        <div className="library-notice error" role="alert">
          <span>{props.error}</span>
        </div>
      )}
      {props.loadingTracks && (
        <div className="library-notice" role="status">
          <span className="library-spinner" aria-hidden="true" />
          <span>ЗАГРУЖАЕМ ТРЕКИ SOUNDCLOUD…</span>
        </div>
      )}

      {!props.loadingTracks && playlist.tracks.length === 0 ? (
        <EmptyState
          className="compact"
          title="ПЛЕЙЛИСТ SOUNDCLOUD ПУСТ"
          copy="В этом плейлисте нет доступных треков."
        />
      ) : (
        <ul className="library-list playlist-track-list vk-playlist-track-list">
          {entries.visible.map((entry, index) => {
            const track = entry.track;
            const path = `sc:${track.id}`;
            const current = props.currentPath === path && props.liveActive;
            return (
              <li key={`${entry.position}:${track.id}`}>
                <div
                  className={[
                    "library-row",
                    "playlist-track-row",
                    current ? "current" : "",
                  ]
                    .filter(Boolean)
                    .join(" ")}
                >
                  <ArtworkThumb
                    artworkKey={null}
                    remoteArtworkUrl={track.artwork_url}
                    className="artwork-thumb playlist-thumb"
                  />
                  <button
                    type="button"
                    className="library-row-main library-row-main-button"
                    onClick={() => props.onEntryPlay(index)}
                    aria-label={`Воспроизвести ${track.title}`}
                  >
                    <span className="library-row-titleline">
                      <span className="playlist-track-title" title={track.title}>
                        {track.title}
                      </span>
                    </span>
                    <span className="library-row-sub">
                      {track.artist || track.uploader_name || "UNKNOWN ARTIST"}
                    </span>
                  </button>
                  <span className="library-cell-duration">
                    {track.duration_ms
                      ? formatTrackDuration(track.duration_ms)
                      : "--:--"}
                  </span>
                  <span className="library-row-side">
                    <IconButton
                      className="library-row-action"
                      onClick={() => props.onEntryPlayNext(index)}
                      label={`Воспроизвести ${track.title} следующим`}
                      tooltip="СЛЕДУЮЩИМ"
                    >
                      ▶
                    </IconButton>
                  </span>
                </div>
              </li>
            );
          })}
        </ul>
      )}
      {playlist.tracks.length > LIBRARY_RENDER_LIMIT && (
        <p className="library-status library-table-foot">
          ПОКАЗАНО {LIBRARY_RENDER_LIMIT} ИЗ {playlist.tracks.length}
        </p>
      )}
    </>
  );
}
