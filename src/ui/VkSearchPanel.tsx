// VK-WEB-04 minimal search UI: searches the VK provider and sends selected
// tracks into the existing KAY queue/player. My Music actions are explicit
// add/remove operations; no audio URL is exposed, all VK network work is Rust.
import { useState, type FormEvent } from "react";
import { invoke } from "@tauri-apps/api/core";
import type { TrackSnapshot } from "../player/queue";
import {
  vkTrackToSnapshot,
  type VkSearchPageDto,
  type VkTrackDto,
} from "../player/remote-tracks";
import { formatTrackDuration } from "../player/library";
import { ArtworkThumb } from "./components/ArtworkThumb";
import {
  vkCollectionStateFor,
  vkTrackKey,
  type VkActionKind,
  type VkLibraryDocumentDto,
} from "../player/vk-library";

export interface VkSearchPanelProps {
  onPlayResults: (snapshots: TrackSnapshot[], selectedId: string) => void;
  onEnqueueTrack: (snapshot: TrackSnapshot) => void;
  vkLibraryDocument: VkLibraryDocumentDto | null;
  pendingActions: Record<string, VkActionKind>;
  collectionError: string | null;
  onAddToMyMusic: (track: VkTrackDto) => void;
  onRemoveFromMyMusic: (track: VkTrackDto) => void;
}

export function VkSearchPanel({
  onPlayResults,
  onEnqueueTrack,
  vkLibraryDocument,
  pendingActions,
  collectionError,
  onAddToMyMusic,
  onRemoveFromMyMusic,
}: VkSearchPanelProps) {
  const [query, setQuery] = useState("");
  const [page, setPage] = useState<VkSearchPageDto | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const search = async (event?: FormEvent) => {
    event?.preventDefault();
    const trimmed = query.trim();
    if (!trimmed) {
      setError("Введите запрос для поиска в VK.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const result = await invoke<VkSearchPageDto>("vk_provider_search", {
        query: trimmed,
        offset: 0,
      });
      setPage(result);
    } catch (cause) {
      setPage(null);
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  };

  const snapshots = page ? page.tracks.map(vkTrackToSnapshot) : [];

  return (
    <section className="vk-search-panel" aria-label="Поиск VK Музыки">
      <div className="vk-search-head">
        <div>
          <p className="vk-search-eyebrow">VK МУЗЫКА</p>
          <p className="vk-search-copy">
            Поиск через VK Web Session. Поток воспроизводится основным
            плеером KAY.
          </p>
        </div>
        <form className="vk-search-form" onSubmit={(event) => void search(event)}>
          <input
            className="vk-search-input"
            type="search"
            placeholder="Трек или исполнитель"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            aria-label="Поиск в VK Музыке"
          />
          <button className="vk-search-button" type="submit" disabled={busy}>
            {busy ? "ПОИСК…" : "НАЙТИ"}
          </button>
        </form>
      </div>
      {(error || collectionError) && (
        <div className="vk-search-notice error" role="alert">
          {error ?? collectionError}
        </div>
      )}
      {page && !error && (
        <div className="vk-search-results">
          <p className="vk-search-meta">
            НАЙДЕНО: {page.total ?? snapshots.length} · ПОКАЗАНО{" "}
            {snapshots.length}
          </p>
          {snapshots.length === 0 ? (
            <p className="vk-search-empty">Ничего не найдено.</p>
          ) : (
            <ul className="vk-search-list">
              {page.tracks.map((track, index) => {
                const snapshot = snapshots[index];
                const state = vkCollectionStateFor(
                  vkLibraryDocument,
                  track.track_ref,
                  track.file_id,
                );
                const key = vkTrackKey(track.track_ref);
                const pending = pendingActions[key];
                const inMyMusic = state.inMyMusic;
                return (
                  <li key={snapshot.id} className="vk-search-row">
                    <ArtworkThumb
                      artworkKey={null}
                      remoteArtworkUrl={track.artwork_url}
                      className="artwork-thumb vk-search-thumb"
                    />
                    <div className="vk-search-row-copy">
                      <span className="vk-search-title">{snapshot.title}</span>
                      <span className="vk-search-artist">
                        {snapshot.artist}
                        {snapshot.album ? ` · ${snapshot.album}` : ""}
                        {track.genre ? ` · ${track.genre}` : ""}
                      </span>
                    </div>
                    <span className="vk-search-duration">
                      {snapshot.durationMs
                        ? formatTrackDuration(snapshot.durationMs)
                        : "--:--"}
                    </span>
                    <span className="vk-search-badge">VK</span>
                    {inMyMusic && (
                      <span className="vk-search-badge in-collection">
                        В МОЕЙ МУЗЫКЕ
                      </span>
                    )}
                    <div className="vk-search-actions">
                      <button
                        type="button"
                        className="vk-search-play"
                        onClick={() => {
                          const all = page.tracks.map(vkTrackToSnapshot);
                          onPlayResults(all, snapshot.id);
                        }}
                      >
                        ИГРАТЬ
                      </button>
                      <button
                        type="button"
                        className="vk-search-add"
                        onClick={() => onEnqueueTrack(snapshot)}
                      >
                        + В ОЧЕРЕДЬ
                      </button>
                      <button
                        type="button"
                        className={
                          inMyMusic
                            ? "vk-search-collection remove"
                            : "vk-search-collection add"
                        }
                        disabled={Boolean(pending)}
                        onClick={() =>
                          inMyMusic
                            ? onRemoveFromMyMusic(track)
                            : onAddToMyMusic(track)
                        }
                      >
                        {pending === "add"
                          ? "ДОБАВЛЯЕМ…"
                          : pending === "remove"
                            ? "УБИРАЕМ…"
                            : inMyMusic
                              ? "УБРАТЬ ИЗ VK"
                              : "В МОЮ МУЗЫКУ"}
                      </button>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      )}
    </section>
  );
}
