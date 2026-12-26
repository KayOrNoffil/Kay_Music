// VK Playlist detail view (Phase 3), styled with existing KAY playlist
// components/classes. Playback goes through existing snapshots/Player Core.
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
import {
  vkPlaylistOriginLabel,
  vkPlaylistTrackArtist,
  type VkPlaylistDto,
} from "../player/vk-playlists";

export interface VkPlaylistDetailProps {
  playlist: VkPlaylistDto | null;
  loadingTracks: boolean;
  pendingAction: string | null;
  error: string | null;
  currentPath: string | null;
  liveActive: boolean;
  onBack: () => void;
  onRefresh: () => void;
  onPlayAll: () => void;
  onPlayShuffle: () => void;
  onAddToQueue: () => void;
  onAddTracks: () => void;
  onEdit: () => void;
  onDelete: () => void;
  onEntryPlay: (index: number) => void;
  onEntryPlayNext: (index: number) => void;
  onEntryRemove: (index: number) => void;
  onEntryMove: (index: number, direction: -1 | 1) => void;
}

export function VkPlaylistDetail(props: VkPlaylistDetailProps) {
  const playlist = props.playlist;
  if (!playlist) {
    return (
      <EmptyState
        className="compact"
        title="VK ПЛЕЙЛИСТ НЕ НАЙДЕН"
        copy="Обновите список VK-плейлистов, чтобы синхронизировать данные."
      >
        <Button onClick={props.onBack}>НАЗАД</Button>
      </EmptyState>
    );
  }
  const tracks = playlist.tracks;
  const pending = props.pendingAction !== null;
  const subtitleBits = [
    playlist.year ? String(playlist.year) : null,
    playlist.genres.length > 0 ? playlist.genres.join(", ") : null,
  ].filter(Boolean);
  return (
    <>
      <div className="playlist-hero vk-playlist-hero">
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
          remoteArtworkUrl={playlist.cover_url}
          className="artwork-thumb playlist-hero-art"
        />
        <div className="playlist-hero-copy">
          <p className="eyebrow">
            <span className="vk-source-badge">VK</span>{" "}
            {vkPlaylistOriginLabel(playlist)} <span>/</span>{" "}
            {pluralizeRu(tracks.length, "трек", "трека", "треков")}
            {playlist.track_count > tracks.length
              ? ` · в VK ${playlist.track_count}`
              : ""}
            {subtitleBits.length > 0 ? ` · ${subtitleBits.join(" · ")}` : ""}
          </p>
          <h2 className="library-title">{playlist.title}</h2>
          {playlist.description && (
            <p className="playlist-description">{playlist.description}</p>
          )}
          {!playlist.available && (
            <p className="vk-playlist-unavailable">ПЛЕЙЛИСТ НЕДОСТУПЕН В VK</p>
          )}
        </div>
        <div className="playlist-hero-actions vk-playlist-actions">
          <Button
            onClick={props.onPlayAll}
            disabled={pending || props.loadingTracks || tracks.length === 0}
          >
            ИГРАТЬ ВСЁ
          </Button>
          <Button
            variant="secondary"
            size="sm"
            onClick={props.onPlayShuffle}
            disabled={pending || props.loadingTracks || tracks.length === 0}
          >
            СЛУЧАЙНО
          </Button>
          <Button
            variant="ghost"
            size="sm"
            onClick={props.onAddToQueue}
            disabled={pending || props.loadingTracks || tracks.length === 0}
          >
            В ОЧЕРЕДЬ
          </Button>
          <Button
            variant="ghost"
            size="sm"
            onClick={props.onRefresh}
            disabled={pending || props.loadingTracks}
          >
            ОБНОВИТЬ
          </Button>
          {playlist.can_edit && (
            <Button
              variant="ghost"
              size="sm"
              onClick={props.onAddTracks}
              disabled={pending || props.loadingTracks}
            >
              ДОБАВИТЬ ТРЕКИ
            </Button>
          )}
          {playlist.can_edit && (
            <Button
              variant="ghost"
              size="sm"
              onClick={props.onEdit}
              disabled={pending}
            >
              ИЗМЕНИТЬ
            </Button>
          )}
          {playlist.can_delete && (
            <Button
              variant="danger"
              size="sm"
              onClick={props.onDelete}
              disabled={pending}
            >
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
          <span>ЗАГРУЖАЕМ ТРЕКИ VK…</span>
        </div>
      )}
      {!props.loadingTracks && tracks.length === 0 ? (
        <EmptyState
          className="compact"
          title="ПЛЕЙЛИСТ VK ПУСТ"
          copy={
            playlist.can_edit
              ? "Добавьте треки из VK-библиотеки KAY."
              : "В этом плейлисте пока нет доступных треков."
          }
        >
          {playlist.can_edit && (
            <Button onClick={props.onAddTracks} disabled={pending}>
              ДОБАВИТЬ ТРЕКИ
            </Button>
          )}
        </EmptyState>
      ) : (
        <ul className="library-list playlist-track-list vk-playlist-track-list">
          {clipVisibleTracks(tracks, LIBRARY_RENDER_LIMIT).visible.map((track, index) => {
            const path = `vk:${track.track_ref.owner_id}:${track.track_ref.audio_id}`;
            const current =
              props.currentPath === path && props.liveActive;
            return (
              <li key={track.entry_id}>
                <div
                  className={[
                    "library-row",
                    "playlist-track-row",
                    "source-vk",
                    current ? "current" : "",
                    track.available ? "" : "source-unavailable",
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
                    disabled={pending}
                    title={`${track.title} — ${vkPlaylistTrackArtist(track)}`}
                  >
                    <span className="library-row-titleline">
                      <span className="library-source-badge">VK</span>
                      {!track.available && (
                        <span className="library-source-badge unavailable">
                          НЕДОСТУПЕН
                        </span>
                      )}
                      <span className="library-row-title">{track.title}</span>
                    </span>
                    <span className="library-row-artist">
                      {vkPlaylistTrackArtist(track)}
                      {track.album?.title ? ` · ${track.album.title}` : ""}
                      {track.genre ? ` · ${track.genre}` : ""}
                    </span>
                  </button>
                  <span className="library-row-side playlist-row-actions">
                    {current && <span className="library-now">СЕЙЧАС</span>}
                    <span className="queue-controls">
                      {playlist.can_edit && (
                        <>
                          <IconButton
                            className="library-row-action"
                            onClick={() => props.onEntryMove(index, -1)}
                            disabled={pending || index === 0}
                            label="Move up"
                            tooltip="MOVE UP"
                          >
                            ▲
                          </IconButton>
                          <IconButton
                            className="library-row-action"
                            onClick={() => props.onEntryMove(index, 1)}
                            disabled={pending || index >= tracks.length - 1}
                            label="Move down"
                            tooltip="MOVE DOWN"
                          >
                            ▼
                          </IconButton>
                        </>
                      )}
                      <IconButton
                        className="library-row-action"
                        onClick={() => props.onEntryPlayNext(index)}
                        disabled={pending}
                        label="Play next"
                        tooltip="PLAY NEXT"
                      >
                        ⇥
                      </IconButton>
                      {playlist.can_edit && (
                        <IconButton
                          className="library-row-action"
                          onClick={() => props.onEntryRemove(index)}
                          disabled={pending}
                          label="Убрать из плейлиста VK"
                          tooltip="УБРАТЬ ИЗ ПЛЕЙЛИСТА"
                        >
                          ✕
                        </IconButton>
                      )}
                    </span>
                  </span>
                  <span className="library-row-duration">
                    {formatTrackDuration(
                      typeof track.duration_sec === "number"
                        ? track.duration_sec * 1000
                        : null,
                    )}
                  </span>
                </div>
              </li>
            );
          })}
        </ul>
      )}
      {!props.loadingTracks && tracks.length > LIBRARY_RENDER_LIMIT && (
        <p className="library-status library-table-foot">
          ПОКАЗАНО {LIBRARY_RENDER_LIMIT} ИЗ {tracks.length}
        </p>
      )}
    </>
  );
}
