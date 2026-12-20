import { useMemo, useRef, useState } from "react";
import { formatTrackDuration } from "../../player/library";
import { Button } from "./Button";
import { Dialog } from "./Dialog";

export interface PlaylistAddTrackOption {
  id: string;
  title: string;
  artist: string;
  album: string | null;
  durationMs: number | null;
}

export interface PlaylistAddTracksDialogProps {
  playlistName: string;
  tracks: readonly PlaylistAddTrackOption[];
  onAdd: (trackId: string) => void;
  onClose: () => void;
}

function matchesQuery(track: PlaylistAddTrackOption, query: string): boolean {
  const normalized = query.trim().toLowerCase();
  if (!normalized) return true;
  return (
    track.title.toLowerCase().includes(normalized) ||
    track.artist.toLowerCase().includes(normalized) ||
    (track.album ?? "").toLowerCase().includes(normalized)
  );
}

export function PlaylistAddTracksDialog({
  playlistName,
  tracks,
  onAdd,
  onClose,
}: PlaylistAddTracksDialogProps) {
  const [query, setQuery] = useState("");
  const [addedIds, setAddedIds] = useState<Set<string>>(() => new Set());
  const searchRef = useRef<HTMLInputElement>(null);

  const filtered = useMemo(
    () => tracks.filter((track) => matchesQuery(track, query)),
    [tracks, query],
  );

  return (
    <Dialog
      labelledBy="playlist-add-tracks-title"
      onRequestClose={onClose}
      initialFocusRef={searchRef}
      selectInitialFocus
      className="modal-card playlist-add-card"
    >
      <p id="playlist-add-tracks-title" className="eyebrow modal-kicker">
        ДОБАВИТЬ ТРЕКИ <span>/</span> {playlistName}
      </p>
      <div className="playlist-add-tools">
        <input
          ref={searchRef}
          type="search"
          className="library-search"
          placeholder="Трек, исполнитель или альбом"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          aria-label="Поиск треков для добавления в плейлист"
        />
      </div>
      <div className="playlist-add-list" role="list">
        {filtered.length === 0 ? (
          <p className="playlist-add-empty">
            {tracks.length === 0
              ? "В библиотеке пока нет треков."
              : "Ничего не найдено по этому запросу."}
          </p>
        ) : (
          filtered.map((track) => {
            const added = addedIds.has(track.id);
            return (
              <div className="playlist-add-row" key={track.id} role="listitem">
                <span className="playlist-add-main">
                  <span className="playlist-add-title" title={track.title}>
                    {track.title}
                  </span>
                  <span className="playlist-add-meta">
                    {track.artist}
                    {track.album ? ` · ${track.album}` : ""}
                  </span>
                </span>
                <span className="playlist-add-duration">
                  {formatTrackDuration(track.durationMs)}
                </span>
                <Button
                  variant={added ? "ghost" : "secondary"}
                  size="sm"
                  onClick={() => {
                    onAdd(track.id);
                    setAddedIds((previous) => {
                      const next = new Set(previous);
                      next.add(track.id);
                      return next;
                    });
                  }}
                  aria-label={`Добавить «${track.title}» в плейлист`}
                >
                  {added ? "ДОБАВЛЕНО" : "ДОБАВИТЬ"}
                </Button>
              </div>
            );
          })
        )}
      </div>
      <div className="modal-actions playlist-add-actions">
        <span className="playlist-add-count">
          {addedIds.size > 0
            ? `Добавлено: ${addedIds.size}`
            : `Треков в библиотеке: ${tracks.length}`}
        </span>
        <Button variant="ghost" onClick={onClose}>
          ГОТОВО
        </Button>
      </div>
    </Dialog>
  );
}
