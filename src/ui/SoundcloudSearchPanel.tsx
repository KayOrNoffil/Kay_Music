// SC-03 + SC-02B: SoundCloud catalog search and account connection panel.
// Separate source inside Library (never mixed with VK results). No playback,
// queue, likes or playlist actions are exposed here. Tokens and the
// application secret never cross IPC into this component.
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { ArtworkThumb } from "./components/ArtworkThumb";
import { formatTrackDuration } from "../player/library";
import type { TrackSnapshot } from "../player/queue";
import { soundcloudItemToSnapshot } from "../player/soundcloud-library";
import { SoundcloudLibraryPanel } from "./SoundcloudLibraryPanel";
import {
  soundcloudAuthErrorText,
  soundcloudAuthStateLabel,
  type SoundCloudAuthEventDto,
  type SoundCloudAuthStatusDto,
} from "../player/soundcloud-auth";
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
  soundcloudKindCapability,
  soundcloudModeLabel,
  soundcloudSearchKindLabel,
  type SoundCloudProviderStatusDto,
  type SoundCloudSearchKind,
  type SoundCloudSearchPageDto,
} from "../player/soundcloud-catalog";

const SEPARATOR = " · ";
const SOUNDCLOUD_AUTH_EVENT = "soundcloud-auth-changed";

export interface SoundcloudSearchPanelProps {
  onPlayResults?: (snapshots: TrackSnapshot[], selectedId: string) => void;
  onEnqueueTrack?: (snapshot: TrackSnapshot) => void;
}

export function SoundcloudSearchPanel({
  onPlayResults,
  onEnqueueTrack,
}: SoundcloudSearchPanelProps = {}) {
  const [status, setStatus] = useState<SoundCloudProviderStatusDto | null>(null);
  const [statusError, setStatusError] = useState<string | null>(null);
  const [authStatus, setAuthStatus] = useState<SoundCloudAuthStatusDto | null>(
    null,
  );
  const [authBusy, setAuthBusy] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const [kind, setKind] = useState<SoundCloudSearchKind>("tracks");
  const [query, setQuery] = useState("");
  const [page, setPage] = useState<SoundCloudSearchPageDto | null>(null);
  const [busy, setBusy] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const isTauriRuntime =
    typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

  const loadStatus = useCallback(async () => {
    if (!isTauriRuntime) {
      setStatus(null);
      return;
    }
    setStatusError(null);
    try {
      const next = await invoke<SoundCloudProviderStatusDto>(
        "soundcloud_provider_status",
      );
      setStatus(next);
    } catch (cause) {
      setStatus(null);
      setStatusError(soundcloudErrorText(cause));
    }
  }, [isTauriRuntime]);

  const loadAuthStatus = useCallback(async () => {
    if (!isTauriRuntime) {
      setAuthStatus(null);
      return;
    }
    try {
      const next = await invoke<SoundCloudAuthStatusDto>(
        "soundcloud_auth_status",
      );
      setAuthStatus(next);
      if (next.last_error) {
        setAuthError(soundcloudAuthErrorText(next.last_error));
      }
    } catch (cause) {
      setAuthError(soundcloudAuthErrorText(cause));
    }
  }, [isTauriRuntime]);

  useEffect(() => {
    void loadStatus();
    void loadAuthStatus();
  }, [loadStatus, loadAuthStatus]);

  useEffect(() => {
    if (!isTauriRuntime) {
      return;
    }
    let disposed = false;
    let unlisten: UnlistenFn | undefined;
    void listen<SoundCloudAuthEventDto>(SOUNDCLOUD_AUTH_EVENT, (event) => {
      if (disposed) {
        return;
      }
      setAuthBusy(false);
      if (event.payload?.status) {
        setAuthStatus(event.payload.status);
      }
      if (event.payload?.error) {
        setAuthError(soundcloudAuthErrorText(event.payload.error));
      } else {
        setAuthError(null);
      }
      void loadStatus();
    }).then((fn) => {
      if (disposed) {
        fn();
      } else {
        unlisten = fn;
      }
    });
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [isTauriRuntime, loadStatus]);

  const connect = async () => {
    if (!isTauriRuntime) {
      setAuthError("Подключение SoundCloud доступно только в приложении KAY.");
      return;
    }
    setAuthBusy(true);
    setAuthError(null);
    try {
      const next = await invoke<SoundCloudAuthStatusDto>(
        "soundcloud_web_connect",
      );
      setAuthStatus(next);
      if (!next.pending) {
        setAuthBusy(false);
      }
    } catch (cause) {
      setAuthError(soundcloudAuthErrorText(cause));
      setAuthBusy(false);
    }
  };

  const cancelAuth = async () => {
    if (!isTauriRuntime) {
      return;
    }
    setAuthError(null);
    try {
      const next = await invoke<SoundCloudAuthStatusDto>(
        "soundcloud_web_cancel",
      );
      setAuthStatus(next);
    } catch (cause) {
      setAuthError(soundcloudAuthErrorText(cause));
    }
  };

  const disconnect = async () => {
    if (!isTauriRuntime) {
      setAuthError("Отключение SoundCloud доступно только в приложении KAY.");
      return;
    }
    if (
      typeof window !== "undefined" &&
      typeof window.confirm === "function" &&
      !window.confirm(
        "Отключить SoundCloud? Локальная музыка, VK и плейлисты KAY не изменятся.",
      )
    ) {
      return;
    }
    setAuthBusy(true);
    setAuthError(null);
    try {
      const next = await invoke<SoundCloudAuthStatusDto>(
        "soundcloud_disconnect",
      );
      setAuthStatus(next);
      await loadStatus();
    } catch (cause) {
      setAuthError(soundcloudAuthErrorText(cause));
      void loadStatus();
    } finally {
      setAuthBusy(false);
    }
  };

  const authPending = Boolean(authStatus?.pending) || authBusy;
  const blockingNotice = soundcloudBlockingNotice(status);
  const canSearchKind = soundcloudCanSearch(status, kind);

  const selectKind = (nextKind: SoundCloudSearchKind) => {
    setKind(nextKind);
    setPage(null);
    setError(null);
  };

  const search = async (event?: FormEvent) => {
    event?.preventDefault();
    const trimmed = query.trim();
    if (!trimmed) {
      setError("Введите поисковый запрос.");
      return;
    }
    if (!canSearchKind) {
      setError(blockingNotice ?? "Поиск SoundCloud недоступен.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const result = await invoke<SoundCloudSearchPageDto>(
        "soundcloud_provider_search",
        {
          kind,
          query: trimmed,
          offset: 0,
          limit: 25,
        },
      );
      setPage(result);
    } catch (cause) {
      setPage(null);
      setError(soundcloudErrorText(cause));
    } finally {
      setBusy(false);
    }
  };

  const loadMore = async () => {
    if (!page || page.next_offset === null || !canSearchKind || loadingMore) {
      return;
    }
    setLoadingMore(true);
    setError(null);
    try {
      const next = await invoke<SoundCloudSearchPageDto>(
        "soundcloud_provider_search",
        {
          kind,
          query: page.query,
          offset: page.next_offset,
          limit: page.limit,
        },
      );
      setPage((previous) => mergeSoundCloudPage(previous, next));
    } catch (cause) {
      setError(soundcloudErrorText(cause));
    } finally {
      setLoadingMore(false);
    }
  };

  return (
    <section
      className="vk-search-panel sc-search-panel"
      aria-label="Поиск SoundCloud"
    >
      <div className="vk-search-head">
        <div>
          <p className="vk-search-eyebrow">
            SOUNDCLOUD{" "}
            <span className="sc-search-mode">{soundcloudModeLabel(status)}</span>
          </p>
          <p className="vk-search-copy">
            Отдельный источник каталога SoundCloud. Результаты не смешиваются с
            VK и локальной библиотекой; поиск и личная библиотека работают через
            web-сессию, воспроизведение и очередь — через основной Player Core.
          </p>
        </div>
        <form className="vk-search-form" onSubmit={(event) => void search(event)}>
          <input
            className="vk-search-input"
            type="search"
            placeholder="Трек, исполнитель, плейлист или альбом"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            aria-label="Поиск в каталоге SoundCloud"
            disabled={!canSearchKind || busy}
          />
          <button
            className="vk-search-button"
            type="submit"
            disabled={!canSearchKind || busy}
          >
            {busy ? "ПОИСК…" : "НАЙТИ"}
          </button>
        </form>
      </div>

      <div className="sc-auth-strip">
        <div className="sc-auth-copy">
          <span className="sc-auth-label">
            {soundcloudAuthStateLabel(authStatus)}
          </span>
          {authStatus &&
            !authStatus.connected &&
            !authStatus.pending &&
            authStatus.app_configured === false && (
              <span className="sc-auth-hint">
                Локальная настройка приложения SoundCloud не найдена.
              </span>
            )}
          {authStatus &&
            !authStatus.connected &&
            !authStatus.pending &&
            authStatus.reauth_required && (
              <span className="sc-auth-hint">
                Сессия SoundCloud больше недействительна — подключите аккаунт
                заново.
              </span>
            )}
        </div>
        <div className="sc-auth-actions">
          {authStatus?.connected ? (
            <button
              type="button"
              className="vk-search-button"
              onClick={() => void disconnect()}
              disabled={authBusy || authPending}
            >
              {authBusy ? "ОТКЛЮЧЕНИЕ…" : "ОТКЛЮЧИТЬ SOUNDCLOUD"}
            </button>
          ) : (
            <button
              type="button"
              className="vk-search-button"
              onClick={() => void connect()}
              disabled={authPending || authBusy}
            >
              {authPending ? "ПОДКЛЮЧЕНИЕ…" : "ПОДКЛЮЧИТЬ SOUNDCLOUD"}
            </button>
          )}
          {authStatus?.pending && (
            <button
              type="button"
              className="vk-search-button"
              onClick={() => void cancelAuth()}
            >
              ОТМЕНИТЬ
            </button>
          )}
        </div>
      </div>

      {authError && (
        <div className="vk-search-notice error" role="alert">
          {authError}
        </div>
      )}

      <SoundcloudLibraryPanel
        connected={Boolean(authStatus?.connected)}
        onPlayResults={onPlayResults}
        onEnqueueTrack={onEnqueueTrack}
      />

      <div
        className="sc-search-tabs"
        role="tablist"
        aria-label="Раздел поиска SoundCloud"
      >
        {SOUNDCLOUD_SEARCH_KINDS.map((candidate) => {
          const capability = soundcloudKindCapability(status, candidate);
          return (
            <button
              key={candidate}
              type="button"
              role="tab"
              aria-selected={kind === candidate}
              className={
                kind === candidate ? "sc-search-tab active" : "sc-search-tab"
              }
              disabled={!capability && status !== null}
              title={
                capability
                  ? undefined
                  : "Раздел недоступен в выбранном API SoundCloud"
              }
              onClick={() => selectKind(candidate)}
            >
              {soundcloudSearchKindLabel(candidate)}
            </button>
          );
        })}
      </div>

      {blockingNotice && (
        <div className="vk-library-notice warning" role="status">
          <span>{blockingNotice}</span>
        </div>
      )}
      {statusError && (
        <div className="vk-search-notice error" role="alert">
          {statusError}
        </div>
      )}
      {error && (
        <div className="vk-search-notice error" role="alert">
          {error}
        </div>
      )}

      {status && !status.backend && (
        <p className="vk-search-empty">SOUNDCLOUD НЕ НАСТРОЕН</p>
      )}

      {page && !error && (
        <div className="vk-search-results">
          <p className="vk-search-meta">
            {soundcloudSearchKindLabel(page.kind)} · ПОКАЗАНО{" "}
            {page.items.length}
            {typeof page.total === "number" ? ` ИЗ ${page.total}` : ""}
            {page.skipped > 0 ? ` · ПРОПУЩЕНО ${page.skipped}` : ""} ·{" "}
            {page.source === "official" ? "OFFICIAL API" : "UNOFFICIAL WEB API"}
          </p>
          {page.items.length === 0 ? (
            <p className="vk-search-empty">Ничего не найдено.</p>
          ) : (
            <ul className="vk-search-list">
              {page.items.map((item) => {
                const subtitle = soundcloudItemSubtitle(item);
                const meta = soundcloudItemMetaParts(item);
                const artworkUrl = soundcloudItemArtworkUrl(item);
                const durationMs = soundcloudItemDurationMs(item);
                return (
                  <li key={soundcloudItemKey(item)} className="vk-search-row">
                    <ArtworkThumb
                      artworkKey={null}
                      remoteArtworkUrl={artworkUrl}
                      className="artwork-thumb vk-search-thumb"
                    />
                    <div className="vk-search-row-copy">
                      <span className="vk-search-title">
                        {soundcloudItemTitle(item)}
                      </span>
                      {subtitle && (
                        <span className="vk-search-artist">{subtitle}</span>
                      )}
                      {meta.length > 0 && (
                        <span className="sc-search-meta">
                          {meta.join(SEPARATOR)}
                        </span>
                      )}
                    </div>
                    {durationMs !== null && (
                      <span className="vk-search-duration">
                        {formatTrackDuration(durationMs)}
                      </span>
                    )}
                    {item.result_type === "track" && (
                      <div className="sc-row-actions">
                        <button
                          type="button"
                          className="vk-search-button"
                          disabled={!item.data.can_resolve_stream || !onPlayResults}
                          onClick={() => {
                            const snapshot = soundcloudItemToSnapshot(item);
                            if (snapshot && onPlayResults) {
                              onPlayResults([snapshot], snapshot.id);
                            }
                          }}
                        >
                          ▶
                        </button>
                        <button
                          type="button"
                          className="vk-search-button"
                          disabled={!item.data.can_resolve_stream || !onEnqueueTrack}
                          onClick={() => {
                            const snapshot = soundcloudItemToSnapshot(item);
                            if (snapshot && onEnqueueTrack) {
                              onEnqueueTrack(snapshot);
                            }
                          }}
                        >
                          ＋
                        </button>
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
          {page.has_more && page.next_offset !== null && (
            <div className="sc-search-more">
              <button
                type="button"
                className="vk-search-button"
                onClick={() => void loadMore()}
                disabled={loadingMore || !canSearchKind}
              >
                {loadingMore ? "ЗАГРУЗКА…" : "ПОКАЗАТЬ ЕЩЁ"}
              </button>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
