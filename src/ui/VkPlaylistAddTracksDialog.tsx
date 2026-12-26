// Dialog for adding VK library tracks to a VK playlist.
import { useMemo, useRef, useState } from "react";
import { ArtworkThumb } from "./components/ArtworkThumb";
import { Button } from "./components/Button";
import { Dialog } from "./components/Dialog";
import { formatTrackDuration } from "../player/library";
import {
  vkLibraryTrackAddRef,
  type VkPlaylistDto,
} from "../player/vk-playlists";
import {
  vkLibraryTrackArtist,
  type VkLibraryTrackDto,
} from "../player/vk-library";

const MAX_VISIBLE = 100;

export interface VkPlaylistAddTracksDialogProps {
  playlist: VkPlaylistDto;
  tracks: readonly VkLibraryTrackDto[];
  pending: boolean;
  onAdd: (track: VkLibraryTrackDto) => void;
  onClose: () => void;
}

export function VkPlaylistAddTracksDialog(
  props: VkPlaylistAddTracksDialogProps,
) {
  const [query, setQuery] = useState("");
  const [addedRefs, setAddedRefs] = useState<Set<string>>(() => new Set());
  const searchRef = useRef<HTMLInputElement>(null);
  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return props.tracks.filter((track) => {
      if (track.in_my_music === false) {
        return false;
      }
      if (!q) {
        return true;
      }
      const artist = vkLibraryTrackArtist(track) ?? "";
      return (
        track.title.toLowerCase().includes(q) ||
        artist.toLowerCase().includes(q) ||
        (track.album?.title ?? "").toLowerCase().includes(q) ||
        (track.genre ?? "").toLowerCase().includes(q)
      );
    });
  }, [props.tracks, query]);
  const visible = filtered.slice(0, MAX_VISIBLE);
  return (
    <Dialog
      labelledBy="vk-playlist-add-title"
      onRequestClose={props.onClose}
      initialFocusRef={searchRef}
      selectInitialFocus
      className="modal-card playlist-add-card"
    >
      <p id="vk-playlist-add-title" className="eyebrow modal-kicker">
        ДОБАВИТЬ ТРЕКИ В VK <span>/</span> {props.playlist.title}
      </p>
      <div className="playlist-add-tools">
        <input
          ref={searchRef}
          type="search"
          className="library-search"
          placeholder="Трек, исполнитель или альбом"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          aria-label="Поиск треков VK для добавления в плейлист"
        />
      </div>
      <div className="playlist-add-list" role="list">
        {visible.length === 0 ? (
          <p className="playlist-add-empty">
            {props.tracks.length === 0
              ? "В VK-библиотеке KAY пока нет треков."
              : "Ничего не найдено по этому запросу."}
          </p>
        ) : (
          visible.map((track) => {
            const refKey = vkLibraryTrackAddRef(track);
            const added = addedRefs.has(refKey);
            return (
              <div className="playlist-add-row" key={track.id} role="listitem">
                <ArtworkThumb
                  artworkKey={null}
                  remoteArtworkUrl={track.artwork_url}
                  className="artwork-thumb playlist-add-thumb"
                />
                <span className="playlist-add-main">
                  <span className="playlist-add-title" title={track.title}>
                    {track.title}
                  </span>
                  <span className="playlist-add-meta">
                    {vkLibraryTrackArtist(track) ?? "UNKNOWN ARTIST"}
                    {track.album?.title ? ` · ${track.album.title}` : ""}
                    {track.genre ? ` · ${track.genre}` : ""}
                  </span>
                </span>
                <span className="playlist-add-duration">
                  {formatTrackDuration(
                    typeof track.duration_sec === "number"
                      ? track.duration_sec * 1000
                      : null,
                  )}
                </span>
                <Button
                  variant={added ? "ghost" : "secondary"}
                  size="sm"
                  disabled={props.pending || added}
                  onClick={() => {
                    props.onAdd(track);
                    setAddedRefs((previous) => {
                      const next = new Set(previous);
                      next.add(refKey);
                      return next;
                    });
                  }}
                  aria-label={`Добавить «${track.title}» в плейлист VK`}
                >
                  {added ? "ДОБАВЛЕНО" : props.pending ? "ДОБАВЛЯЕМ…" : "ДОБАВИТЬ"}
                </Button>
              </div>
            );
          })
        )}
      </div>
      <div className="modal-actions playlist-add-actions">
        <span className="playlist-add-count">
          {filtered.length > visible.length
            ? `Показано ${visible.length} из ${filtered.length} — уточните поиск`
            : `Найдено: ${filtered.length}`}
        </span>
        <Button variant="ghost" onClick={props.onClose}>
          ГОТОВО
        </Button>
      </div>
    </Dialog>
  );
}
