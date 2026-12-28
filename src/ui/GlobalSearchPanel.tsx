// Unified global catalog search (new music): VK and SoundCloud results are
// shown in one view, each result keeps its source badge and provider-specific
// actions. Library search (already added records) lives on the Library page.
import { useState, type FormEvent } from "react";
import { invoke } from "@tauri-apps/api/core";
import type { TrackSnapshot } from "../player/queue";
import { formatTrackDuration } from "../player/library";
import { ArtworkThumb } from "./components/ArtworkThumb";
import {
  vkTrackToSnapshot,
  type VkSearchPageDto,
  type VkTrackDto,
} from "../player/remote-tracks";
import {
  vkCollectionStateFor,
  vkTrackKey,
  type VkActionKind,
  type VkLibraryDocumentDto,
} from "../player/vk-library";
import {
  SOUNDCLOUD_SEARCH_KINDS,
  mergeSoundCloudPage,
  soundcloudBlockingNotice,
  soundcloudCanSearch,
  soundcloudErrorText,
  soundcloudItemArtworkUrl,
  soundcloudItemDurationMs,
  soundcloudItemKey,
  soundcloudItemMetaParts,
  soundcloudItemSubtitle,
  soundcloudItemTitle,
  soundcloudSearchKindLabel,
  type SoundCloudProviderStatusDto,
  type SoundCloudSearchItemDto,
  type SoundCloudSearchKind,
  type SoundCloudSearchPageDto,
} from "../player/soundcloud-catalog";
import {
  soundcloudItemToSnapshot,
  soundcloudPlaylistToSnapshots,
} from "../player/soundcloud-library";
import type { SoundCloudPlaylistDto } from "../player/soundcloud-catalog";

export type GlobalSearchSource = "all" | "vk" | "soundcloud";

export interface GlobalSearchPanelProps {
  vkLibraryDocument: VkLibraryDocumentDto | null;
  vkConnected: boolean;
  pendingVkActions: Record<string, VkActionKind>;
  vkCollectionError: string | null;
  soundcloudStatus: SoundCloudProviderStatusDto | null;
  soundcloudLikedIds: ReadonlySet<string>;
  onAddToVkMyMusic: (track: VkTrackDto) => void;
  onRemoveFromVkMyMusic: (track: VkTrackDto) => void;
  onSoundcloudLikeChanged: (trackId: string, liked: boolean) => Promise<void>;
  onPlaySnapshots: (snapshots: TrackSnapshot[], selectedId: string) => void;
  onEnqueueSnapshot: (snapshot: TrackSnapshot) => void;
  onOpenSoundcloudPlaylist: (playlist: SoundCloudPlaylistDto) => void;
}

const SOURCES: { id: GlobalSearchSource; label: string }[] = [
  { id: "all", label: "ВСЕ ИСТОЧНИКИ" },
  { id: "vk", label: "VK" },
  { id: "soundcloud", label: "SOUNDCLOUD" },
];

export function GlobalSearchPanel(props: GlobalSearchPanelProps) {
  const [source, setSource] = useState<GlobalSearchSource>("all");
  const [kind, setKind] = useState<SoundCloudSearchKind>("tracks");
  const [query, setQuery] = useState("");
  const [vkPage, setVkPage] = useState<VkSearchPageDto | null>(null);
  const [scPage, setScPage] = useState<SoundCloudSearchPageDto | null>(null);
  const [busy, setBusy] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [vkError, setVkError] = useState<string | null>(null);
  const [scError, setScError] = useState<string | null>(null);
  const [likeBusy, setLikeBusy] = useState<string | null>(null);

  const scStatus = props.soundcloudStatus;
  const scBlocking = soundcloudBlockingNotice(scStatus);
  const scCanSearch = soundcloudCanSearch(scStatus, kind);
  const kindSupportedByVk = kind === "tracks";

  const resetResults = () => {
    setVkPage(null);
    setScPage(null);
    setVkError(null);
    setScError(null);
  };

  const selectSource = (next: GlobalSearchSource) => {
    setSource(next);
    resetResults();
  };

  const selectKind = (next: SoundCloudSearchKind) => {
    setKind(next);
    resetResults();
  };

  const search = async (event?: FormEvent) => {
    event?.preventDefault();
    const trimmed = query.trim();
    if (!trimmed) {
      setVkError("Введите запрос для поиска.");
      setScError(null);
      return;
    }
    const wantsVk = (source === "all" || source === "vk") && kindSupportedByVk;
    const searchVk = wantsVk && props.vkConnected;
    const searchSc = source === "all" || source === "soundcloud";
    if (!searchVk && !searchSc) {
      setVkError(
        wantsVk
          ? "VK не подключён. Подключите VK в настройках → Источники."
          : "Выбранный источник не поддерживает этот тип поиска.",
      );
      return;
    }
    setBusy(true);
    resetResults();
    if (wantsVk && !props.vkConnected) {
      setVkError("VK не подключён. Подключите VK в настройках → Источники.");
    }

    const tasks: Promise<void>[] = [];
    if (searchVk) {
      tasks.push(
        (async () => {
          try {
            const result = await invoke<VkSearchPageDto>("vk_provider_search", {
              query: trimmed,
              offset: 0,
            });
            setVkPage(result);
          } catch (cause) {
            setVkError(cause instanceof Error ? cause.message : String(cause));
          }
        })(),
      );
    }
    if (searchSc) {
      tasks.push(
        (async () => {
          if (!soundcloudCanSearch(scStatus, kind)) {
            setScError(
              soundcloudBlockingNotice(scStatus) ??
                "Поиск SoundCloud недоступен. Подключите SoundCloud в настройках → Источники.",
            );
            return;
          }
          try {
            const result = await invoke<SoundCloudSearchPageDto>(
              "soundcloud_provider_search",
              { kind, query: trimmed, offset: 0, limit: 25 },
            );
            setScPage(result);
          } catch (cause) {
            setScError(soundcloudErrorText(cause));
          }
        })(),
      );
    }
    await Promise.allSettled(tasks);
    setBusy(false);
  };

  const loadMoreSoundcloud = async () => {
    if (!scPage || scPage.next_offset === null || loadingMore) {
      return;
    }
    setLoadingMore(true);
    setScError(null);
    try {
      const next = await invoke<SoundCloudSearchPageDto>(
        "soundcloud_provider_search",
        {
          kind: scPage.kind,
          query: scPage.query,
          offset: scPage.next_offset,
          limit: scPage.limit,
        },
      );
      setScPage((previous) =>
        previous ? mergeSoundCloudPage(previous, next) : next,
      );
    } catch (cause) {
      setScError(soundcloudErrorText(cause));
    } finally {
      setLoadingMore(false);
    }
  };

  const toggleLike = async (item: SoundCloudSearchItemDto) => {
    if (item.result_type !== "track") return;
    const trackId = item.data.id;
    const nextLiked = !props.soundcloudLikedIds.has(trackId);
    setLikeBusy(trackId);
    setScError(null);
    try {
      await props.onSoundcloudLikeChanged(trackId, nextLiked);
    } catch (cause) {
      setScError(soundcloudErrorText(cause));
    } finally {
      setLikeBusy(null);
    }
  };

  const vkSnapshots = vkPage ? vkPage.tracks.map(vkTrackToSnapshot) : [];
  const scItems = scPage?.items ?? [];
  const combinedEmpty =
    vkSnapshots.length === 0 && scItems.length === 0 && !busy && !vkError && !scError;
  const showVkColumn = (source === "all" || source === "vk") && kindSupportedByVk;
  const showScColumn = source === "all" || source === "soundcloud";

  return (
    <section className="vk-search-panel global-search-panel" aria-label="Поиск музыки">
      <div className="search-head">
        <div>
          <p className="vk-search-eyebrow">ПОИСК ПО КАТАЛОГАМ</p>
          <p className="vk-search-copy">
            Поиск новой музыки во всех подключённых сервисах. Результаты
            каждого источника сохраняют свой источник и не смешивают ID.
            Уже добавленная музыка ищется в разделе «Библиотека».
          </p>
        </div>
      </div>

      <div className="search-controls">
        <div
          className="library-provider-filter search-source-filter"
          role="group"
          aria-label="Источник поиска"
        >
          {SOURCES.map((item) => (
            <button
              key={item.id}
              type="button"
              className={source === item.id ? "active" : ""}
              aria-pressed={source === item.id}
              onClick={() => selectSource(item.id)}
            >
              {item.label}
            </button>
          ))}
        </div>
        <div
          className="library-mode-switch search-kind-switch"
          role="tablist"
          aria-label="Тип поиска"
        >
          {SOUNDCLOUD_SEARCH_KINDS.map((candidate) => (
            <button
              key={candidate}
              type="button"
              className={kind === candidate ? "active" : ""}
              role="tab"
              aria-selected={kind === candidate}
              onClick={() => selectKind(candidate)}
            >
              {soundcloudSearchKindLabel(candidate)}
            </button>
          ))}
        </div>
        <form className="vk-search-form" onSubmit={(event) => void search(event)}>
          <input
            className="vk-search-input"
            type="search"
            placeholder="Трек, исполнитель, альбом или плейлист"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            aria-label="Поиск музыки по каталогам"
          />
          <button className="vk-search-button" type="submit" disabled={busy}>
            {busy ? "ПОИСК…" : "НАЙТИ"}
          </button>
        </form>
      </div>

      {kind !== "tracks" && source !== "soundcloud" && (
        <div className="vk-library-notice" role="status">
          VK в текущей интеграции поддерживает поиск только треков. Для
          исполнителей, альбомов и плейлистов выберите SoundCloud или «Все
          источники».
        </div>
      )}
      {source !== "soundcloud" && !kindSupportedByVk && (
        <div className="vk-library-notice" role="status">
          Поиск VK по этому типу не выполняется.
        </div>
      )}
      {(source === "all" || source === "vk") &&
        kindSupportedByVk &&
        !props.vkConnected && (
          <div className="vk-library-notice warning" role="status">
            VK не подключён. Подключите VK в настройках → Источники.
          </div>
        )}

      {(vkError || props.vkCollectionError) && (
        <div className="vk-search-notice error" role="alert">
          {vkError ?? props.vkCollectionError}
        </div>
      )}
      {scError && (
        <div className="vk-search-notice error" role="alert">
          {scError}
        </div>
      )}
      {scBlocking && source !== "vk" && scCanSearch && (
        <div className="vk-library-notice warning" role="status">
          {scBlocking}
        </div>
      )}

      {(vkPage || scPage) && (
        <div className="vk-search-results">
          <p className="vk-search-meta">
            {vkPage && (
              <>
                VK: НАЙДЕНО {vkPage.total ?? vkSnapshots.length} · ПОКАЗАНО{" "}
                {vkSnapshots.length}
              </>
            )}
            {vkPage && scPage ? " · " : ""}
            {scPage && (
              <>
                SOUNDCLOUD: ПОКАЗАНО {scItems.length}
                {scPage.total !== null ? ` ИЗ ${scPage.total}` : ""}
              </>
            )}
          </p>
          {combinedEmpty ? (
            <p className="vk-search-empty">Ничего не найдено.</p>
          ) : (
            <ul className="vk-search-list">
              {showVkColumn &&
                vkPage?.tracks.map((track, index) => {
                  const snapshot = vkSnapshots[index];
                  const state = vkCollectionStateFor(
                    props.vkLibraryDocument,
                    track.track_ref,
                    track.file_id,
                  );
                  const key = vkTrackKey(track.track_ref);
                  const pending = props.pendingVkActions[key];
                  const inMyMusic = state.inMyMusic;
                  return (
                    <li key={`vk:${snapshot.id}`} className="vk-search-row">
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
                          onClick={() =>
                            props.onPlaySnapshots(vkSnapshots, snapshot.id)
                          }
                        >
                          ИГРАТЬ
                        </button>
                        <button
                          type="button"
                          className="vk-search-add"
                          onClick={() => props.onEnqueueSnapshot(snapshot)}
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
                              ? props.onRemoveFromVkMyMusic(track)
                              : props.onAddToVkMyMusic(track)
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
              {showScColumn &&
                scItems.map((item) => {
                  const durationMs = soundcloudItemDurationMs(item);
                  const meta = soundcloudItemMetaParts(item);
                  const title = soundcloudItemTitle(item);
                  const subtitle = soundcloudItemSubtitle(item);
                  const track = item.result_type === "track" ? item.data : null;
                  const snapshot = soundcloudItemToSnapshot(item);
                  const liked = track
                    ? props.soundcloudLikedIds.has(track.id)
                    : false;
                  return (
                    <li key={`sc:${soundcloudItemKey(item)}`} className="vk-search-row">
                      <ArtworkThumb
                        artworkKey={null}
                        remoteArtworkUrl={soundcloudItemArtworkUrl(item)}
                        className="artwork-thumb vk-search-thumb"
                      />
                      <div className="vk-search-row-copy">
                        <span className="vk-search-title">{title}</span>
                        {subtitle && (
                          <span className="vk-search-artist">{subtitle}</span>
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
                      <span className="vk-search-badge">SOUNDCLOUD</span>
                      <div className="vk-search-actions">
                        {item.result_type === "track" && snapshot && (
                          <>
                            <button
                              type="button"
                              className="vk-search-play"
                              disabled={!track?.can_resolve_stream}
                              onClick={() =>
                                props.onPlaySnapshots([snapshot], snapshot.id)
                              }
                            >
                              ИГРАТЬ
                            </button>
                            <button
                              type="button"
                              className="vk-search-add"
                              onClick={() => props.onEnqueueSnapshot(snapshot)}
                            >
                              + В ОЧЕРЕДЬ
                            </button>
                            <button
                              type="button"
                              className={
                                liked
                                  ? "vk-search-collection remove"
                                  : "vk-search-collection add"
                              }
                              disabled={likeBusy === track?.id}
                              onClick={() => void toggleLike(item)}
                            >
                              {likeBusy === track?.id
                                ? "…"
                                : liked
                                  ? "УБРАТЬ ИЗ ЛАЙКОВ"
                                  : "В ЛАЙКИ"}
                            </button>
                          </>
                        )}
                        {item.result_type === "playlist" && (
                          <button
                            type="button"
                            className="vk-search-play"
                            onClick={() =>
                              props.onOpenSoundcloudPlaylist(item.data)
                            }
                          >
                            ОТКРЫТЬ
                          </button>
                        )}
                        {item.result_type === "playlist" &&
                          soundcloudPlaylistToSnapshots(item.data).length > 0 && (
                            <button
                              type="button"
                              className="vk-search-add"
                              onClick={() => {
                                const snapshots = soundcloudPlaylistToSnapshots(
                                  item.data,
                                );
                                if (snapshots[0]) {
                                  props.onPlaySnapshots(
                                    snapshots,
                                    snapshots[0].id,
                                  );
                                }
                              }}
                            >
                              ИГРАТЬ
                            </button>
                          )}
                      </div>
                    </li>
                  );
                })}
            </ul>
          )}
          {showScColumn &&
            scPage &&
            scPage.next_offset !== null &&
            scPage.has_more && (
              <div className="sc-search-more">
                <button
                  type="button"
                  className="vk-search-button"
                  disabled={loadingMore}
                  onClick={() => void loadMoreSoundcloud()}
                >
                  {loadingMore ? "ЗАГРУЗКА…" : "ПОКАЗАТЬ ЕЩЁ"}
                </button>
              </div>
            )}
        </div>
      )}

      {!vkPage && !scPage && !busy && !vkError && !scError && (
        <p className="vk-search-empty">
          Введите запрос — KAY ищет по подключённым каталогам, не изменяя вашу
          библиотеку.
        </p>
      )}
    </section>
  );
}
