// VK playlists overview section in the shared Playlists screen.
import { useMemo } from "react";
import { ArtworkThumb } from "./components/ArtworkThumb";
import { Button } from "./components/Button";
import { EmptyState } from "./components/EmptyState";
import { pluralizeRu } from "../player/library";
import {
  sortVkPlaylists,
  vkPlaylistOriginLabel,
  type VkPlaylistsDocumentDto,
  type VkPlaylistDto,
} from "../player/vk-playlists";

export interface VkPlaylistsSectionProps {
  document: VkPlaylistsDocumentDto | null;
  loaded: boolean;
  syncing: boolean;
  syncingTracks: boolean;
  error: string | null;
  onSync: () => void;
  onCreate: () => void;
  onOpen: (playlist: VkPlaylistDto) => void;
}

export function VkPlaylistsSection(props: VkPlaylistsSectionProps) {
  const playlists = useMemo(
    () => sortVkPlaylists(props.document?.playlists ?? []),
    [props.document],
  );
  const visible = playlists.filter((playlist) => playlist.available);
  const hiddenUnavailable = playlists.length - visible.length;
  const lastSync = props.document?.sync.last_successful_sync_ms ?? null;
  return (
    <section className="vk-playlists-section" aria-label="VK Плейлисты">
      <div className="section-head vk-playlists-head">
        <div>
          <p className="eyebrow">
            VK ПЛЕЙЛИСТЫ <span>/</span>{" "}
            {pluralizeRu(visible.length, "плейлист", "плейлиста", "плейлистов")}
            {props.document?.sync.reported_total != null &&
            props.document.sync.reported_total > visible.length
              ? ` · в VK ${props.document.sync.reported_total}`
              : ""}
            {hiddenUnavailable > 0
              ? ` · ${pluralizeRu(hiddenUnavailable, "недоступен", "недоступны", "недоступны")}`
              : ""}
          </p>
          <h2 className="library-title">ПЛЕЙЛИСТЫ VK</h2>
        </div>
        <div className="vk-playlists-head-actions">
          <Button
            variant="ghost"
            size="sm"
            onClick={props.onSync}
            disabled={props.syncing || props.syncingTracks}
          >
            {props.syncing ? "ОБНОВЛЯЕМ…" : "ОБНОВИТЬ VK"}
          </Button>
          <Button
            size="sm"
            onClick={props.onCreate}
            disabled={props.syncing || props.syncingTracks}
          >
            СОЗДАТЬ ПЛЕЙЛИСТ VK
          </Button>
        </div>
      </div>
      {lastSync && (
        <p className="vk-playlists-meta">
          Последняя синхронизация:{" "}
          {new Date(lastSync).toLocaleString("ru-RU", {
            day: "2-digit",
            month: "2-digit",
            year: "numeric",
            hour: "2-digit",
            minute: "2-digit",
          })}
          {props.document?.sync.partial ? " · частичные данные" : ""}
        </p>
      )}
      {props.error && (
        <div className="library-notice error" role="alert">
          <span>{props.error}</span>
        </div>
      )}
      {!props.loaded ? (
        <div className="library-loading" role="status">
          <span className="library-spinner" aria-hidden="true" />
          <span>ЗАГРУЖАЕМ VK ПЛЕЙЛИСТЫ…</span>
        </div>
      ) : props.syncing && visible.length === 0 ? (
        <div className="library-loading" role="status">
          <span className="library-spinner" aria-hidden="true" />
          <span>ЗАГРУЖАЕМ VK ПЛЕЙЛИСТЫ…</span>
        </div>
      ) : visible.length === 0 ? (
        <EmptyState
          className="compact"
          title="VK ПЛЕЙЛИСТОВ ПОКА НЕТ"
          copy="Нажмите «Обновить VK», чтобы загрузить ваши плейлисты и подписки."
        >
          <Button onClick={props.onSync} disabled={props.syncing}>
            ОБНОВИТЬ VK
          </Button>
        </EmptyState>
      ) : (
        <div className="playlist-grid vk-playlists-grid">
          {visible.slice(0, 300).map((playlist) => (
            <button
              key={playlist.id}
              type="button"
              className="playlist-card vk-playlist-card"
              onClick={() => props.onOpen(playlist)}
              title="Открыть плейлист VK"
            >
              <ArtworkThumb
                artworkKey={null}
                remoteArtworkUrl={playlist.cover_url}
                className="artwork-thumb playlist-card-art"
              />
              <span className="vk-playlist-card-badge">
                {vkPlaylistOriginLabel(playlist)}
              </span>
              <span className="playlist-card-name" title={playlist.title}>
                {playlist.title}
              </span>
              <span className="playlist-card-meta">
                {pluralizeRu(playlist.track_count, "трек", "трека", "треков")}
                {playlist.year ? ` · ${playlist.year}` : ""}
                {playlist.genres.length > 0
                  ? ` · ${playlist.genres.join(", ")}`
                  : ""}
              </span>
              {playlist.description && (
                <span
                  className="playlist-card-desc"
                  title={playlist.description}
                >
                  {playlist.description}
                </span>
              )}
            </button>
          ))}
        </div>
      )}
    </section>
  );
}
