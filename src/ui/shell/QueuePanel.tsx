import {
  useEffect,
  useRef,
  useState,
  type DragEvent as ReactDragEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
} from "react";
import type { QueueItem, QueueState } from "../../player/queue";
import { formatTrackDuration } from "../../player/library";
import { Button } from "../components/Button";
import { EmptyState } from "../components/EmptyState";
import { IconButton } from "../components/IconButton";
import { CloseIcon } from "./icons";

export interface QueueAddOptions {
  playlists: { id: string; name: string; trackCount: number }[];
  albums: { key: string; album: string; artist: string; trackCount: number }[];
}

export interface QueuePanelProps {
  open: boolean;
  onClose: () => void;
  queueState: QueueState;
  rows: { visible: QueueItem[]; total: number; clipped: number };
  libraryTracksCount: number;
  durations?: ReadonlyMap<string, number | null>;
  renderArtwork?: (item: QueueItem) => ReactNode;
  addOptions?: QueueAddOptions;
  onAddPlaylist?: (playlistId: string) => void;
  onAddAlbum?: (albumKey: string) => void;
  onOpenLibrary?: () => void;
  onOpenPlayer?: () => void;
  onMoveItemTo?: (itemId: string, targetIndex: number) => void;
  onClear: () => void;
  onPlayAll: () => void;
  onPlayItem: (itemId: string) => void;
  onMoveUp: (itemId: string) => void;
  onMoveDown: (itemId: string) => void;
  onRemove: (itemId: string) => void;
}

export function QueuePanel({
  open,
  onClose,
  queueState,
  rows,
  libraryTracksCount,
  durations,
  renderArtwork,
  addOptions,
  onAddPlaylist,
  onAddAlbum,
  onOpenLibrary,
  onOpenPlayer,
  onMoveItemTo,
  onClear,
  onPlayAll,
  onPlayItem,
  onMoveUp,
  onMoveDown,
  onRemove,
}: QueuePanelProps) {
  const panelRef = useRef<HTMLElement>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const addMenuRef = useRef<HTMLDivElement>(null);
  const [addMenuOpen, setAddMenuOpen] = useState(false);
  const [dragItemId, setDragItemId] = useState<string | null>(null);
  const [dropTargetId, setDropTargetId] = useState<string | null>(null);

  useEffect(() => {
    if (!open) {
      previousFocusRef.current?.focus?.();
      previousFocusRef.current = null;
      setAddMenuOpen(false);
      setDragItemId(null);
      setDropTargetId(null);
      return;
    }
    previousFocusRef.current =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
    const frame = requestAnimationFrame(() => {
      panelRef.current?.focus();
    });
    return () => cancelAnimationFrame(frame);
  }, [open]);

  useEffect(() => {
    if (!addMenuOpen) {
      return;
    }
    const handlePointer = (event: PointerEvent) => {
      if (
        addMenuRef.current &&
        event.target instanceof Node &&
        !addMenuRef.current.contains(event.target)
      ) {
        setAddMenuOpen(false);
      }
    };
    document.addEventListener("pointerdown", handlePointer);
    return () => document.removeEventListener("pointerdown", handlePointer);
  }, [addMenuOpen]);

  const handleKeyDown = (event: ReactKeyboardEvent<HTMLElement>) => {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      if (addMenuOpen) {
        setAddMenuOpen(false);
        return;
      }
      onClose();
    }
  };

  const byId = new Map(queueState.items.map((item) => [item.itemId, item]));
  const ordered = queueState.order
    .map((itemId) => byId.get(itemId))
    .filter((item): item is QueueItem => item !== undefined);
  const currentItem = queueState.currentItemId
    ? byId.get(queueState.currentItemId) ?? null
    : null;
  const upNext = currentItem
    ? ordered.slice(queueState.cursor + 1)
    : ordered;
  const visibleUpNext = upNext.slice(0, 300);
  const clipped = Math.max(rows.clipped, upNext.length - visibleUpNext.length);

  const durationLabelFor = (item: QueueItem): string => {
    const ms =
      item.track.durationMs ?? durations?.get(item.track.id) ?? null;
    return ms && ms > 0 ? formatTrackDuration(ms) : "--:--";
  };

  const handleDrop = (event: ReactDragEvent<HTMLLIElement>, targetItemId: string) => {
    event.preventDefault();
    const sourceId = event.dataTransfer.getData("text/plain") || dragItemId;
    setDragItemId(null);
    setDropTargetId(null);
    if (!sourceId || !onMoveItemTo || sourceId === targetItemId) {
      return;
    }
    const sourceIndex = queueState.order.indexOf(sourceId);
    let targetIndex = queueState.order.indexOf(targetItemId);
    if (sourceIndex === -1 || targetIndex === -1) {
      return;
    }
    if (sourceIndex < targetIndex) {
      targetIndex -= 1;
    }
    onMoveItemTo(sourceId, targetIndex);
  };

  return (
    <aside
      ref={panelRef}
      className={open ? "queue-panel open" : "queue-panel"}
      aria-label="Очередь"
      aria-hidden={!open}
      tabIndex={-1}
      onKeyDown={handleKeyDown}
    >
      <div className="queue-panel-head">
        <div>
          <p className="eyebrow">
            ОЧЕРЕДЬ <span>/</span> {queueState.items.length}{" "}
            {queueState.items.length === 1 ? "ТРЕК" : "ТРЕКОВ"}
          </p>
          <h2 className="library-title">ДАЛЕЕ</h2>
        </div>
        <div className="queue-panel-actions">
          <div className="queue-modes" aria-label="Режимы воспроизведения">
            <span
              className={
                queueState.shuffle
                  ? "queue-mode-chip active"
                  : "queue-mode-chip"
              }
            >
              SHUFFLE {queueState.shuffle ? "ON" : "OFF"}
            </span>
            <span
              className={
                queueState.repeat !== "off"
                  ? "queue-mode-chip active"
                  : "queue-mode-chip"
              }
            >
              REPEAT{" "}
              {queueState.repeat === "off"
                ? "OFF"
                : queueState.repeat === "all"
                  ? "ALL"
                  : "ONE"}
            </span>
          </div>
          <div className="queue-add-wrap" ref={addMenuRef}>
            <IconButton
              className="shell-icon-button"
              label="Добавить в очередь"
              tooltip="ДОБАВИТЬ"
              aria-expanded={addMenuOpen}
              aria-haspopup="menu"
              onClick={() => setAddMenuOpen((value) => !value)}
            >
              ＋
            </IconButton>
            {addMenuOpen && (
              <div className="queue-add-menu" role="menu">
                <p className="queue-add-title">ДОБАВИТЬ В ОЧЕРЕДЬ</p>
                {addOptions && addOptions.albums.length > 0 && (
                  <div className="queue-add-section">
                    <p className="queue-add-section-title">АЛЬБОМЫ</p>
                    {addOptions.albums.map((album) => (
                      <button
                        key={album.key}
                        type="button"
                        className="queue-add-item"
                        role="menuitem"
                        onClick={() => {
                          onAddAlbum?.(album.key);
                          setAddMenuOpen(false);
                        }}
                      >
                        <span className="queue-add-item-main">
                          <strong title={album.album}>{album.album}</strong>
                          <span title={album.artist}>{album.artist}</span>
                        </span>
                        <span>{album.trackCount} TRK</span>
                      </button>
                    ))}
                  </div>
                )}
                {addOptions && addOptions.playlists.length > 0 && (
                  <div className="queue-add-section">
                    <p className="queue-add-section-title">ПЛЕЙЛИСТЫ</p>
                    {addOptions.playlists.map((playlist) => (
                      <button
                        key={playlist.id}
                        type="button"
                        className="queue-add-item"
                        role="menuitem"
                        onClick={() => {
                          onAddPlaylist?.(playlist.id);
                          setAddMenuOpen(false);
                        }}
                      >
                        <span className="queue-add-item-main">
                          <strong title={playlist.name}>{playlist.name}</strong>
                        </span>
                        <span>{playlist.trackCount} TRK</span>
                      </button>
                    ))}
                  </div>
                )}
                {!addOptions ||
                (addOptions.albums.length === 0 &&
                  addOptions.playlists.length === 0) ? (
                  <p className="queue-add-empty">
                    Нет доступных альбомов и плейлистов для добавления.
                  </p>
                ) : null}
                {onOpenLibrary && (
                  <button
                    type="button"
                    className="queue-add-item new"
                    role="menuitem"
                    onClick={() => {
                      setAddMenuOpen(false);
                      onOpenLibrary();
                    }}
                  >
                    <span className="queue-add-item-main">
                      <strong>Добавить трек из библиотеки</strong>
                    </span>
                    <span>→</span>
                  </button>
                )}
              </div>
            )}
          </div>
          <Button
            variant="ghost"
            size="sm"
            onClick={onClear}
            disabled={queueState.items.length === 0}
          >
            CLEAR
          </Button>
          <IconButton
            className="shell-icon-button"
            label="Закрыть очередь"
            tooltip="ЗАКРЫТЬ"
            onClick={onClose}
          >
            <CloseIcon />
          </IconButton>
        </div>
      </div>

      <div className="queue-panel-body">
        {queueState.items.length === 0 ? (
          <EmptyState
            title="ОЧЕРЕДЬ ПУСТА"
            copy="Добавьте треки из библиотеки, альбома или плейлиста — воспроизведение списка создаёт очередь."
          >
            <Button onClick={onPlayAll} disabled={libraryTracksCount === 0}>
              PLAY ALL ({libraryTracksCount})
            </Button>
          </EmptyState>
        ) : (
          <>
            {currentItem && (
              <section className="queue-now-playing" aria-label="Сейчас играет">
                <div className="queue-now-head">
                  <p className="queue-section-label">СЕЙЧАС ИГРАЕТ</p>
                  {onOpenPlayer && (
                    <Button variant="ghost" size="sm" onClick={onOpenPlayer}>
                      К ПЛЕЕРУ
                    </Button>
                  )}
                </div>
                <div className="queue-now-card">
                  <span className="queue-row-art">
                    {renderArtwork?.(currentItem)}
                  </span>
                  <div className="queue-now-main" title={currentItem.track.path}>
                    <span className="queue-now-title">{currentItem.track.title}</span>
                    <span className="queue-now-artist">{currentItem.track.artist}</span>
                  </div>
                  <span className="queue-row-duration">
                    {durationLabelFor(currentItem)}
                  </span>
                </div>
              </section>
            )}

            <section className="queue-up-next" aria-label="Далее в очереди">
              <p className="queue-section-label">
                ДАЛЕЕ {upNext.length > 0 ? `/ ${upNext.length}` : ""}
              </p>
              {upNext.length === 0 ? (
                <p className="queue-up-empty">
                  {currentItem
                    ? "После текущего трека очередь пуста."
                    : "Добавьте треки в очередь."}
                </p>
              ) : (
                <ul className="library-list queue-up-list">
                  {visibleUpNext.map((item) => {
                    const orderIndex = queueState.order.indexOf(item.itemId);
                    return (
                      <li
                        key={item.itemId}
                        className={
                          dropTargetId === item.itemId
                            ? "queue-up-row drag-over"
                            : "queue-up-row"
                        }
                        draggable={Boolean(onMoveItemTo)}
                        onDragStart={(event) => {
                          if (!onMoveItemTo) return;
                          setDragItemId(item.itemId);
                          event.dataTransfer.effectAllowed = "move";
                          event.dataTransfer.setData("text/plain", item.itemId);
                        }}
                        onDragOver={(event) => {
                          if (
                            !onMoveItemTo ||
                            !dragItemId ||
                            dragItemId === item.itemId
                          ) {
                            return;
                          }
                          event.preventDefault();
                          event.dataTransfer.dropEffect = "move";
                          setDropTargetId(item.itemId);
                        }}
                        onDragLeave={() =>
                          setDropTargetId((value) =>
                            value === item.itemId ? null : value,
                          )
                        }
                        onDrop={(event) => handleDrop(event, item.itemId)}
                        onDragEnd={() => {
                          setDragItemId(null);
                          setDropTargetId(null);
                        }}
                      >
                        <div className="library-row queue-row">
                          {onMoveItemTo && (
                            <span className="queue-drag-handle" aria-hidden="true">
                              ⋮⋮
                            </span>
                          )}
                          <span className="queue-row-art">
                            {renderArtwork?.(item)}
                          </span>
                          <button
                            type="button"
                            className="library-row-main library-row-main-button"
                            onClick={() => onPlayItem(item.itemId)}
                            title={item.track.path}
                          >
                            <span className="library-row-title">
                              {item.track.title}
                            </span>
                            <span className="library-row-artist">
                              {item.track.artist}
                            </span>
                          </button>
                          <span className="queue-row-duration">
                            {durationLabelFor(item)}
                          </span>
                          <span className="library-row-side queue-row-actions">
                            <span className="queue-controls">
                              <IconButton
                                className="library-row-action"
                                onClick={() => onMoveUp(item.itemId)}
                                disabled={orderIndex <= queueState.cursor}
                                label="Move up"
                                tooltip="MOVE UP"
                              >
                                ▲
                              </IconButton>
                              <IconButton
                                className="library-row-action"
                                onClick={() => onMoveDown(item.itemId)}
                                disabled={
                                  orderIndex === -1 ||
                                  orderIndex >= queueState.order.length - 1
                                }
                                label="Move down"
                                tooltip="MOVE DOWN"
                              >
                                ▼
                              </IconButton>
                              <IconButton
                                className="library-row-action"
                                onClick={() => onRemove(item.itemId)}
                                label="Remove from queue"
                                tooltip="REMOVE"
                              >
                                ✕
                              </IconButton>
                            </span>
                          </span>
                        </div>
                      </li>
                    );
                  })}
                </ul>
              )}
            </section>
          </>
        )}
        {clipped > 0 && (
          <p className="library-status">
            ПОКАЗАНО {visibleUpNext.length} ИЗ {visibleUpNext.length + clipped} —
            CLEAR ИЛИ ПЕРЕСТАВЬТЕ ТРЕКИ
          </p>
        )}
      </div>
    </aside>
  );
}
