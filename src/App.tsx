import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
} from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { getCurrentWebview } from "@tauri-apps/api/webview";
// KAY KINETIC-04 temporary DEV-only diagnostics (no-op unless enabled).
import { kineticDiag } from "./kinetic/kinetic-diagnostics.ts";
import "./styles/tokens.css";
import "./styles/themes.css";
import "./styles/base.css";
import "./styles/motion.css";
import "./App.css";
import "./styles/settings.css";
import "./styles/components.css";
import "./styles/shell.css";
import "./styles/creative.css";
import {
  isAudioFrame,
  isAudioStatus,
  isDemoStatus,
  type AudioFrame,
  type AudioFrameSource,
  type DemoStatus,
  type PlaybackStatus,
} from "./audio-contract";
import {
  LRCLIBClient,
  type LyricsCandidateItem,
} from "./lyrics/lrclib-client";
import {
  LyricsLookupService,
} from "./lyrics/lyrics-lookup.service";
import {
  resolveLyricsDisplay,
  shouldApplyLookupResult,
  type LyricsDisplayState,
} from "./lyrics/lyrics-display";
import {
  applyLyricsPosition,
  buildLyricTimeline,
  createLyricsSyncState,
  type LyricTimeline,
  type LyricsSyncState,
} from "./lyrics/lyrics-timeline";
import { selectLyricsView, type LyricsView } from "./lyrics/lyrics-presentation";
import { parseLrc } from "./lyrics/lrc-parser.ts";
import { buildLyricsRequestContext } from "./lyrics/lyrics-request.ts";
import {
  addCacheEntry,
  getCacheEntry,
  hasUsableLyricsContent,
  removeCacheEntry,
} from "./lyrics/lyrics-cache.ts";
import {
  clearPinnedLyrics,
  getPinnedLyrics,
  setPinnedLyrics,
} from "./lyrics/lyrics-selection.ts";
import { validateSyncedLyricsTiming } from "./lyrics/lyrics-sync-validation.ts";
import {
  resolveLyricSeekPosition,
  type LyricsSeekSelection,
} from "./lyrics/lyrics-seek";
import { LyricsStage } from "./lyrics/LyricsStage";
import {
  getDemoLyricIndex,
  setDemoLyricIndex,
  subscribeDemoLyricIndex,
  useDemoLyricIndex,
} from "./lyrics/demo-lyric-store";
import {
  getLiveLyricIndex,
  setLiveLyricIndex,
  subscribeLiveLyricIndex,
  useLiveLyricIndex,
} from "./lyrics/live-lyric-store";
import { syncLyricsToVisualizer } from "./lyrics/visualizer-sync";
import {
  KineticController,
  type KineticViewSize,
} from "./kinetic";
import { adaptLyricsForKinetic } from "./kinetic/lyrics-adapter";
import { KineticV2Controller } from "./kinetic-v2/kinetic-v2-controller";
import { KineticV2Stage } from "./kinetic-v2/KineticV2Stage";
import { SHOT_IDS, type ShotId } from "./kinetic/shot-types";
import {
  getKineticScene,
  setKineticScene,
  useKineticScene,
} from "./kinetic/kinetic-scene-store";
import {
  readDemoOptions,
  startDemoDriver,
  type DemoDriverHandle,
} from "./kinetic/demo-driver.ts";
import {
  clampSeekPosition,
  fileNameFromPath,
  firstSupportedAudioPath,
  formatPlaybackTime,
  progressPercent,
} from "./playback";
import type { VisualMode } from "./visual-engine-core";
import {
  LIBRARY_RENDER_LIMIT,
  clipVisibleTracks,
  defaultSortDirection,
  displayTrack,
  formatTrackDuration,
  emptyLibraryDocument,
  filterAndSortTracks,
  folderLabel,
  isTrackCurrent,
  isVkStoredTrack,
  librarySummaryRu,
  pluralizeRu,
  withTrackDuration,
  type ImportOutcome,
  type LibraryDocument,
  type LibraryProgress,
  type LibrarySortDirection,
  type LibrarySortKey,
  type StoredTrack,
} from "./player/library";
import { buildArtistCollections, type ArtistCollections } from "./player/artist-groups";
import {
  formatTotalDuration,
  playlistTotalDurationMs,
  sortResolvedPlaylistEntries,
  type PlaylistDetailSortKey,
} from "./player/playlist-view";
import { createQueueState } from "./player/queue";
import {
  DEMO_ACTIVE_LOAD,
  acceptLoadResponse,
  durationOwnerForStatus,
  isDemoStatusForActiveLoad,
  isFrameForActiveLoad,
  isLiveStatusForActiveLoad,
  pendingLiveLoad,
  sameActiveLoad,
  selectActiveTrackState,
  type ActiveLoad,
} from "./player/playback-identity";
import {
  createPlaylistsController,
  type PlaylistController,
  type PlaylistsLoadState,
} from "./player/playlist-controller";
import {
  resolvePlaylistEntries,
  sortPlaylists,
  emptyPlaylistsDocument,
  type Playlist,
  type PlaylistsDocument,
} from "./player/playlists";

import {
  createQueueController,
  type LoadFileResult,
  type QueueController,
} from "./player/queue-controller";
import type { QueueState, TrackSnapshot } from "./player/queue";
import { resolveAlbumArtworkKey } from "./player/artwork-cache";
import {
  albumKeyForTrack,
  buildAlbumCollections,
  buildArtworkByAlbum,
  toTrackSnapshots,
  type AlbumCollections,
} from "./player/album-groups";
import {
  installGlobalKeydown,
  resolveGlobalShortcut,
} from "./ui/keyboard-shortcuts";
import { KayVisualizer } from "./visualizer";
import { Button } from "./ui/components/Button";
import { ConfirmDialog } from "./ui/components/ConfirmDialog";
import { EmptyState } from "./ui/components/EmptyState";
import { IconButton } from "./ui/components/IconButton";
import { ArtworkThumb } from "./ui/components/ArtworkThumb";
import { LyricsCandidatesDialog } from "./ui/components/LyricsCandidatesDialog";
import { PlaylistAddTracksDialog } from "./ui/components/PlaylistAddTracksDialog";
import { PlaylistModal } from "./ui/components/PlaylistModal";
import { Presence } from "./ui/components/Presence";
import { SectionHeader } from "./ui/components/SectionHeader";
import { SettingsPanel } from "./ui/SettingsPanel";
import { GlobalSearchPanel } from "./ui/GlobalSearchPanel";
import { SourcesPanel } from "./ui/SourcesPanel";
import { SoundcloudPlaylistDetail } from "./ui/SoundcloudPlaylistDetail";
import { VkPlaylistDetail } from "./ui/VkPlaylistDetail";
import { VkPlaylistAddTracksDialog } from "./ui/VkPlaylistAddTracksDialog";
import { isVkTrackPath } from "./player/remote-tracks";
import {
  isSoundCloudTrackPath,
  soundcloudPlaylistToSnapshots,
  type SoundCloudLibraryPageDto,
  type SoundCloudLibrarySection,
} from "./player/soundcloud-library";
import {
  LIBRARY_SOURCES,
  countTracksBySource,
  filterTracksBySource,
  soundcloudTrackToStoredTrack,
  type LibrarySourceFilter,
} from "./player/unified-library";
import {
  PLAYLIST_SOURCES,
  UNIFIED_PLAYLIST_SORT_OPTIONS,
  countPlaylistsBySource,
  filterUnifiedPlaylists,
  formatPlaylistDate,
  localPlaylistToUnified,
  playlistSourceLabel,
  sortUnifiedPlaylists,
  soundcloudPlaylistToUnified,
  vkPlaylistToUnified,
  type PlaylistSourceFilter,
  type UnifiedPlaylistSortKey,
} from "./player/unified-playlists";
import {
  soundcloudAuthErrorText,
  type SoundCloudAuthStatusDto,
} from "./player/soundcloud-auth";
import {
  soundcloudErrorText,
  type SoundCloudPlaylistDto,
  type SoundCloudProviderStatusDto,
} from "./player/soundcloud-catalog";
import {
  findVkPlaylist,
  vkLibraryTrackAddRef,
  vkPlaylistToSnapshots,
  type VkPlaylistActionOutcomeDto,
  type VkPlaylistsDocumentDto,
  type VkPlaylistsSyncOutcomeDto,
  type VkPlaylistTracksOutcomeDto,
  type VkPlaylistDto,
} from "./player/vk-playlists";
import {
  vkAuthErrorText,
  type VkAuthPhase,
  type VkWebAuthCompleteDto,
  type VkWebAuthDisconnectDto,
  type VkWebAuthOpenDto,
  type VkWebAuthRefreshDto,
  type VkWebAuthStatusDto,
} from "./player/vk-auth";
import {
  storedTrackToSnapshot,
  vkCollectionStateFor,
  vkLibraryNeedsEnrichment,
  vkLibraryTrackToStoredTrack,
  vkTrackKey,
  type VkActionKind,
  type VkImportProgressDto,
  type VkLibraryAddOutcomeDto,
  type VkEnrichOutcomeDto,
  type VkLibraryDocumentDto,
  type VkLibraryImportOutcomeDto,
  type VkLibraryRemoveOutcomeDto,
} from "./player/vk-library";
import { buildMprisUpdate, type MprisCommand } from "./player/mpris-bridge";
import { prefersReducedMotion } from "./ui/reduced-motion";
import { useVirtualRows } from "./ui/virtual-list";
import {
  CreativeWorkspace,
  type CreativeWorkspaceProps,
} from "./ui/creative/CreativeWorkspace";
import {
  applyCreativeToDocument,
  resolveCreativeVisuals,
  sanitizeCreativeSettings,
  type CreativeSettings,
} from "./ui/creative/creative-settings";
import {
  loadCreativeSettings,
  saveCreativeSettings,
} from "./ui/creative/creative-storage";
import { useAlbumPalette } from "./ui/creative/use-album-palette";
import { AppShell } from "./ui/shell/AppShell";
import { PersistentPlayer } from "./ui/shell/PersistentPlayer";
import { QueuePanel, type QueueAddOptions } from "./ui/shell/QueuePanel";
import { Sidebar, type ShellNavView } from "./ui/shell/Sidebar";
import { Topbar } from "./ui/shell/Topbar";
import {
  loadSidebarCollapsed,
  saveSidebarCollapsed,
} from "./ui/shell/sidebar-storage";
import {
  AddQueueIcon,
  CloseIcon,
  FolderIcon,
  FolderPlusIcon,
  PlayIcon,
  PlayNextIcon,
  PlaylistsIcon,
  QueueIcon,
  RefreshIcon,
  SearchIcon,
  SettingsIcon,
  StudioIcon,
  TagsIcon,
} from "./ui/shell/icons";
import { loadAppearance, saveAppearance } from "./ui/appearance-storage";
import { applyAppearanceToDocument } from "./ui/theme-engine";
import { readVisualThemeFromDocument } from "./ui/visual-theme";
import type { AppearanceSettings } from "./ui/appearance";
import {
  loadLibraryViewPrefs,
  saveLibraryViewPrefs,
  type LibraryViewMode,
  type LibraryViewPrefs,
} from "./ui/library-view-storage";

const TOAST_VISIBLE_MS = 3600;
const TOAST_EXIT_MS = 160;
const TRACK_TITLE = "VIOLET STATIC";
const TRACK_META = "KAY SYNTHETIC SESSION";
const LYRICS = [
  "WE ARE MADE OF LIGHT AND NOISE",
  "EVERY BEAT A SMALL UNIVERSE",
  "HOLD THE MOMENT IN YOUR HANDS",
  "STAY",
  "LET THE VIOLET FILL THE ROOM",
  "WE ARE MADE OF LIGHT AND NOISE",
  "SIGNAL RISING THROUGH THE STATIC",
  "THIS IS ONLY A DEMO SONG",
] as const;
// K2.8.1 diagnostics: the same demo song with enhanced-LRC word timings, so the
// real word-timing path (REAL mode) can be observed in a browser. Lines are
// 3s apart and every word carries its own cue.
const DEMO_ENHANCED_LINE_MS = 3000;
const DEMO_ENHANCED_LRC = [
  [0, "<00:00.00>WE <00:00.35>ARE <00:00.70>MADE <00:01.20>OF <00:01.55>LIGHT <00:02.05>AND <00:02.45>NOISE"],
  [3, "<00:03.00>EVERY <00:03.45>BEAT <00:03.95>A <00:04.20>SMALL <00:04.80>UNIVERSE"],
  [6, "<00:06.00>HOLD <00:06.40>THE <00:06.75>MOMENT <00:07.40>IN <00:07.75>YOUR <00:08.10>HANDS"],
  [9, "<00:09.00>STAY"],
  [12, "<00:12.00>LET <00:12.35>THE <00:12.75>VIOLET <00:13.45>FILL <00:13.85>THE <00:14.20>ROOM"],
  [15, "<00:15.00>WE <00:15.35>ARE <00:15.70>MADE <00:16.20>OF <00:16.55>LIGHT <00:17.05>AND <00:17.45>NOISE"],
  [18, "<00:18.00>SIGNAL <00:18.55>RISING <00:19.20>THROUGH <00:19.80>THE <00:20.15>STATIC"],
  [21, "<00:21.00>THIS <00:21.35>IS <00:21.70>ONLY <00:22.20>A <00:22.50>DEMO <00:22.90>SONG"],
]
  .map(([second, line]) => `[${formatLrcStamp(second as number)}]${line}`)
  .join("\n");

function formatLrcStamp(totalSeconds: number): string {
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = Math.floor(totalSeconds % 60);
  return `${minutes.toString().padStart(2, "0")}:${seconds.toString().padStart(2, "0")}.00`;
}

const DEMO_WORD_TIMINGS = readDemoOptions().wordTimings;
const DEMO_TIMED_LINES = DEMO_WORD_TIMINGS
  ? parseLrc(DEMO_ENHANCED_LRC).lines
  : undefined;

const EMPTY_LYRIC_TIMELINE: LyricTimeline = buildLyricTimeline(undefined);
const SUPPORTED_DROP_LABEL = "WAV · MP3 · FLAC · OGG · M4A";

type LivePhase =
  | "idle"
  | "loading"
  | "playing"
  | "paused"
  | "ended"
  | "ready"
  | "error";

function makeClientId(): string {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) {
    return crypto.randomUUID();
  }
  return `kay-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

function currentLookupFailureState(): "OFFLINE" | "ERROR" {
  return typeof navigator !== "undefined" && navigator.onLine === false
    ? "OFFLINE"
    : "ERROR";
}

function PlaylistArtwork(props: {
  tracks?: readonly {
    artworkKey: string | null;
    fallbackArtworkKey?: string | null;
  }[];
  className?: string;
}) {
  const covers = (props.tracks ?? []).slice(0, 4);
  const count = covers.length;
  return (
    <div
      className={`playlist-artwork count-${count}${
        props.className ? ` ${props.className}` : ""
      }`}
      aria-hidden="true"
    >
      {count === 0 ? (
        <ArtworkThumb
          artworkKey={null}
          fallbackArtworkKey={null}
          className="artwork-thumb playlist-art-cell"
        />
      ) : (
        covers.map((cover, index) => (
          <ArtworkThumb
            key={index}
            artworkKey={cover.artworkKey}
            fallbackArtworkKey={cover.fallbackArtworkKey ?? null}
            className="artwork-thumb playlist-art-cell"
          />
        ))
      )}
    </div>
  );
}

function PlaylistDetail(props: {
  playlist: Playlist;
  currentPath: string | null;
  liveActive: boolean;
  resolved: {
    entryId: string;
    trackId: string;
    track: { id: string; path: string; title: string; artist: string; durationMs: number | null } | null;
  }[];
  artworkForTrack?: (trackId: string) => {
    artworkKey: string | null;
    fallbackArtworkKey: string | null;
  };
  onBack: () => void;
  onEdit: () => void;
  onDelete: () => void;
  onPlayAll: () => void;
  onPlayShuffle: () => void;
  onAddToQueue: () => void;
  onAddTracks: () => void;
  onEntryPlay: (index: number) => void;
  onEntryPlayNext: (index: number) => void;
  onEntryRemove: (entryId: string) => void;
  onEntryMove: (entryId: string, direction: -1 | 1) => void;
}) {
  const [sortKey, setSortKey] = useState<PlaylistDetailSortKey>("manual");
  const available = props.resolved.filter((entry) => entry.track);
  const missing = props.resolved.length - available.length;
  const sorted = useMemo(
    () => sortResolvedPlaylistEntries(props.resolved, sortKey),
    [props.resolved, sortKey],
  );
  const totalDurationMs = useMemo(
    () => playlistTotalDurationMs(props.resolved),
    [props.resolved],
  );
  const heroArtwork = props.resolved.slice(0, 4).map((entry) =>
    props.artworkForTrack?.(entry.trackId) ?? {
      artworkKey: null,
      fallbackArtworkKey: null,
    },
  );
  const sortOptions: { key: PlaylistDetailSortKey; label: string }[] = [
    { key: "manual", label: "ПОРЯДОК" },
    { key: "title", label: "НАЗВАНИЕ" },
    { key: "artist", label: "ИСПОЛНИТЕЛЬ" },
    { key: "duration", label: "ДЛИТЕЛЬНОСТЬ" },
  ];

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
        <PlaylistArtwork tracks={heroArtwork} className="playlist-hero-art" />
        <div className="playlist-hero-copy">
          <p className="eyebrow">
            ПЛЕЙЛИСТ <span>/</span>{" "}
            {pluralizeRu(props.resolved.length, "трек", "трека", "треков")}
            {totalDurationMs > 0 ? ` · ${formatTotalDuration(totalDurationMs)}` : ""}
            {missing > 0
              ? ` · ${pluralizeRu(missing, "недоступен", "недоступны", "недоступны")}`
              : ""}
          </p>
          <h2 className="library-title">{props.playlist.name}</h2>
          {props.playlist.description && (
            <p className="playlist-description">{props.playlist.description}</p>
          )}
        </div>
        <div className="playlist-hero-actions">
          <Button onClick={props.onPlayAll} disabled={available.length === 0}>
            ИГРАТЬ ВСЁ
          </Button>
          <Button
            variant="secondary"
            size="sm"
            onClick={props.onPlayShuffle}
            disabled={available.length === 0}
          >
            СЛУЧАЙНО
          </Button>
          <Button variant="ghost" size="sm" onClick={props.onAddTracks}>
            ДОБАВИТЬ ТРЕКИ
          </Button>
          <Button
            variant="ghost"
            size="sm"
            onClick={props.onAddToQueue}
            disabled={available.length === 0}
          >
            В ОЧЕРЕДЬ
          </Button>
          <Button variant="ghost" size="sm" onClick={props.onEdit}>
            ИЗМЕНИТЬ
          </Button>
          <Button variant="danger" size="sm" onClick={props.onDelete}>
            УДАЛИТЬ
          </Button>
        </div>
      </div>

      {props.resolved.length === 0 ? (
        <EmptyState
          className="compact"
          title="ПЛЕЙЛИСТ ПУСТ"
          copy="Добавьте треки из локальной библиотеки — плейлист сохранится после перезапуска."
        >
          <Button onClick={props.onAddTracks}>ДОБАВИТЬ ТРЕКИ</Button>
        </EmptyState>
      ) : (
        <>
          <div className="playlist-toolbar">
            <span className="playlist-toolbar-label">СОРТИРОВКА</span>
            <div
              className="playlist-sort-switch"
              role="group"
              aria-label="Сортировка треков плейлиста"
            >
              {sortOptions.map((option) => (
                <button
                  key={option.key}
                  type="button"
                  className={sortKey === option.key ? "active" : ""}
                  aria-pressed={sortKey === option.key}
                  onClick={() => setSortKey(option.key)}
                >
                  {option.label}
                </button>
              ))}
            </div>
            {sortKey !== "manual" && (
              <span className="playlist-toolbar-hint">
                Перестановка доступна в ручном порядке
              </span>
            )}
          </div>
          <ul className="library-list playlist-track-list">
            {sorted.map((entry, index) => {
              const originalIndex = props.resolved.findIndex(
                (candidate) => candidate.entryId === entry.entryId,
              );
              const current =
                entry.track !== null &&
                props.currentPath === entry.track.path &&
                props.liveActive;
              const artwork = props.artworkForTrack?.(entry.trackId) ?? {
                artworkKey: null,
                fallbackArtworkKey: null,
              };
              return (
                <li key={entry.entryId}>
                  <div
                    className={[
                      "library-row",
                      "playlist-track-row",
                      current ? "current" : "",
                      entry.track ? "" : "missing",
                    ]
                      .filter(Boolean)
                      .join(" ")}
                  >
                    <ArtworkThumb
                      artworkKey={artwork.artworkKey}
                      fallbackArtworkKey={artwork.fallbackArtworkKey}
                      className="artwork-thumb playlist-thumb"
                    />
                    <button
                      type="button"
                      className="library-row-main library-row-main-button"
                      onClick={() => props.onEntryPlay(Math.max(0, originalIndex))}
                      disabled={!entry.track}
                      title={entry.track?.path ?? "Файл недоступен"}
                    >
                      <span className="library-row-title">
                        {entry.track ? entry.track.title : "НЕДОСТУПЕН"}
                        {!entry.track && (
                          <span className="playlist-missing">MISSING</span>
                        )}
                      </span>
                      <span className="library-row-artist">
                        {entry.track ? entry.track.artist : entry.trackId}
                      </span>
                    </button>
                    <span className="library-row-side playlist-row-actions">
                      {current && <span className="library-now">СЕЙЧАС</span>}
                      <span className="queue-controls">
                        {sortKey === "manual" && (
                          <>
                            <IconButton
                              className="library-row-action"
                              onClick={() =>
                                props.onEntryMove(entry.entryId, -1)
                              }
                              disabled={index === 0}
                              label="Move up"
                              tooltip="MOVE UP"
                            >
                              ▲
                            </IconButton>
                            <IconButton
                              className="library-row-action"
                              onClick={() =>
                                props.onEntryMove(entry.entryId, 1)
                              }
                              disabled={index >= sorted.length - 1}
                              label="Move down"
                              tooltip="MOVE DOWN"
                            >
                              ▼
                            </IconButton>
                          </>
                        )}
                        <IconButton
                          className="library-row-action"
                          onClick={() => {
                            if (entry.track) {
                              props.onEntryPlayNext(
                                Math.max(0, originalIndex),
                              );
                            }
                          }}
                          disabled={!entry.track}
                          label="Play next"
                          tooltip="PLAY NEXT"
                        >
                          ⇥
                        </IconButton>
                        <IconButton
                          className="library-row-action"
                          onClick={() => props.onEntryRemove(entry.entryId)}
                          label="Remove from playlist"
                          tooltip="УБРАТЬ"
                        >
                          ✕
                        </IconButton>
                      </span>
                    </span>
                    <span className="library-row-duration">
                      {entry.track
                        ? formatTrackDuration(entry.track.durationMs)
                        : "—"}
                    </span>
                  </div>
                </li>
              );
            })}
          </ul>
        </>
      )}
    </>
  );
}

const LIBRARY_SORT_OPTIONS: {
  value: string;
  label: string;
  sortKey: LibrarySortKey;
  direction: LibrarySortDirection;
}[] = [
  {
    value: "recent:desc",
    label: "СНАЧАЛА НЕДАВНО ДОБАВЛЕННЫЕ",
    sortKey: "recent",
    direction: "desc",
  },
  {
    value: "recent:asc",
    label: "СНАЧАЛА ДАВНО ДОБАВЛЕННЫЕ",
    sortKey: "recent",
    direction: "asc",
  },
  {
    value: "title:asc",
    label: "НАЗВАНИЕ A–Z",
    sortKey: "title",
    direction: "asc",
  },
  {
    value: "title:desc",
    label: "НАЗВАНИЕ Z–A",
    sortKey: "title",
    direction: "desc",
  },
  {
    value: "artist:asc",
    label: "ПО ИСПОЛНИТЕЛЮ",
    sortKey: "artist",
    direction: "asc",
  },
  {
    value: "album:asc",
    label: "ПО АЛЬБОМУ",
    sortKey: "album",
    direction: "asc",
  },
];

// Stable empty fallbacks so mode-gated memos never allocate on every render.
const EMPTY_ALBUM_COLLECTIONS: AlbumCollections = { albums: [], untagged: [] };
const EMPTY_ARTIST_COLLECTIONS: ArtistCollections = { artists: [] };
const EMPTY_QUEUE_ADD_OPTIONS: QueueAddOptions = { playlists: [], albums: [] };
// Grids and the untagged section are secondary surfaces: cap what is mounted
// (with a visible note) so a huge library cannot create thousands of cards.
const LIBRARY_CARD_RENDER_LIMIT = 120;

// The playback status heartbeat (1 Hz) carries a new position every time.
// Only fields that actually affect the rendered UI may replace the React
// state object; position is consumed through refs/DOM so steady playback no
// longer re-renders the whole application once a second.
function liveStatusUiEqual(
  previous: PlaybackStatus | null,
  next: PlaybackStatus,
): boolean {
  if (previous === null) {
    return false;
  }
  return (
    previous.running === next.running &&
    previous.source === next.source &&
    previous.targetFps === next.targetFps &&
    previous.error === next.error &&
    (previous.ended ?? null) === (next.ended ?? null) &&
    (previous.durationMs ?? null) === (next.durationMs ?? null) &&
    (previous.volume ?? null) === (next.volume ?? null) &&
    (previous.loadId ?? null) === (next.loadId ?? null) &&
    (previous.trackPath ?? null) === (next.trackPath ?? null)
  );
}

// Virtualized tracks list. Keeping the scroll state inside this component
// means scrolling re-renders only the visible rows instead of the whole app
// shell; the parent supplies a stable row renderer.
function LibraryTrackList(props: {
  tracks: readonly StoredTrack[];
  resetKey: string;
  renderRow: (track: StoredTrack, contextTracks: readonly StoredTrack[]) => ReactNode;
}) {
  const listRef = useRef<HTMLUListElement>(null);
  const [rowHeight, setRowHeight] = useState(65);
  const virtualWindow = useVirtualRows({
    count: props.tracks.length,
    rowHeight,
    overscan: 8,
    containerRef: listRef,
    resetKey: props.resetKey,
  });
  const visible = useMemo(
    () => props.tracks.slice(virtualWindow.start, virtualWindow.end),
    [props.tracks, virtualWindow.start, virtualWindow.end],
  );

  // The CSS density tokens own the real row height; measure one rendered row
  // after a density/layout change so the virtual list never drifts.
  useEffect(() => {
    const row = listRef.current?.querySelector<HTMLElement>(".library-row.lib-track");
    if (!row) {
      return;
    }
    const height = row.getBoundingClientRect().height;
    if (height > 20 && Math.abs(height - rowHeight) > 0.5) {
      setRowHeight(height);
    }
  }, [rowHeight, visible.length]);

  return (
    <ul className="library-list" ref={listRef}>
      {virtualWindow.topHeight > 0 && (
        <li
          className="virtual-spacer"
          style={{ height: virtualWindow.topHeight }}
          aria-hidden="true"
        />
      )}
      {visible.map((track) => props.renderRow(track, props.tracks))}
      {virtualWindow.bottomHeight > 0 && (
        <li
          className="virtual-spacer"
          style={{ height: virtualWindow.bottomHeight }}
          aria-hidden="true"
        />
      )}
    </ul>
  );
}

// KAY KINETIC-06: only the visible lyrics stage subscribes to the DEMO line
// index. The root App and the KINETIC canvas are not part of this render.
function DemoLyricsStage({ view }: { view: LyricsView }) {
  const demoLyricIndex = useDemoLyricIndex();

  if (view.kind !== "lines") {
    return <LyricsStage view={view} />;
  }

  const lineCount = view.lines.length;
  const activeIndex =
    lineCount === 0
      ? -1
      : ((Math.trunc(demoLyricIndex) % lineCount) + lineCount) % lineCount;

  return <LyricsStage view={{ ...view, activeIndex }} />;
}

// KAY KINETIC-10: the LIVE active line now lives outside root state. Only the
// visible lyrics stage subscribes and receives the real active index.
function LiveLyricsStage({
  view,
  onSeekLine,
}: {
  view: LyricsView;
  onSeekLine?: (selection: LyricsSeekSelection) => void;
}) {
  const liveLyricIndex = useLiveLyricIndex();

  if (view.kind !== "lines") {
    return <LyricsStage view={view} onSeekLine={onSeekLine} />;
  }

  const lineCount = view.lines.length;
  const activeIndex =
    lineCount === 0
      ? -1
      : Math.min(Math.max(Math.trunc(liveLyricIndex), -1), lineCount - 1);

  return (
    <LyricsStage
      view={{ ...view, activeIndex }}
      onSeekLine={onSeekLine}
    />
  );
}

// KAY KINETIC-10: auto scene changes arrive from the render tick. Only the
// creative workspace needs that scene, so it subscribes without re-rendering
// the root shell, queue and playlist dates.
function KineticWorkspaceStage(
  props: Omit<CreativeWorkspaceProps, "activeScene">,
) {
  const activeKineticScene = useKineticScene();
  return (
    <CreativeWorkspace
      {...props}
      activeScene={props.settings.scenePin ?? activeKineticScene}
    />
  );
}

function App() {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const visualizerRef = useRef<KayVisualizer | null>(null);
  const kineticControllerRef = useRef<KineticController | null>(null);
  const appRef = useRef<HTMLDivElement>(null);
  const progressRef = useRef<HTMLSpanElement>(null);
  const timeRef = useRef<HTMLSpanElement>(null);
  const clientIdRef = useRef("");
  const lastFrameAtRef = useRef(0);
  const invalidFrameRef = useRef(false);
  const activeLoadRef = useRef<ActiveLoad>(DEMO_ACTIVE_LOAD);
  const loadRequestSeqRef = useRef(0);
  const libraryDocRef = useRef<LibraryDocument>(emptyLibraryDocument());
  const vkLibraryDocRef = useRef<VkLibraryDocumentDto | null>(null);
  const vkActionPendingRef = useRef<Record<string, VkActionKind>>({});
  const vkEnrichAttemptedRef = useRef(false);
  const vkEnrichingRef = useRef(false);
  const vkLibraryTracksRef = useRef<StoredTrack[]>([]);
  const persistedDurationsRef = useRef(new Map<string, number>());
  const liveDurationRef = useRef(0);
  const lastLivePositionMsRef = useRef(0);
  const liveLyricIndexRef = useRef(-1);
  const lyricsTimelineRef = useRef<LyricTimeline>(EMPTY_LYRIC_TIMELINE);
  const lyricsSyncRef = useRef<LyricsSyncState>(
    createLyricsSyncState({ source: "DEMO", trackKey: null }, []),
  );
  const seekInFlightRef = useRef(false);
  const initialLibraryViewRef = useRef<LibraryViewPrefs | null>(null);
  if (!initialLibraryViewRef.current) {
    initialLibraryViewRef.current = loadLibraryViewPrefs();
  }
  const initialCreativeRef = useRef<CreativeSettings | null>(null);
  if (!initialCreativeRef.current) {
    initialCreativeRef.current = loadCreativeSettings();
  }
  const librarySearchRef = useRef<HTMLInputElement>(null);
  const rmsFillRef = useRef<HTMLElement>(null);
  const peakFillRef = useRef<HTMLElement>(null);
  const livePositionRef = useRef(0);
  const lastTimeTextRef = useRef<string>("");
  const lastProgressWidthRef = useRef<string>("");
  const libraryTracksRef = useRef<StoredTrack[]>([]);

  const [creative, setCreative] = useState<CreativeSettings>(
    () => initialCreativeRef.current!,
  );
  const [kineticV2Generation, setKineticV2Generation] = useState(0);
  const handleKineticV2Ready = useCallback(() => {
    setKineticV2Generation((generation) => generation + 1);
  }, []);
  const [mode, setMode] = useState<VisualMode>(() =>
    initialCreativeRef.current!.mode === "creative"
      ? "kinetic"
      : initialCreativeRef.current!.lastEverydayView === "lyrics"
        ? "lyrics"
        : "player",
  );
  const modeRef = useRef<VisualMode>(mode);
  modeRef.current = mode;
  const kineticEngineRef = useRef<"v1" | "v2">("v1");
  kineticEngineRef.current = creative.kineticEngine;
  const isPlayingRef = useRef(false);
  const playbackPositionRef = useRef(0);
  const kineticV2ControllerRef = useRef<KineticV2Controller | null>(null);
  const [modeTransition, setModeTransition] = useState<
    "initial" | "quick" | "instant"
  >("initial");
  const applyMode = useCallback(
    (
      nextMode: VisualMode,
      origin: "navigation" | "keyboard" = "navigation",
    ) => {
      if (modeRef.current === nextMode) {
        return;
      }
      modeRef.current = nextMode;
      setModeTransition(origin === "keyboard" ? "instant" : "quick");
      setMode(nextMode);
    },
    [],
  );
  const activeKineticSceneRef = useRef<ShotId | null>(null);
  const [systemReducedMotion, setSystemReducedMotion] = useState<boolean>(
    () =>
      typeof window !== "undefined" &&
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches,
  );
  const [activeSource, setActiveSource] = useState<AudioFrameSource>("DEMO");
  const [activeLoad, setActiveLoadState] = useState<ActiveLoad>(DEMO_ACTIVE_LOAD);
  const [demoPlaying, setDemoPlaying] = useState(false);
  const [livePhase, setLivePhase] = useState<LivePhase>("idle");
  const [liveStatus, setLiveStatus] = useState<PlaybackStatus | null>(null);
  const [trackName, setTrackName] = useState<string | null>(null);
  const [volume, setVolumeLevel] = useState(1);
  const [dragActive, setDragActive] = useState(false);
  const [ipcError, setIpcError] = useState<string | null>(null);
  const [libraryDoc, setLibraryDoc] = useState<LibraryDocument>(
    emptyLibraryDocument,
  );
  const [remoteTracks, setRemoteTracks] = useState<
    Record<string, TrackSnapshot>
  >({});
  const remoteTracksRef = useRef<Record<string, TrackSnapshot>>({});
  const registerRemoteSnapshots = useCallback(
    (snapshots: readonly TrackSnapshot[]) => {
      const relevant = snapshots.filter(
        (snapshot) =>
          isVkTrackPath(snapshot.path) || isSoundCloudTrackPath(snapshot.path),
      );
      if (relevant.length === 0) {
        return;
      }
      const next = { ...remoteTracksRef.current };
      for (const snapshot of relevant) {
        next[snapshot.path] = snapshot;
      }
      remoteTracksRef.current = next;
      setRemoteTracks(next);
    },
    [],
  );
  const [libraryBusy, setLibraryBusy] = useState<string | null>(null);
  const [libraryError, setLibraryError] = useState<string | null>(null);
  const [vkLibraryDoc, setVkLibraryDoc] = useState<VkLibraryDocumentDto | null>(
    null,
  );
  const [vkLibraryLoaded, setVkLibraryLoaded] = useState(false);
  const [vkLibraryError, setVkLibraryError] = useState<string | null>(null);
  const [vkLibraryImporting, setVkLibraryImporting] = useState(false);
  const [vkImportProgress, setVkImportProgress] =
    useState<VkImportProgressDto | null>(null);
  const [vkActionPending, setVkActionPending] = useState<
    Record<string, VkActionKind>
  >({});
  const [vkCollectionError, setVkCollectionError] = useState<string | null>(
    null,
  );
  const [vkEnriching, setVkEnriching] = useState(false);
  const [vkEnrichError, setVkEnrichError] = useState<string | null>(null);
  const [vkAuthPhase, setVkAuthPhase] =
    useState<VkAuthPhase>("connecting");
  const [vkAuthAccountName, setVkAuthAccountName] = useState<string | null>(
    null,
  );
  const [vkAuthError, setVkAuthError] = useState<string | null>(null);
  const [vkAuthBusy, setVkAuthBusy] = useState(false);
  const [vkPlaylistsDoc, setVkPlaylistsDoc] =
    useState<VkPlaylistsDocumentDto | null>(null);
  const [vkPlaylistsLoaded, setVkPlaylistsLoaded] = useState(false);
  const [vkPlaylistsSyncing, setVkPlaylistsSyncing] = useState(false);
  const [vkPlaylistsError, setVkPlaylistsError] = useState<string | null>(null);
  const [vkPlaylistTracksLoading, setVkPlaylistTracksLoading] = useState(false);
  const [openVkPlaylistId, setOpenVkPlaylistId] = useState<string | null>(null);
  const [vkPlaylistPendingAction, setVkPlaylistPendingAction] = useState<
    string | null
  >(null);
  const [vkPlaylistActionError, setVkPlaylistActionError] = useState<
    string | null
  >(null);
  const [vkPlaylistModal, setVkPlaylistModal] = useState<
    { mode: "create" } | { mode: "edit"; playlistId: string } | null
  >(null);
  const [vkPlaylistAddTracksId, setVkPlaylistAddTracksId] = useState<
    string | null
  >(null);
  const vkPlaylistsDocRef = useRef<VkPlaylistsDocumentDto | null>(null);
  const vkPlaylistsSyncingRef = useRef(false);
  const vkPlaylistPendingRef = useRef<string | null>(null);
  const vkPlaylistsAutoSyncRef = useRef(false);
  const [libraryProviderFilter, setLibraryProviderFilter] =
    useState<LibrarySourceFilter>("all");
  const [libraryQuery, setLibraryQuery] = useState("");
  const [libraryMode, setLibraryMode] = useState<LibraryViewMode>(
    () => initialLibraryViewRef.current?.mode ?? "tracks",
  );
  const [openAlbumKey, setOpenAlbumKey] = useState<string | null>(null);
  const [openArtistKey, setOpenArtistKey] = useState<string | null>(null);
  const [librarySort, setLibrarySort] = useState<LibrarySortKey>(
    () => initialLibraryViewRef.current?.sortKey ?? "recent",
  );
  const [librarySortDirection, setLibrarySortDirection] =
    useState<LibrarySortDirection>(
      () => initialLibraryViewRef.current?.sortDirection ?? "desc",
    );
  const [libraryLoaded, setLibraryLoaded] = useState(false);
  const [queueUiState, setQueueUiState] = useState<QueueState>(() =>
    createQueueState(),
  );
  const [queueModesHydrated, setQueueModesHydrated] = useState(false);
  /** Single source of truth: the panels are mutually exclusive views. */
  const [activePanel, setActivePanel] = useState<
    "library" | "search" | "playlists" | "settings" | null
  >(() => {
    const initial = initialCreativeRef.current!;
    if (initial.mode === "everyday") {
      if (initial.lastEverydayView === "library") return "library";
      if (initial.lastEverydayView === "search") return "search";
      if (initial.lastEverydayView === "playlists") return "playlists";
    }
    return null;
  });
  const [queueOpen, setQueueOpen] = useState(false);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(() =>
    loadSidebarCollapsed(),
  );
  const [appearance, setAppearance] = useState<AppearanceSettings>(() =>
    loadAppearance(),
  );
  const [toasts, setToasts] = useState<
    { id: number; message: string; leaving?: boolean }[]
  >([]);
  const [playlistsDoc, setPlaylistsDoc] = useState<PlaylistsDocument>(
    emptyPlaylistsDocument,
  );
  const [playlistsLoadState, setPlaylistsLoadState] = useState<PlaylistsLoadState>("idle");
  /** Which playlist is open in the detail view (null = overview). */
  const [openPlaylistId, setOpenPlaylistId] = useState<string | null>(null);
  const [playlistAddTracksId, setPlaylistAddTracksId] = useState<string | null>(null);
  const [playlistSourceFilter, setPlaylistSourceFilter] =
    useState<PlaylistSourceFilter>("all");
  const [playlistOverviewSort, setPlaylistOverviewSort] =
    useState<UnifiedPlaylistSortKey>("added_desc");
  // SoundCloud source state (provider session; not persisted in library.json).
  const [soundcloudAuthStatus, setSoundcloudAuthStatus] =
    useState<SoundCloudAuthStatusDto | null>(null);
  const [soundcloudProviderStatus, setSoundcloudProviderStatus] =
    useState<SoundCloudProviderStatusDto | null>(null);
  const [soundcloudAuthError, setSoundcloudAuthError] = useState<string | null>(
    null,
  );
  const [soundcloudAuthBusy, setSoundcloudAuthBusy] = useState(false);
  const [soundcloudLibraryTracks, setSoundcloudLibraryTracks] = useState<
    StoredTrack[]
  >([]);
  const [soundcloudPlaylists, setSoundcloudPlaylists] = useState<
    SoundCloudPlaylistDto[]
  >([]);
  const [soundcloudLikedIds, setSoundcloudLikedIds] = useState<Set<string>>(
    () => new Set(),
  );
  const [soundcloudLibraryLoading, setSoundcloudLibraryLoading] =
    useState(false);
  const [soundcloudLibraryError, setSoundcloudLibraryError] = useState<
    string | null
  >(null);
  const [soundcloudLibraryNonce, setSoundcloudLibraryNonce] = useState(0);
  const [openSoundcloudPlaylist, setOpenSoundcloudPlaylist] =
    useState<SoundCloudPlaylistDto | null>(null);
  const [soundcloudPlaylistLoading, setSoundcloudPlaylistLoading] =
    useState(false);
  const [soundcloudPlaylistError, setSoundcloudPlaylistError] = useState<
    string | null
  >(null);
  /** null | { mode: "create" } | { mode: "edit"; playlistId: string } */
  const [playlistModal, setPlaylistModal] = useState<
    { mode: "create" } | { mode: "edit"; playlistId: string } | null
  >(null);
  const [confirmRequest, setConfirmRequest] = useState<{
    title: string;
    message: string;
    confirmLabel?: string;
    cancelLabel?: string;
    danger?: boolean;
    resolve: (ok: boolean) => void;
  } | null>(null);
  const requestConfirm = useCallback(
    (options: {
      title: string;
      message: string;
      confirmLabel?: string;
      cancelLabel?: string;
      danger?: boolean;
    }) =>
      new Promise<boolean>((resolve) => {
        setConfirmRequest({ ...options, resolve });
      }),
    [],
  );
  /** Track id currently showing the add-to-playlist popover (library row). */
  const [addToPlaylistTrackId, setAddToPlaylistTrackId] = useState<string | null>(null);
  const playlistsControllerRef = useRef<PlaylistController | null>(null);
  const addToPlRef = useRef<HTMLDivElement>(null);
  const [volumePinned, setVolumePinned] = useState(false);
  const [volumeHover, setVolumeHover] = useState(false);
  const volumeOpen = volumePinned || volumeHover;
  const queueControllerRef = useRef<QueueController | null>(null);
  const togglePlayRef = useRef<() => void>(() => undefined);
  const pauseLiveRef = useRef<() => void>(() => undefined);
  const resumeLiveRef = useRef<() => void>(() => undefined);
  const stopLiveRef = useRef<() => void>(() => undefined);
  const seekToRef = useRef<(positionMs: number) => void>(() => undefined);
  const livePhaseRef = useRef<LivePhase>("idle");
  const activeSourceRef = useRef<AudioFrameSource>("DEMO");
  const activeTrackPathRef = useRef<string | null>(null);
  const liveStatusRef = useRef<PlaybackStatus | null>(null);
  const lyricsClientRef = useRef<LRCLIBClient | null>(null);
  const lyricsServiceRef = useRef<LyricsLookupService | null>(null);
  if (!lyricsClientRef.current) {
    // One shared long-lived client/service: shared rate limiter, timeout and
    // real in-flight deduplication across effect runs (Batch 5 / QA-016).
    lyricsClientRef.current = new LRCLIBClient({ timeoutMs: 10_000 });
  }
  if (!lyricsServiceRef.current) {
    lyricsServiceRef.current = new LyricsLookupService(lyricsClientRef.current);
  }
  const loadFileRef = useRef<(path: string) => Promise<LoadFileResult>>(
    async (path) => ({ ok: false, path, loadId: null, cancelled: true }),
  );
  const restartTrackRef = useRef<(path: string) => Promise<void>>(async () => undefined);
  const pushToastRef = useRef<(message: string) => void>(() => undefined);
  const [lyricsState, setLyricsState] = useState<LyricsDisplayState>("IDLE");
  const [lyricsPlainText, setLyricsPlainText] = useState("");
  const [lyricsTimeline, setLyricsTimeline] = useState<LyricTimeline>(EMPTY_LYRIC_TIMELINE);
  const [lyricsSourceLabel, setLyricsSourceLabel] = useState("—");
  const [lyricsActiveLrclibId, setLyricsActiveLrclibId] = useState<string | null>(null);
  const [lyricsPinnedId, setLyricsPinnedId] = useState<string | null>(null);
  const [lyricsCandidates, setLyricsCandidates] = useState<LyricsCandidateItem[]>([]);
  const [lyricsCandidatesOpen, setLyricsCandidatesOpen] = useState(false);
  const [lyricsCandidatesLoading, setLyricsCandidatesLoading] = useState(false);
  const [lyricsCandidatesError, setLyricsCandidatesError] = useState<string | null>(null);
  const [lyricsCandidateBusyId, setLyricsCandidateBusyId] = useState<string | null>(null);
  const lyricsCandidatesAbortRef = useRef<AbortController | null>(null);
  const [lyricsReloadNonce, setLyricsReloadNonce] = useState(0);

  const activeTrackPath = activeLoad.source === "LIVE" ? activeLoad.path : null;
  libraryDocRef.current = libraryDoc;
  const vkLibraryTracks = useMemo(
    () => (vkLibraryDoc?.tracks ?? []).map(vkLibraryTrackToStoredTrack),
    [vkLibraryDoc],
  );
  const vkLibraryTrackById = useMemo(
    () =>
      new Map(
        (vkLibraryDoc?.tracks ?? []).map((track) => [track.id, track] as const),
      ),
    [vkLibraryDoc],
  );
  vkLibraryTracksRef.current = vkLibraryTracks;
  vkLibraryDocRef.current = vkLibraryDoc;
  vkActionPendingRef.current = vkActionPending;
  vkPlaylistsDocRef.current = vkPlaylistsDoc;

  useEffect(() => {
    applyAppearanceToDocument(appearance);
  }, [appearance]);

  useEffect(() => {
    saveAppearance(appearance);
  }, [appearance]);

  useEffect(() => {
    saveCreativeSettings(creative);
  }, [creative]);

  useEffect(() => {
    saveSidebarCollapsed(sidebarCollapsed);
  }, [sidebarCollapsed]);

  useEffect(() => {
    saveLibraryViewPrefs({
      sortKey: librarySort,
      sortDirection: librarySortDirection,
      mode: libraryMode,
    });
  }, [librarySort, librarySortDirection, libraryMode]);

  const updateActiveLoad = useCallback((next: ActiveLoad) => {
    activeLoadRef.current = next;
    setActiveLoadState(next);
  }, []);

  const activeTrackSelection = useMemo(
    () => selectActiveTrackState(libraryDoc.tracks, activeTrackPath),
    [libraryDoc.tracks, activeTrackPath],
  );
  const currentLibraryTrack = activeTrackSelection.track;
  const currentVkStoredTrack = useMemo(
    () =>
      activeTrackPath && isVkTrackPath(activeTrackPath)
        ? vkLibraryTracks.find((track) => track.path === activeTrackPath) ?? null
        : null,
    [activeTrackPath, vkLibraryTracks],
  );
  const currentMetadataTrack = currentLibraryTrack ?? currentVkStoredTrack;
  const currentTrackAlbumKey = activeTrackSelection.albumKey;
  const currentQueueItem = queueUiState.items.find(
    (item) => item.itemId === queueUiState.currentItemId,
  );
  const currentRemoteTrack = useMemo(() => {
    if (
      !activeTrackPath ||
      (!isVkTrackPath(activeTrackPath) &&
        !isSoundCloudTrackPath(activeTrackPath))
    ) {
      return null;
    }
    const imported =
      vkLibraryTracks.find((track) => track.path === activeTrackPath) ??
      soundcloudLibraryTracks.find((track) => track.path === activeTrackPath) ??
      null;
    return (
      remoteTracks[activeTrackPath] ??
      (currentQueueItem?.track.path === activeTrackPath
        ? currentQueueItem.track
        : null) ??
      (imported ? storedTrackToSnapshot(imported) : null)
    );
  }, [
    activeTrackPath,
    remoteTracks,
    currentQueueItem,
    vkLibraryTracks,
    soundcloudLibraryTracks,
  ]);
  const isRemoteActive = activeSource === "LIVE" && currentRemoteTrack !== null;
  const activeTitle =
    currentLibraryTrack?.title?.trim() ||
    currentRemoteTrack?.title?.trim() ||
    trackName ||
    TRACK_TITLE;
  const activeArtist =
    currentLibraryTrack?.artist?.trim() ||
    currentRemoteTrack?.artist?.trim() ||
    currentQueueItem?.track.artist ||
    (isRemoteActive
      ? isSoundCloudTrackPath(activeTrackPath)
        ? "SOUNDCLOUD"
        : "VK"
      : "LOCAL FILE");
  const activeAlbum =
    currentLibraryTrack?.album?.trim() ||
    currentRemoteTrack?.album?.trim() ||
    null;

  const measureText = useCallback(
    (text: string, fontSize: number, fontFamily: string) => {
      const c = canvasRef.current;
      if (!c) {
        return { width: 0, height: fontSize * 1.18 };
      }
      const ctx = c.getContext("2d");
      if (!ctx) {
        return { width: 0, height: fontSize * 1.18 };
      }
      const prev = ctx.font;
      ctx.font = `900 ${fontSize}px ${fontFamily}`;
      const m = ctx.measureText(text);
      ctx.font = prev;
      return { width: m.width, height: fontSize * 1.18 };
    },
    [],
  );

  const viewSizeFromCanvas = useCallback((): KineticViewSize | null => {
    const c = canvasRef.current;
    if (!c) {
      return null;
    }
    const rect = c.getBoundingClientRect();
    const dpr = Math.min(3, Math.max(1, window.devicePixelRatio || 1));
    return { width: rect.width, height: rect.height, dpr };
  }, []);

  const refreshVisualTheme = useCallback(() => {
    const visualTheme = readVisualThemeFromDocument();
    const visualizer = visualizerRef.current;
    const controller = kineticControllerRef.current;
    if (visualizer) {
      visualizer.setTheme(visualTheme.canvas);
      visualizer.setKineticTheme(visualTheme.kinetic);
    }
    if (controller) {
      controller.setTheme(visualTheme.kinetic);
      if (visualizer) {
        const size = viewSizeFromCanvas();
        if (size) {
          controller.setViewSize(size);
        }
        visualizer.setKineticRenderState(controller.getRenderState(measureText));
      }
    }
  }, [measureText, viewSizeFromCanvas]);

  const isTauriRuntime =
    typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
  const isPlaying =
    activeSource === "DEMO" ? demoPlaying : livePhase === "playing";
  isPlayingRef.current = isPlaying;
  const durationMs = liveStatus?.durationMs ?? 0;
  const canSeek =
    activeSource === "LIVE" &&
    durationMs > 0 &&
    (livePhase === "playing" || livePhase === "paused");

  const syncProgress = useCallback(
    (positionMs: number | null | undefined, totalMs: number | null | undefined) => {
      if (typeof totalMs === "number" && totalMs > 0) {
        liveDurationRef.current = totalMs;
      }
      if (progressRef.current) {
        const width = `${progressPercent(positionMs, totalMs)}%`;
        if (lastProgressWidthRef.current !== width) {
          lastProgressWidthRef.current = width;
          progressRef.current.style.width = width;
        }
      }
      if (timeRef.current) {
        const text = formatPlaybackTime(positionMs);
        if (lastTimeTextRef.current !== text) {
          lastTimeTextRef.current = text;
          timeRef.current.textContent = text;
        }
      }
    },
    [],
  );

  const commitLiveLyricIndex = useCallback((index: number) => {
    if (liveLyricIndexRef.current === index) return;
    liveLyricIndexRef.current = index;
    setLiveLyricIndex(index);
  }, []);

  const clearLyricsTimeline = useCallback(
    (trackKey: string | null, resetPosition = false) => {
      if (resetPosition) lastLivePositionMsRef.current = 0;
      lyricsTimelineRef.current = EMPTY_LYRIC_TIMELINE;
      setLyricsTimeline(EMPTY_LYRIC_TIMELINE);
      lyricsSyncRef.current = createLyricsSyncState(
        { source: trackKey ? "LIVE" : "DEMO", trackKey },
        [],
        resetPosition ? 0 : lastLivePositionMsRef.current,
      );
      commitLiveLyricIndex(-1);
    },
    [commitLiveLyricIndex],
  );

  const resetLiveLyricsPosition = useCallback(
    (trackKey: string | null) => {
      lastLivePositionMsRef.current = 0;
      const timeline = lyricsTimelineRef.current;
      const lines = timeline.kind === "timed" ? timeline.lines : [];
      lyricsSyncRef.current = createLyricsSyncState(
        { source: trackKey ? "LIVE" : "DEMO", trackKey },
        lines,
        0,
      );
      commitLiveLyricIndex(lyricsSyncRef.current.activeIndex);
    },
    [commitLiveLyricIndex],
  );

  const applyLiveLyricsPosition = useCallback(
    (positionMs: number | null | undefined, authoritative = false) => {
      const active = activeLoadRef.current;
      if (active.source !== "LIVE") return;
      if (typeof positionMs !== "number" || !Number.isFinite(positionMs)) return;
      const trackKey = active.path;
      if (!trackKey) return;

      const timeline = lyricsTimelineRef.current;
      const lines = timeline.kind === "timed" ? timeline.lines : [];
      const nextState = applyLyricsPosition(
        lyricsSyncRef.current,
        { source: "LIVE", trackKey },
        lines,
        positionMs,
        { authoritative },
      );
      lyricsSyncRef.current = nextState;
      if (nextState.source === "LIVE" && nextState.trackKey === trackKey) {
        lastLivePositionMsRef.current = nextState.positionMs;
      }
      commitLiveLyricIndex(nextState.activeIndex);
    },
    [commitLiveLyricIndex],
  );

  const applyLiveStatus = useCallback(
    (status: PlaybackStatus): boolean => {
      if (!isAudioStatus(status) || status.source !== "LIVE") {
        return false;
      }
      if (!isLiveStatusForActiveLoad(activeLoadRef.current, status)) {
        return false;
      }
      if (typeof status.positionMs === "number" && Number.isFinite(status.positionMs)) {
        livePositionRef.current = status.positionMs;
        playbackPositionRef.current = status.positionMs;
      }
      setLiveStatus((previous) => (liveStatusUiEqual(previous, status) ? previous : status));
      if (typeof status.durationMs === "number" && status.durationMs > 0) {
        liveDurationRef.current = status.durationMs;
        const timeline = lyricsTimelineRef.current;
        const lastLine = timeline.lines[timeline.lines.length - 1];
        if (
          timeline.kind === "timed" &&
          lastLine &&
          lastLine.endTime === undefined &&
          status.durationMs / 1000 > lastLine.startTime
        ) {
          const boundedTimeline = buildLyricTimeline(
            { plain: timeline.plain, lines: timeline.lines },
            status.durationMs / 1000,
          );
          lyricsTimelineRef.current = boundedTimeline;
          setLyricsTimeline(boundedTimeline);
        }
      }
      if (typeof status.volume === "number") {
        setVolumeLevel((previous) => (previous === status.volume ? previous : (status.volume as number)));
      }
      syncProgress(status.positionMs, status.durationMs);
      applyLiveLyricsPosition(status.positionMs, true);
      if (status.error) {
        setIpcError(status.error);
      }
      setLivePhase((previous) => {
        if (status.error) {
          return "error";
        }
        if (status.running) {
          return "playing";
        }
        const position = status.positionMs;
        const total = status.durationMs;
        if (
          typeof position === "number" &&
          typeof total === "number" &&
          total > 0 &&
          position >= total
        ) {
          return "ended";
        }
        if (previous === "playing" || previous === "loading") {
          return "ready";
        }
        return previous;
      });
      return true;
    },
    [applyLiveLyricsPosition, syncProgress],
  );

  /**
   * Single entry point for an already-correlated LIVE status: UI state, queue
   * confirmation, duration persistence and KINETIC playback update. Every
   * consumer is behind the same source + loadId gate so a stale status cannot
   * reach any of them.
   */
  const handleLiveStatus = useCallback(
    (status: PlaybackStatus): boolean => {
      if (!applyLiveStatus(status)) {
        return false;
      }
      queueControllerRef.current?.handlePlaybackStatus(status);
      const ownerPath = durationOwnerForStatus(activeLoadRef.current, status);
      if (
        ownerPath !== null &&
        typeof status.durationMs === "number" &&
        Number.isFinite(status.durationMs) &&
        status.durationMs > 0
      ) {
        const durationMs = Math.round(status.durationMs);
        const existing = libraryDocRef.current.tracks.find(
          (track) => track.path === ownerPath,
        );
        if (existing && existing.duration_ms !== durationMs) {
          const applyLocalDuration = () =>
            setLibraryDoc((previous) =>
              withTrackDuration(previous, ownerPath, durationMs),
            );
          if (!isTauriRuntime) {
            applyLocalDuration();
          } else if (
            persistedDurationsRef.current.get(ownerPath) !== durationMs
          ) {
            persistedDurationsRef.current.set(ownerPath, durationMs);
            // Only mirror the duration into frontend state after the targeted
            // backend write succeeds (a failed save must not look successful).
            void invoke<boolean>("library_set_track_duration", {
              path: ownerPath,
              durationMs,
            })
              .then(() => applyLocalDuration())
              .catch(() => {
                if (persistedDurationsRef.current.get(ownerPath) === durationMs) {
                  persistedDurationsRef.current.delete(ownerPath);
                }
              });
          } else {
            applyLocalDuration();
          }
        }
      }
      const kineticCtrl = kineticControllerRef.current;
      if (kineticCtrl) {
        kineticCtrl.updatePlayback({
          source: "LIVE",
          playing: status.running,
          positionMs: status.positionMs ?? 0,
          durationMs: status.durationMs ?? null,
          error: status.error ?? null,
        });
      }
      return true;
    },
    [applyLiveStatus, isTauriRuntime],
  );

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) {
      return;
    }

    const visualTheme = readVisualThemeFromDocument();
    const controller = new KineticController();
    kineticControllerRef.current = controller;
    controller.setTheme(visualTheme.kinetic);
    controller.setScenePin(creative.scenePin);
    controller.setReducedMotion(systemReducedMotion || creative.reduceMotion);
    const size = viewSizeFromCanvas();
    if (size) {
      controller.setViewSize(size);
    }

    const visualizer = new KayVisualizer(canvas, {}, visualTheme.canvas);
    visualizerRef.current = visualizer;
    visualizer.setKineticTheme(visualTheme.kinetic);
    visualizer.setResizeCallback((nextSize) =>
      kineticControllerRef.current?.setViewSize(nextSize),
    );
    if (kineticEngineRef.current === "v1") {
      visualizer.start();
    }
    const initialState = controller.getRenderState(measureText);
    visualizer.setKineticRenderState(initialState);
    const initialScene = initialState.motionPreset as ShotId | null;
    if (initialScene) {
      activeKineticSceneRef.current = initialScene;
      setKineticScene(initialScene);
    }
    visualizer.setKineticTickCallback((nowMs) => {
      const state = controller.tick(nowMs, measureText);
      const shot = state.motionPreset as ShotId | null;
      if (shot && shot !== activeKineticSceneRef.current) {
        activeKineticSceneRef.current = shot;
        setKineticScene(shot);
      }
      if (import.meta.env.DEV) {
        // Dev-only inspection hook used by the visual verification harness.
        (window as unknown as { __kineticState?: unknown }).__kineticState = state;
      }
      return state;
    });

    return () => {
      visualizer.setKineticTickCallback(null);
      visualizer.setResizeCallback(null);
      visualizer.destroy();
      visualizerRef.current = null;
      controller.dispose();
      kineticControllerRef.current = null;
    };
  }, []);

  useEffect(() => {
    const visualTheme = readVisualThemeFromDocument();
    const visualizer = visualizerRef.current;
    const controller = kineticControllerRef.current;
    if (visualizer) {
      visualizer.setTheme(visualTheme.canvas);
      visualizer.setKineticTheme(visualTheme.kinetic);
    }
    if (controller) {
      controller.setTheme(visualTheme.kinetic);
      if (visualizer) {
        const size = viewSizeFromCanvas();
        if (size) {
          controller.setViewSize(size);
        }
        visualizer.setKineticRenderState(controller.getRenderState(measureText));
      }
    }
  }, [appearance, measureText, viewSizeFromCanvas]);

  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
      return;
    }
    const media = window.matchMedia("(prefers-reduced-motion: reduce)");
    setSystemReducedMotion(media.matches);
    const apply = (): void => setSystemReducedMotion(media.matches);
    media.addEventListener?.("change", apply);
    return () => media.removeEventListener?.("change", apply);
  }, []);

  useEffect(() => {
    const controller = kineticControllerRef.current;
    const visualizer = visualizerRef.current;
    if (!controller) {
      return;
    }
    controller.setReducedMotion(systemReducedMotion || creative.reduceMotion);
    controller.setScenePin(creative.scenePin);
    const state = controller.getRenderState(measureText);
    if (visualizer) {
      const size = viewSizeFromCanvas();
      if (size) {
        controller.setViewSize(size);
      }
      visualizer.setKineticRenderState(state);
    }
    const shot = state.motionPreset as ShotId | null;
    activeKineticSceneRef.current = shot;
    setKineticScene(shot);
  }, [
    systemReducedMotion,
    creative.reduceMotion,
    creative.scenePin,
    measureText,
    viewSizeFromCanvas,
  ]);

  useEffect(() => {
    const c = canvasRef.current;
    const ctrl = kineticControllerRef.current;
    const viz = visualizerRef.current;
    if (!c || !ctrl || !viz) {
      return;
    }
    let raf = 0;
    raf = requestAnimationFrame(() => {
      raf = 0;
      const size = viewSizeFromCanvas();
      if (size) {
        ctrl.setViewSize(size);
        viz.setKineticRenderState(ctrl.getRenderState(measureText));
      }
    });
    return () => {
      if (raf) {
        cancelAnimationFrame(raf);
      }
    };
  }, [measureText]);

  useEffect(() => {
    syncLyricsToVisualizer(visualizerRef.current, lyricsPlainText, lyricsState);
  }, [lyricsPlainText, lyricsState]);

  useEffect(() => {
    const controller = kineticControllerRef.current;
    const visualizer = visualizerRef.current;
    if (!controller || !visualizer) {
      return;
    }

    const syncKineticTrack = () => {
      const source = activeSource;
      const timeline = lyricsTimeline;
      const demoIndex = getDemoLyricIndex();
      const activeIndex = source === "LIVE" ? getLiveLyricIndex() : demoIndex;
      const kineticInput = {
        source,
        timeline,
        activeIndex,
        plainText: lyricsPlainText,
        state: lyricsState,
        trackName: source === "LIVE" ? activeTitle : "",
        artistName: source === "LIVE" ? activeArtist : "",
        albumName: source === "LIVE" ? (activeAlbum ?? "") : "",
        trackPath: source === "LIVE" ? activeTrackPath : null,
        loadId: source === "LIVE" ? activeLoad.loadId : null,
        durationMs: liveStatus?.durationMs ?? null,
        demoLines: LYRICS,
        demoTimedLines: DEMO_TIMED_LINES,
        demoIndex,
      };
      controller.updateTrack(kineticInput);
      const size = viewSizeFromCanvas();
      if (size) {
        controller.setViewSize(size);
      }
      visualizer.setKineticRenderState(controller.getRenderState(measureText));
      const v2 = kineticV2ControllerRef.current;
      if (v2) {
        const v2Track = adaptLyricsForKinetic(kineticInput);
        v2.syncTrack(
          v2Track,
          isPlayingRef.current,
          playbackPositionRef.current,
          kineticInput.durationMs,
        );
      }
    };

    syncKineticTrack();
    const unsubscribeDemo = subscribeDemoLyricIndex(syncKineticTrack);
    const unsubscribeLive = subscribeLiveLyricIndex(syncKineticTrack);
    return () => {
      unsubscribeDemo();
      unsubscribeLive();
    };
  }, [
    lyricsPlainText,
    lyricsState,
    lyricsTimeline,
    activeSource,
    trackName,
    activeTrackPath,
    activeLoad.loadId,
    activeTitle,
    activeArtist,
    activeAlbum,
    liveStatus?.durationMs,
    measureText,
    mode,
    creative.kineticEngine,
    kineticV2Generation,
  ]);

  useEffect(() => {
    visualizerRef.current?.setMode(mode);
  }, [mode]);

  // Full-screen panels (library/playlists/settings) sit over the canvas with a
  // large backdrop blur. Half-rate drawing behind them is visually identical
  // and removes the largest source of compositor work while browsing.
  useEffect(() => {
    visualizerRef.current?.setFrameRateCap(activePanel !== null ? 30 : 0);
  }, [activePanel]);

  useEffect(() => {
    const visualizer = visualizerRef.current;
    const v2 = kineticV2ControllerRef.current;
    if (v2) {
      v2.setPlayback(isPlaying, playbackPositionRef.current);
    }
    if (!visualizer) {
      return;
    }
    if (isPlaying && creative.kineticEngine !== "v2") {
      visualizer.start();
    } else {
      visualizer.stop();
    }
  }, [isPlaying, creative.kineticEngine]);

  const startDemo = useCallback(async () => {
    loadRequestSeqRef.current += 1;
    setIpcError(null);
    lastFrameAtRef.current = 0;
    setActiveSource("DEMO");
    updateActiveLoad(DEMO_ACTIVE_LOAD);
    setDemoPlaying(false);
    setLivePhase("idle");
    setLiveStatus(null);
    setTrackName(null);
    liveDurationRef.current = 0;
    livePositionRef.current = 0;
    playbackPositionRef.current = 0;
    syncProgress(0, 0);
    clearLyricsTimeline(null, true);
    setDemoLyricIndex(0);
    visualizerRef.current?.resetAudio();

    if (!isTauriRuntime) {
      setDemoPlaying(true);
      if (kineticEngineRef.current === "v1") {
        visualizerRef.current?.start();
      }
      return;
    }

    try {
      const status = await invoke<DemoStatus>("start_demo_audio", {
        clientId: clientIdRef.current,
      });
      if (activeLoadRef.current.source !== "DEMO") {
        return;
      }
      setDemoPlaying(status.running);
      if (kineticEngineRef.current === "v1") {
        visualizerRef.current?.start();
      }
    } catch (error) {
      if (activeLoadRef.current.source !== "DEMO") {
        return;
      }
      setIpcError(error instanceof Error ? error.message : String(error));
      setDemoPlaying(false);
    }
  }, [clearLyricsTimeline, isTauriRuntime, syncProgress, updateActiveLoad]);

  const pauseDemo = useCallback(async () => {
    setDemoPlaying(false);
    lastFrameAtRef.current = 0;

    if (isTauriRuntime) {
      try {
        await invoke<DemoStatus>("stop_demo_audio", {
          clientId: clientIdRef.current,
        });
      } catch (error) {
        setIpcError(error instanceof Error ? error.message : String(error));
      }
    }
  }, [isTauriRuntime]);

  // ---------- Player Core P1: local music library ----------

  const loadLibrary = useCallback(async () => {
    if (!isTauriRuntime) {
      setLibraryLoaded(true);
      return;
    }
    setLibraryError(null);
    try {
      const document = await invoke<LibraryDocument>("library_get");
      setLibraryDoc(document);
    } catch (error) {
      setLibraryError(
        error instanceof Error ? error.message : String(error),
      );
    } finally {
      setLibraryLoaded(true);
    }
  }, [isTauriRuntime]);

  const loadVkLibrary = useCallback(async () => {
    if (!isTauriRuntime) {
      setVkLibraryLoaded(true);
      return;
    }
    setVkLibraryError(null);
    try {
      const document = await invoke<VkLibraryDocumentDto>("vk_library_get");
      setVkLibraryDoc(document);
    } catch (error) {
      setVkLibraryError(
        error instanceof Error ? error.message : String(error),
      );
    } finally {
      setVkLibraryLoaded(true);
    }
  }, [isTauriRuntime]);

  const enrichVkLibrary = useCallback(async () => {
    if (!isTauriRuntime || vkEnrichingRef.current) {
      return;
    }
    vkEnrichingRef.current = true;
    setVkEnriching(true);
    setVkEnrichError(null);
    try {
      const outcome = await invoke<VkEnrichOutcomeDto>("vk_library_enrich");
      vkLibraryDocRef.current = outcome.document;
      setVkLibraryDoc(outcome.document);
      if (outcome.error) {
        setVkEnrichError(outcome.error);
      }
    } catch (error) {
      setVkEnrichError(error instanceof Error ? error.message : String(error));
    } finally {
      vkEnrichingRef.current = false;
      setVkEnriching(false);
    }
  }, [isTauriRuntime]);

  const importVkLibrary = useCallback(async () => {
    if (!isTauriRuntime) {
      setVkLibraryError("Импорт VK доступен только в приложении KAY.");
      return;
    }
    if (vkLibraryImporting) {
      return;
    }
    setVkLibraryImporting(true);
    setVkLibraryError(null);
    setVkImportProgress(null);
    try {
      const outcome = await invoke<VkLibraryImportOutcomeDto>(
        "vk_library_import",
      );
      setVkLibraryDoc(outcome.document);
      if (outcome.error) {
        setVkLibraryError(outcome.error);
      }
      if (outcome.cancelled) {
        pushToastRef.current("Импорт VK отменён");
      } else if (outcome.error) {
        pushToastRef.current("Импорт VK завершился с ошибкой");
      } else if (outcome.partial) {
        pushToastRef.current(
          `VK: ${outcome.document.tracks.length}${
            outcome.total_reported !== null
              ? ` из ${outcome.total_reported}`
              : ""
          } треков импортировано`,
        );
      } else {
        pushToastRef.current(
          `VK: импортировано ${outcome.document.tracks.length}`,
        );
      }
    } catch (error) {
      setVkLibraryError(
        error instanceof Error ? error.message : String(error),
      );
    } finally {
      setVkLibraryImporting(false);
      setVkImportProgress(null);
    }
  }, [isTauriRuntime, vkLibraryImporting]);

  const cancelVkImport = useCallback(async () => {
    if (!isTauriRuntime) {
      return;
    }
    try {
      await invoke<boolean>("vk_library_cancel");
    } catch {
      // Cancellation is best-effort; the import result still updates UI.
    }
  }, [isTauriRuntime]);

  // ---------- VK Windows UI auth (existing vk_web02 session flow) ----------

  const refreshVkAuthStatus = useCallback(async () => {
    if (!isTauriRuntime) {
      setVkAuthPhase("disconnected");
      return;
    }
    let storedSession = false;
    try {
      const status = await invoke<VkWebAuthStatusDto>("vk_web02_status");
      storedSession = status.keyringHasSession;
    } catch (error) {
      setVkAuthPhase("auth_error");
      setVkAuthError(vkAuthErrorText(error));
      return;
    }
    if (!storedSession) {
      setVkAuthPhase("disconnected");
      setVkAuthAccountName(null);
      setVkAuthError(null);
      return;
    }
    setVkAuthPhase("connecting");
    setVkAuthError(null);
    try {
      const refreshed = await invoke<VkWebAuthRefreshDto>("vk_web02_refresh");
      if (!refreshed.ok) {
        setVkAuthPhase("session_expired");
        setVkAuthAccountName(null);
        return;
      }
      setVkAuthPhase("connected");
      setVkAuthAccountName(refreshed.accountName ?? null);
    } catch (error) {
      setVkAuthPhase("session_expired");
      setVkAuthAccountName(null);
      setVkAuthError(vkAuthErrorText(error));
    }
  }, [isTauriRuntime]);

  const connectVk = useCallback(async () => {
    if (!isTauriRuntime) {
      setVkAuthError("Подключение VK доступно только в приложении KAY.");
      return;
    }
    setVkAuthBusy(true);
    setVkAuthError(null);
    setVkAuthAccountName(null);
    setVkAuthPhase("connecting");
    try {
      await invoke<VkWebAuthOpenDto>("vk_web02_open_auth");
      setVkAuthPhase("awaiting_auth");
      setVkAuthBusy(false);
    } catch (error) {
      setVkAuthPhase("auth_error");
      setVkAuthError(vkAuthErrorText(error));
      setVkAuthBusy(false);
    }
  }, [isTauriRuntime]);

  const cancelVkConnect = useCallback(async () => {
    if (!isTauriRuntime) {
      return;
    }
    setVkAuthBusy(true);
    setVkAuthError(null);
    try {
      await invoke("vk_web02_cancel_auth");
      setVkAuthPhase("disconnected");
    } catch (error) {
      setVkAuthPhase("auth_error");
      setVkAuthError(vkAuthErrorText(error));
    } finally {
      setVkAuthBusy(false);
    }
  }, [isTauriRuntime]);

  const disconnectVk = useCallback(async () => {
    if (!isTauriRuntime) {
      return;
    }
    const confirmed = await requestConfirm({
      title: "ОТКЛЮЧИТЬ VK",
      message:
        "Отключить VK? Локальная музыка, SoundCloud и плейлисты KAY не изменятся. Сохранённые VK-треки останутся в библиотеке KAY.",
      confirmLabel: "ОТКЛЮЧИТЬ",
      danger: true,
    });
    if (!confirmed) {
      return;
    }
    setVkAuthBusy(true);
    setVkAuthError(null);
    try {
      const result = await invoke<VkWebAuthDisconnectDto>(
        "vk_web02_disconnect",
      );
      if (result.connected) {
        setVkAuthPhase("auth_error");
        setVkAuthError(
          "VK не подтвердил отключение сессии. Попробуйте ещё раз.",
        );
      } else {
        setVkAuthPhase("disconnected");
        setVkAuthAccountName(null);
      }
    } catch (error) {
      setVkAuthPhase("auth_error");
      setVkAuthError(vkAuthErrorText(error));
    } finally {
      setVkAuthBusy(false);
    }
  }, [isTauriRuntime, requestConfirm]);

  useEffect(() => {
    void refreshVkAuthStatus();
  }, [refreshVkAuthStatus]);

  // The existing vk_web02 window is isolated and has no event bridge. Poll
  // its completion command until the user finishes VK login or closes it.
  useEffect(() => {
    if (!isTauriRuntime || vkAuthPhase !== "awaiting_auth") {
      return;
    }
    let disposed = false;
    let timer: number | null = null;
    const poll = async () => {
      if (disposed) {
        return;
      }
      try {
        const result = await invoke<VkWebAuthCompleteDto>(
          "vk_web02_complete_auth",
        );
        if (disposed) {
          return;
        }
        if (result.ok) {
          setVkAuthPhase("connected");
          setVkAuthAccountName(result.accountName ?? null);
          setVkAuthError(null);
          setVkAuthBusy(false);
          pushToastRef.current("VK подключён");
          return;
        }
        const status = await invoke<VkWebAuthStatusDto>("vk_web02_status");
        if (disposed) {
          return;
        }
        if (!status.windowOpen) {
          setVkAuthPhase("disconnected");
          setVkAuthBusy(false);
          return;
        }
        timer = window.setTimeout(() => {
          void poll();
        }, 1000);
      } catch (error) {
        if (disposed) {
          return;
        }
        try {
          const status = await invoke<VkWebAuthStatusDto>("vk_web02_status");
          if (!disposed && !status.windowOpen) {
            setVkAuthPhase("disconnected");
            setVkAuthBusy(false);
            return;
          }
        } catch {
          // Fall through to the visible auth error.
        }
        setVkAuthPhase("auth_error");
        setVkAuthError(vkAuthErrorText(error));
        setVkAuthBusy(false);
      }
    };
    timer = window.setTimeout(() => {
      void poll();
    }, 900);
    return () => {
      disposed = true;
      if (timer !== null) {
        window.clearTimeout(timer);
      }
    };
  }, [isTauriRuntime, vkAuthPhase]);

  // ---------- SoundCloud source (session, not persisted in library.json) ----------

  const refreshSoundcloudStatus = useCallback(async () => {
    if (!isTauriRuntime) {
      return;
    }
    try {
      const [providerStatus, authStatus] = await Promise.all([
        invoke<SoundCloudProviderStatusDto>("soundcloud_provider_status"),
        invoke<SoundCloudAuthStatusDto>("soundcloud_auth_status"),
      ]);
      setSoundcloudProviderStatus(providerStatus);
      setSoundcloudAuthStatus(authStatus);
      if (authStatus.last_error) {
        setSoundcloudAuthError(soundcloudAuthErrorText(authStatus.last_error));
      }
    } catch (error) {
      setSoundcloudLibraryError(soundcloudErrorText(error));
    }
  }, [isTauriRuntime]);

  const connectSoundcloud = useCallback(async () => {
    if (!isTauriRuntime) {
      setSoundcloudAuthError(
        "Подключение SoundCloud доступно только в приложении KAY.",
      );
      return;
    }
    setSoundcloudAuthBusy(true);
    setSoundcloudAuthError(null);
    try {
      const next = await invoke<SoundCloudAuthStatusDto>(
        "soundcloud_web_connect",
      );
      setSoundcloudAuthStatus(next);
      if (!next.pending) {
        setSoundcloudAuthBusy(false);
      }
      await refreshSoundcloudStatus();
    } catch (error) {
      setSoundcloudAuthError(soundcloudAuthErrorText(error));
      setSoundcloudAuthBusy(false);
    }
  }, [isTauriRuntime, refreshSoundcloudStatus]);

  const cancelSoundcloudConnect = useCallback(async () => {
    if (!isTauriRuntime) {
      return;
    }
    setSoundcloudAuthError(null);
    try {
      const next = await invoke<SoundCloudAuthStatusDto>(
        "soundcloud_web_cancel",
      );
      setSoundcloudAuthStatus(next);
    } catch (error) {
      setSoundcloudAuthError(soundcloudAuthErrorText(error));
    }
  }, [isTauriRuntime]);

  const disconnectSoundcloud = useCallback(async () => {
    if (!isTauriRuntime) {
      return;
    }
    const confirmed = await requestConfirm({
      title: "ОТКЛЮЧИТЬ SOUNDCLOUD",
      message:
        "Отключить SoundCloud? Локальная музыка, VK и плейлисты KAY не изменятся.",
      confirmLabel: "ОТКЛЮЧИТЬ",
      danger: true,
    });
    if (!confirmed) {
      return;
    }
    setSoundcloudAuthBusy(true);
    setSoundcloudAuthError(null);
    try {
      const next = await invoke<SoundCloudAuthStatusDto>(
        "soundcloud_disconnect",
      );
      setSoundcloudAuthStatus(next);
      setSoundcloudLibraryTracks([]);
      setSoundcloudPlaylists([]);
      setSoundcloudLikedIds(new Set());
      await refreshSoundcloudStatus();
    } catch (error) {
      setSoundcloudAuthError(soundcloudAuthErrorText(error));
      await refreshSoundcloudStatus();
    } finally {
      setSoundcloudAuthBusy(false);
    }
  }, [isTauriRuntime, refreshSoundcloudStatus, requestConfirm]);

  const setSoundcloudTrackLiked = useCallback(
    async (trackId: string, liked: boolean) => {
      if (!isTauriRuntime) {
        return;
      }
      try {
        await invoke("soundcloud_track_like", { trackId, liked });
        setSoundcloudLikedIds((previous) => {
          const next = new Set(previous);
          if (liked) next.add(trackId);
          else next.delete(trackId);
          return next;
        });
        setSoundcloudLibraryNonce((value) => value + 1);
      } catch (error) {
        const message = soundcloudErrorText(error);
        setSoundcloudLibraryError(message);
        throw new Error(message);
      }
    },
    [isTauriRuntime],
  );

  const openSoundcloudPlaylistDetail = useCallback(
    async (playlist: SoundCloudPlaylistDto) => {
      setOpenPlaylistId(null);
      setOpenVkPlaylistId(null);
      setActivePanel("playlists");
      setOpenSoundcloudPlaylist(playlist);
      setSoundcloudPlaylistError(null);
      if (!isTauriRuntime) {
        return;
      }
      setSoundcloudPlaylistLoading(true);
      try {
        const full = await invoke<SoundCloudPlaylistDto>(
          "soundcloud_playlist_get",
          { playlistId: playlist.id },
        );
        setOpenSoundcloudPlaylist((current) =>
          current && current.id === playlist.id ? full : current,
        );
      } catch (error) {
        setSoundcloudPlaylistError(soundcloudErrorText(error));
      } finally {
        setSoundcloudPlaylistLoading(false);
      }
    },
    [isTauriRuntime],
  );

  const refreshSoundcloudPlaylist = useCallback(async () => {
    const current = openSoundcloudPlaylist;
    if (!current || !isTauriRuntime) {
      return;
    }
    setSoundcloudPlaylistLoading(true);
    setSoundcloudPlaylistError(null);
    try {
      const full = await invoke<SoundCloudPlaylistDto>(
        "soundcloud_playlist_get",
        { playlistId: current.id },
      );
      setOpenSoundcloudPlaylist(full);
    } catch (error) {
      setSoundcloudPlaylistError(soundcloudErrorText(error));
    } finally {
      setSoundcloudPlaylistLoading(false);
    }
  }, [isTauriRuntime, openSoundcloudPlaylist]);

  const deleteSoundcloudPlaylist = useCallback(
    async (playlist: SoundCloudPlaylistDto) => {
      const confirmed = await requestConfirm({
        title: "УДАЛИТЬ ПЛЕЙЛИСТ SOUNDCLOUD",
        message: `Удалить плейлист SoundCloud «${playlist.title}»? Это действие изменит ваш аккаунт SoundCloud.`,
        confirmLabel: "УДАЛИТЬ",
        danger: true,
      });
      if (!confirmed || !isTauriRuntime) {
        return;
      }
      try {
        await invoke("soundcloud_playlist_delete", { playlistId: playlist.id });
        setOpenSoundcloudPlaylist(null);
        setSoundcloudPlaylists((previous) =>
          previous.filter((candidate) => candidate.id !== playlist.id),
        );
        setSoundcloudLibraryNonce((value) => value + 1);
        pushToastRef.current("Плейлист SoundCloud удалён");
      } catch (error) {
        setSoundcloudPlaylistError(soundcloudErrorText(error));
      }
    },
    [isTauriRuntime, requestConfirm],
  );

  useEffect(() => {
    void refreshSoundcloudStatus();
  }, [refreshSoundcloudStatus]);

  useEffect(() => {
    if (!isTauriRuntime) {
      return;
    }
    let disposed = false;
    let unlisten: UnlistenFn | undefined;
    void listen<{ status?: SoundCloudAuthStatusDto; error?: string }>(
      "soundcloud-auth-changed",
      (event) => {
        if (disposed) {
          return;
        }
        setSoundcloudAuthBusy(false);
        if (event.payload?.status) {
          setSoundcloudAuthStatus(event.payload.status);
        }
        if (event.payload?.error) {
          setSoundcloudAuthError(
            soundcloudAuthErrorText(event.payload.error),
          );
        } else {
          setSoundcloudAuthError(null);
        }
        void refreshSoundcloudStatus();
      },
    )
      .then((stop) => {
        if (disposed) stop();
        else unlisten = stop;
      })
      .catch(() => undefined);
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [isTauriRuntime, refreshSoundcloudStatus]);

  // Load the SoundCloud personal library into the unified Library/Playlists.
  // Local and VK data are independent; a SoundCloud failure only shows a
  // source-level notice and never hides the other sources.
  useEffect(() => {
    if (!isTauriRuntime) {
      return;
    }
    if (!soundcloudProviderStatus?.connected) {
      setSoundcloudLibraryTracks([]);
      setSoundcloudPlaylists([]);
      setSoundcloudLikedIds(new Set());
      setSoundcloudLibraryLoading(false);
      return;
    }
    let disposed = false;
    setSoundcloudLibraryLoading(true);
    setSoundcloudLibraryError(null);
    void (async () => {
      const stored = new Map<string, StoredTrack>();
      const liked = new Set<string>();
      const playlists = new Map<string, SoundCloudPlaylistDto>();
      try {
        const sections: SoundCloudLibrarySection[] = ["liked", "own_tracks"];
        for (const section of sections) {
          try {
            let offset = 0;
            for (let page = 0; page < 40; page += 1) {
              const data = await invoke<SoundCloudLibraryPageDto>(
                "soundcloud_library_page",
                { section, offset, limit: 25 },
              );
              for (const item of data.items) {
                if (item.result_type !== "track") continue;
                if (section === "liked") liked.add(item.data.id);
                const track = soundcloudTrackToStoredTrack(item.data);
                stored.set(track.id, track);
              }
              if (!data.has_more || data.next_offset === null) break;
              offset = data.next_offset;
            }
          } catch (error) {
            if (section === "liked") {
              setSoundcloudLibraryError(soundcloudErrorText(error));
            }
          }
        }
        if (disposed) return;
        setSoundcloudLikedIds(liked);
        setSoundcloudLibraryTracks([...stored.values()]);
        try {
          let offset = 0;
          for (let page = 0; page < 10; page += 1) {
            const data = await invoke<SoundCloudLibraryPageDto>(
              "soundcloud_library_page",
              { section: "playlists", offset, limit: 25 },
            );
            for (const item of data.items) {
              if (item.result_type !== "playlist") continue;
              playlists.set(item.data.id, item.data);
            }
            if (!data.has_more || data.next_offset === null) break;
            offset = data.next_offset;
          }
        } catch (error) {
          setSoundcloudLibraryError(soundcloudErrorText(error));
        }
        if (disposed) return;
        setSoundcloudPlaylists([...playlists.values()]);
      } finally {
        if (!disposed) setSoundcloudLibraryLoading(false);
      }
    })();
    return () => {
      disposed = true;
    };
  }, [
    isTauriRuntime,
    soundcloudProviderStatus?.connected,
    soundcloudLibraryNonce,
  ]);

  const applyVkPlaylistsDocument = useCallback(
    (document: VkPlaylistsDocumentDto) => {
      vkPlaylistsDocRef.current = document;
      setVkPlaylistsDoc(document);
    },
    [],
  );

  const loadVkPlaylists = useCallback(async () => {
    if (!isTauriRuntime) {
      setVkPlaylistsLoaded(true);
      return;
    }
    setVkPlaylistsError(null);
    try {
      const document = await invoke<VkPlaylistsDocumentDto>("vk_playlists_get");
      applyVkPlaylistsDocument(document);
    } catch (error) {
      setVkPlaylistsError(
        error instanceof Error ? error.message : String(error),
      );
    } finally {
      setVkPlaylistsLoaded(true);
    }
  }, [applyVkPlaylistsDocument, isTauriRuntime]);

  const syncVkPlaylists = useCallback(async () => {
    if (!isTauriRuntime || vkPlaylistsSyncingRef.current) {
      return;
    }
    vkPlaylistsSyncingRef.current = true;
    setVkPlaylistsSyncing(true);
    setVkPlaylistsError(null);
    try {
      const outcome = await invoke<VkPlaylistsSyncOutcomeDto>(
        "vk_playlists_sync",
      );
      applyVkPlaylistsDocument(outcome.document);
      if (outcome.error) {
        setVkPlaylistsError(outcome.error);
      } else {
        pushToastRef.current(
          outcome.partial
            ? `VK: загружено ${outcome.document.playlists.length} плейлистов (частично)`
            : `VK: загружено ${outcome.document.playlists.length} плейлистов`,
        );
      }
    } catch (error) {
      setVkPlaylistsError(
        error instanceof Error ? error.message : String(error),
      );
    } finally {
      vkPlaylistsSyncingRef.current = false;
      setVkPlaylistsSyncing(false);
    }
  }, [applyVkPlaylistsDocument, isTauriRuntime]);

  const syncVkPlaylistTracks = useCallback(
    async (ownerId: number, playlistId: number) => {
      if (!isTauriRuntime || vkPlaylistsSyncingRef.current) {
        return;
      }
      vkPlaylistsSyncingRef.current = true;
      setVkPlaylistTracksLoading(true);
      setVkPlaylistActionError(null);
      try {
        const outcome = await invoke<VkPlaylistTracksOutcomeDto>(
          "vk_playlist_tracks_sync",
          { ownerId, playlistId },
        );
        applyVkPlaylistsDocument(outcome.document);
        if (outcome.error) {
          setVkPlaylistActionError(outcome.error);
        }
      } catch (error) {
        setVkPlaylistActionError(
          error instanceof Error ? error.message : String(error),
        );
      } finally {
        vkPlaylistsSyncingRef.current = false;
        setVkPlaylistTracksLoading(false);
      }
    },
    [applyVkPlaylistsDocument, isTauriRuntime],
  );

  const handleOpenVkPlaylist = useCallback(
    (playlist: VkPlaylistDto) => {
      setOpenPlaylistId(null);
      setOpenVkPlaylistId(playlist.id);
      setVkPlaylistActionError(null);
      const stale =
        !playlist.tracks_complete ||
        !playlist.tracks_synced_at_ms ||
        Date.now() - playlist.tracks_synced_at_ms > 5 * 60 * 1000;
      if (stale) {
        void syncVkPlaylistTracks(playlist.owner_id, playlist.playlist_id);
      }
    },
    [syncVkPlaylistTracks],
  );

  const runVkPlaylistAction = useCallback(
    async (
      label: string,
      work: () => Promise<VkPlaylistActionOutcomeDto>,
    ): Promise<boolean> => {
      if (!isTauriRuntime || vkPlaylistPendingRef.current) {
        return false;
      }
      vkPlaylistPendingRef.current = label;
      setVkPlaylistPendingAction(label);
      setVkPlaylistActionError(null);
      try {
        const outcome = await work();
        applyVkPlaylistsDocument(outcome.document);
        if (outcome.error) {
          setVkPlaylistActionError(outcome.error);
          return false;
        }
        return true;
      } catch (error) {
        setVkPlaylistActionError(
          error instanceof Error ? error.message : String(error),
        );
        pushToastRef.current("Ошибка операции с VK-плейлистом");
        return false;
      } finally {
        vkPlaylistPendingRef.current = null;
        setVkPlaylistPendingAction(null);
      }
    },
    [applyVkPlaylistsDocument, isTauriRuntime],
  );

  const submitVkPlaylistModal = useCallback(
    async (name: string, description: string): Promise<boolean> => {
      if (!vkPlaylistModal) {
        return false;
      }
      const trimmed = name.trim();
      if (!trimmed) {
        return false;
      }
      if (vkPlaylistModal.mode === "create") {
        const ok = await runVkPlaylistAction("create", () =>
          invoke<VkPlaylistActionOutcomeDto>("vk_playlist_create", {
            title: trimmed,
            description: description.trim() || null,
          }),
        );
        if (ok) {
          pushToastRef.current("Плейлист VK создан");
        }
        return ok;
      }
      const playlist = findVkPlaylist(
        vkPlaylistsDocRef.current,
        vkPlaylistModal.playlistId,
      );
      if (!playlist) {
        return false;
      }
      const ok = await runVkPlaylistAction("update", () =>
        invoke<VkPlaylistActionOutcomeDto>("vk_playlist_update", {
          ownerId: playlist.owner_id,
          playlistId: playlist.playlist_id,
          title: trimmed,
          description: description.trim() || null,
        }),
      );
      if (ok) {
        pushToastRef.current("Плейлист VK обновлён");
      }
      return ok;
    },
    [runVkPlaylistAction, vkPlaylistModal],
  );

  const addTrackToVkPlaylist = useCallback(
    async (playlist: VkPlaylistDto, track: { ref: string; title: string }) => {
      const ok = await runVkPlaylistAction("add-track", () =>
        invoke<VkPlaylistActionOutcomeDto>("vk_playlist_add_track", {
          ownerId: playlist.owner_id,
          playlistId: playlist.playlist_id,
          trackRef: track.ref,
        }),
      );
      if (ok) {
        pushToastRef.current(`Добавлено в плейлист VK: ${track.title}`);
      }
    },
    [runVkPlaylistAction],
  );

  const removeTrackFromVkPlaylist = useCallback(
    async (playlist: VkPlaylistDto, index: number) => {
      const track = playlist.tracks[index];
      if (!track) {
        return;
      }
      const confirmed = await requestConfirm({
        title: "УБРАТЬ ТРЕК ИЗ ПЛЕЙЛИСТА VK",
        message: `Убрать «${track.title}» из плейлиста VK «${playlist.title}»? Трек останется в «Моей музыке» и в KAY.`,
        confirmLabel: "УБРАТЬ",
        danger: true,
      });
      if (!confirmed) {
        return;
      }
      const ok = await runVkPlaylistAction("remove-track", () =>
        invoke<VkPlaylistActionOutcomeDto>("vk_playlist_remove_track", {
          ownerId: playlist.owner_id,
          playlistId: playlist.playlist_id,
          index,
        }),
      );
      if (ok) {
        pushToastRef.current("Трек убран из плейлиста VK");
      }
    },
    [requestConfirm, runVkPlaylistAction],
  );

  const moveTrackInVkPlaylist = useCallback(
    async (playlist: VkPlaylistDto, index: number, direction: -1 | 1) => {
      const target = index + direction;
      if (target < 0 || target >= playlist.tracks.length) {
        return;
      }
      await runVkPlaylistAction("reorder-track", () =>
        invoke<VkPlaylistActionOutcomeDto>("vk_playlist_reorder_track", {
          ownerId: playlist.owner_id,
          playlistId: playlist.playlist_id,
          fromIndex: index,
          toIndex: target,
        }),
      );
    },
    [runVkPlaylistAction],
  );

  const deleteVkPlaylist = useCallback(
    async (playlist: VkPlaylistDto) => {
      const confirmed = await requestConfirm({
        title: "УДАЛИТЬ ПЛЕЙЛИСТ VK",
        message: `Удалить плейлист VK «${playlist.title}»? Локальные плейлисты KAY, файлы и библиотека не изменятся.`,
        confirmLabel: "УДАЛИТЬ",
        danger: true,
      });
      if (!confirmed) {
        return;
      }
      const ok = await runVkPlaylistAction("delete", () =>
        invoke<VkPlaylistActionOutcomeDto>("vk_playlist_delete", {
          ownerId: playlist.owner_id,
          playlistId: playlist.playlist_id,
        }),
      );
      if (ok) {
        setOpenVkPlaylistId(null);
        pushToastRef.current("Плейлист VK удалён");
      }
    },
    [requestConfirm, runVkPlaylistAction],
  );

  const playVkPlaylist = useCallback(
    (playlist: VkPlaylistDto, shuffled = false) => {
      const snapshots = vkPlaylistToSnapshots(playlist);
      if (snapshots.length === 0) {
        return;
      }
      registerRemoteSnapshots(snapshots);
      if (shuffled) {
        queueControllerRef.current?.playShuffled(snapshots);
      } else {
        queueControllerRef.current?.playAll(snapshots);
      }
    },
    [registerRemoteSnapshots],
  );

  const addVkPlaylistToQueue = useCallback(
    (playlist: VkPlaylistDto) => {
      const snapshots = vkPlaylistToSnapshots(playlist);
      if (snapshots.length === 0) {
        return;
      }
      registerRemoteSnapshots(snapshots);
      queueControllerRef.current?.enqueueTracks(snapshots, "add-to-queue");
      pushToastRef.current(`Добавлено в очередь: ${playlist.title}`);
    },
    [registerRemoteSnapshots],
  );

  const addTrackToVkMyMusic = useCallback(
    async (
      trackRef: { owner_id: number; audio_id: number },
      fileId?: string | null,
    ) => {
      if (!isTauriRuntime) {
        setVkCollectionError("Управление VK доступно только в приложении KAY.");
        return;
      }
      const key = vkTrackKey(trackRef);
      if (vkActionPendingRef.current[key]) {
        return;
      }
      const currentDoc = vkLibraryDocRef.current;
      if (
        currentDoc &&
        vkCollectionStateFor(currentDoc, trackRef, fileId).inMyMusic
      ) {
        pushToastRef.current("Трек уже в Моей музыке VK");
        return;
      }
      const withPending = { ...vkActionPendingRef.current, [key]: "add" as const };
      vkActionPendingRef.current = withPending;
      setVkActionPending(withPending);
      setVkCollectionError(null);
      try {
        const outcome = await invoke<VkLibraryAddOutcomeDto>("vk_collection_add", {
          trackRef: `${trackRef.owner_id}:${trackRef.audio_id}`,
          fileId: fileId ?? null,
        });
        vkLibraryDocRef.current = outcome.document;
        setVkLibraryDoc(outcome.document);
        pushToastRef.current(
          outcome.already_added
            ? "Трек уже в Моей музыке VK"
            : "Добавлено в Мою музыку VK",
        );
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        setVkCollectionError(`Не удалось добавить в Мою музыку VK: ${message}`);
        pushToastRef.current("Не удалось добавить трек в VK");
      } finally {
        const next = { ...vkActionPendingRef.current };
        delete next[key];
        vkActionPendingRef.current = next;
        setVkActionPending(next);
      }
    },
    [isTauriRuntime],
  );

  const removeTrackFromVkMyMusic = useCallback(
    async (
      trackRef: { owner_id: number; audio_id: number },
      fileId?: string | null,
      title?: string | null,
    ) => {
      if (!isTauriRuntime) {
        setVkCollectionError("Управление VK доступно только в приложении KAY.");
        return;
      }
      const key = vkTrackKey(trackRef);
      if (vkActionPendingRef.current[key]) {
        return;
      }
      const currentDoc = vkLibraryDocRef.current;
      if (
        currentDoc &&
        !vkCollectionStateFor(currentDoc, trackRef, fileId).inMyMusic
      ) {
        pushToastRef.current("Трека нет в Моей музыке VK");
        return;
      }
      const withPending = {
        ...vkActionPendingRef.current,
        [key]: "remove" as const,
      };
      vkActionPendingRef.current = withPending;
      setVkActionPending(withPending);
      setVkCollectionError(null);
      try {
        const label = title?.trim() || "этот трек";
        const confirmed = await requestConfirm({
          title: "УБРАТЬ ИЗ МОЕЙ МУЗЫКИ VK",
          message: `Убрать «${label}» из «Моей музыки» VK? Локальные файлы KAY, очередь и плейлисты не изменятся.`,
          confirmLabel: "УБРАТЬ",
          danger: true,
        });
        if (!confirmed) {
          return;
        }
        const outcome = await invoke<VkLibraryRemoveOutcomeDto>(
          "vk_collection_remove",
          {
            trackRef: `${trackRef.owner_id}:${trackRef.audio_id}`,
            fileId: fileId ?? null,
          },
        );
        vkLibraryDocRef.current = outcome.document;
        setVkLibraryDoc(outcome.document);
        pushToastRef.current(
          outcome.removed
            ? "Убрано из Моей музыки VK"
            : "Трека уже нет в Моей музыке VK",
        );
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        setVkCollectionError(`Не удалось убрать из Моей музыки VK: ${message}`);
        pushToastRef.current("Не удалось убрать трек из VK");
      } finally {
        const next = { ...vkActionPendingRef.current };
        delete next[key];
        vkActionPendingRef.current = next;
        setVkActionPending(next);
      }
    },
    [isTauriRuntime, requestConfirm],
  );

  const importFolders = useCallback(
    async (folders: readonly string[]) => {
      if (!isTauriRuntime || folders.length === 0) {
        return;
      }
      setLibraryError(null);
      setLibraryBusy("СКАНИРОВАНИЕ…");
      try {
        let lastAdded = 0;
        for (const folder of folders) {
          const outcome = await invoke<ImportOutcome>(
            "library_import_folder",
            { folder },
          );
          setLibraryDoc(outcome.document);
          lastAdded = outcome.added;
          if (outcome.issues.length > 0) {
            setLibraryError(
              `${pluralizeRu(outcome.issues.length, "путь", "пути", "путей")} не удалось прочитать`,
            );
          }
        }
        setLibraryBusy(
          lastAdded > 0
            ? `ДОБАВЛЕНО ${pluralizeRu(lastAdded, "трек", "трека", "треков")}`
            : "БИБЛИОТЕКА АКТУАЛЬНА",
        );
      } catch (error) {
        setLibraryBusy(null);
        setLibraryError(
          error instanceof Error ? error.message : String(error),
        );
      }
    },
    [isTauriRuntime],
  );

  const addMusicFolders = useCallback(async () => {
    if (!isTauriRuntime) {
      setLibraryError("Импорт папок доступен только в приложении KAY.");
      return;
    }
    try {
      const folders = await invoke<string[]>("pick_music_folders");
      await importFolders(folders);
    } catch (error) {
      setLibraryError(error instanceof Error ? error.message : String(error));
    }
  }, [importFolders, isTauriRuntime]);

  const rescanLibrary = useCallback(async () => {
    if (!isTauriRuntime) {
      return;
    }
    setLibraryError(null);
    setLibraryBusy("СКАНИРОВАНИЕ…");
    try {
      const outcome = await invoke<ImportOutcome>("library_rescan");
      setLibraryDoc(outcome.document);
      setLibraryBusy(
        outcome.added + outcome.updated + outcome.removed > 0
          ? `+${outcome.added} / ~${outcome.updated} / -${outcome.removed}`
          : "БИБЛИОТЕКА АКТУАЛЬНА",
      );
    } catch (error) {
      setLibraryBusy(null);
      setLibraryError(error instanceof Error ? error.message : String(error));
    }
  }, [isTauriRuntime]);

  const rereadLibraryTags = useCallback(async () => {
    if (!isTauriRuntime) {
      return;
    }
    setLibraryError(null);
    setLibraryBusy("ЧТЕНИЕ ТЕГОВ…");
    try {
      const document = await invoke<LibraryDocument>(
        "library_reread_metadata",
        {},
      );
      setLibraryDoc(document);
      setLibraryBusy("ТЕГИ ОБНОВЛЕНЫ");
    } catch (error) {
      setLibraryBusy(null);
      setLibraryError(error instanceof Error ? error.message : String(error));
    }
  }, [isTauriRuntime]);

  const removeMusicFolder = useCallback(
    async (folder: string) => {
      if (!isTauriRuntime) {
        return;
      }
      const confirmed = await requestConfirm({
        title: "УБРАТЬ ПАПКУ",
        message: `Убрать папку «${folder}» и все её треки из библиотеки?`,
        confirmLabel: "УБРАТЬ",
        danger: true,
      });
      if (!confirmed) {
        return;
      }
      setLibraryError(null);
      try {
        const document = await invoke<LibraryDocument>(
          "library_remove_folder",
          { folder },
        );
        setLibraryDoc(document);
      } catch (error) {
        setLibraryError(error instanceof Error ? error.message : String(error));
      }
    },
    [isTauriRuntime, requestConfirm],
  );

  const allLibraryTracks = useMemo(
    () => [...libraryDoc.tracks, ...vkLibraryTracks, ...soundcloudLibraryTracks],
    [libraryDoc.tracks, vkLibraryTracks, soundcloudLibraryTracks],
  );
  const librarySourceCounts = useMemo(
    () => countTracksBySource(allLibraryTracks),
    [allLibraryTracks],
  );
  const providerFilteredTracks = useMemo(
    () => filterTracksBySource(allLibraryTracks, libraryProviderFilter),
    [allLibraryTracks, libraryProviderFilter],
  );

  const libraryTracks = useMemo(
    () =>
      filterAndSortTracks(
        providerFilteredTracks,
        libraryQuery,
        librarySort,
        librarySortDirection,
      ),
    [providerFilteredTracks, libraryQuery, librarySort, librarySortDirection],
  );

  // QA-024: real albums only; untagged tracks stay in a separate list and are
  // never merged into a fake "UNKNOWN ALBUM".
  const allAlbumCollections = useMemo(
    () => buildAlbumCollections(providerFilteredTracks),
    [providerFilteredTracks],
  );
  const albumCollections = useMemo(
    () =>
      libraryMode === "albums"
        ? buildAlbumCollections(libraryTracks)
        : EMPTY_ALBUM_COLLECTIONS,
    [libraryMode, libraryTracks],
  );
  const albumGroups = albumCollections.albums;
  const untaggedTracks = albumCollections.untagged;

  const allArtistCollections = useMemo(
    () =>
      libraryMode === "artists"
        ? buildArtistCollections(providerFilteredTracks)
        : EMPTY_ARTIST_COLLECTIONS,
    [libraryMode, providerFilteredTracks],
  );
  const artistCollections = useMemo(
    () =>
      libraryMode === "artists"
        ? buildArtistCollections(libraryTracks)
        : EMPTY_ARTIST_COLLECTIONS,
    [libraryMode, libraryTracks],
  );
  const artistGroups = artistCollections.artists;

  const openAlbum =
    allAlbumCollections.albums.find((group) => group.key === openAlbumKey) ?? null;
  const openArtist =
    allArtistCollections.artists.find((group) => group.key === openArtistKey) ??
    null;
  const openArtistTracks = useMemo(
    () =>
      openArtist
        ? filterAndSortTracks(
            openArtist.tracks,
            "",
            librarySort,
            librarySortDirection,
          )
        : [],
    [openArtist, librarySort, librarySortDirection],
  );
  const openAlbumTracks = useMemo(
    () =>
      openAlbum
        ? filterAndSortTracks(
            openAlbum.tracks,
            "",
            librarySort,
            librarySortDirection,
          )
        : [],
    [openAlbum, librarySort, librarySortDirection],
  );

  /** albumKey -> real artwork cache key of that album (never grouping key). */
  const artworkByAlbum = useMemo(
    () => buildArtworkByAlbum(allAlbumCollections.albums),
    [allAlbumCollections],
  );

  // D8 — Album Colors palette (best-effort artwork sampling + fallback).
  const creativeAlbumSeed = currentLibraryTrack || currentRemoteTrack
    ? `${activeAlbum ?? ""}|${activeArtist}|${activeTitle}`
    : "kay-demo-track";
  const creativeFallbackArtworkKey = resolveAlbumArtworkKey(
    currentTrackAlbumKey,
    artworkByAlbum,
  );
  const creativeNeedsAlbumPalette =
    mode === "kinetic" &&
    (creative.palette === "album" || creative.preset === "album-colors");
  const creativeAlbumPalette = useAlbumPalette(
    creativeAlbumSeed,
    currentLibraryTrack?.artworkKey ?? null,
    creativeFallbackArtworkKey,
    creativeNeedsAlbumPalette,
    currentRemoteTrack?.artworkUrl ?? null,
  );
  const kineticV2Accent = useMemo(
    () =>
      resolveCreativeVisuals(creative, appearance.theme, creativeAlbumPalette)
        .primary,
    [creative, appearance.theme, creativeAlbumPalette],
  );

  useEffect(() => {
    applyCreativeToDocument(
      creative,
      mode === "kinetic",
      appearance,
      creativeAlbumPalette,
    );
    refreshVisualTheme();
  }, [creative, mode, appearance, creativeAlbumPalette, refreshVisualTheme]);

  /** trackId -> resolved artwork keys for Queue/Playlist surfaces. */
  const artworkByTrackId = useMemo(() => {
    const map = new Map<
      string,
      { artworkKey: string | null; fallbackArtworkKey: string | null }
    >();
    for (const track of libraryDoc.tracks) {
      map.set(track.id, {
        artworkKey: track.artworkKey ?? null,
        fallbackArtworkKey: resolveAlbumArtworkKey(
          albumKeyForTrack(track),
          artworkByAlbum,
        ),
      });
    }
    return map;
  }, [libraryDoc.tracks, artworkByAlbum]);

  const artworkForTrackId = useCallback(
    (trackId: string) =>
      artworkByTrackId.get(trackId) ?? {
        artworkKey: null,
        fallbackArtworkKey: null,
      },
    [artworkByTrackId],
  );

  libraryTracksRef.current = libraryTracks;

  useEffect(() => {
    void loadLibrary();
  }, [loadLibrary]);

  useEffect(() => {
    void loadVkLibrary();
  }, [loadVkLibrary]);

  useEffect(() => {
    void loadVkPlaylists();
  }, [loadVkPlaylists]);

  // First visit to Playlists loads only playlist metadata (2 small pages);
  // playlist tracks remain on-demand. Subsequent starts use persisted cache.
  useEffect(() => {
    if (
      !isTauriRuntime ||
      vkAuthPhase !== "connected" ||
      !vkPlaylistsLoaded ||
      activePanel !== "playlists" ||
      vkPlaylistsAutoSyncRef.current
    ) {
      return;
    }
    const syncStatus = vkPlaylistsDocRef.current?.sync.last_status ?? "never";
    if (syncStatus !== "never") {
      return;
    }
    vkPlaylistsAutoSyncRef.current = true;
    void syncVkPlaylists();
  }, [
    activePanel,
    isTauriRuntime,
    loadVkPlaylists,
    syncVkPlaylists,
    vkAuthPhase,
    vkPlaylistsLoaded,
  ]);

  // One-time background enrichment of old records (metadata_version < 2).
  // After success the persisted version prevents repeated full refreshes.
  useEffect(() => {
    if (
      !isTauriRuntime ||
      vkAuthPhase !== "connected" ||
      !vkLibraryLoaded ||
      !vkLibraryDoc ||
      vkLibraryImporting ||
      vkEnrichingRef.current ||
      vkEnrichAttemptedRef.current ||
      !vkLibraryNeedsEnrichment(vkLibraryDoc)
    ) {
      return;
    }
    vkEnrichAttemptedRef.current = true;
    void enrichVkLibrary();
  }, [
    isTauriRuntime,
    vkAuthPhase,
    vkLibraryLoaded,
    vkLibraryDoc,
    vkLibraryImporting,
    enrichVkLibrary,
  ]);

  useEffect(() => {
    if (!isTauriRuntime) {
      return;
    }
    let disposed = false;
    let unlisten: (() => void) | undefined;
    void listen<VkImportProgressDto>(
      "vk-library-import-progress",
      (event) => {
        if (!disposed && event.payload) {
          setVkImportProgress(event.payload);
        }
      },
    )
      .then((stop) => {
        if (disposed) {
          stop();
        } else {
          unlisten = stop;
        }
      })
      .catch(() => undefined);
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [isTauriRuntime]);

  useEffect(() => {
    if (!isTauriRuntime) {
      return;
    }
    let unlisten: (() => void) | undefined;
    let timeout: ReturnType<typeof setTimeout> | undefined;
    void listen<LibraryProgress>("library-scan-progress", (event) => {
      const progress = event.payload;
      if (!progress || typeof progress.files_found !== "number") {
        return;
      }
      if (progress.finished) {
        // Keep the summary visible briefly, then clear it.
        if (timeout) {
          clearTimeout(timeout);
        }
        timeout = setTimeout(() => setLibraryBusy(null), 2600);
        return;
      }
      setLibraryBusy(
        `СКАНИРОВАНИЕ… ${pluralizeRu(progress.files_found, "файл", "файла", "файлов")}`,
      );
    });
    return () => {
      if (timeout) {
        clearTimeout(timeout);
      }
      void unlisten?.();
    };
  }, [isTauriRuntime]);

  useEffect(() => {
    if (!libraryBusy || libraryBusy.endsWith("…")) {
      return;
    }
    const timeout = setTimeout(() => setLibraryBusy(null), 2600);
    return () => clearTimeout(timeout);
  }, [libraryBusy]);

  const loadFile = useCallback(
    async (path: string): Promise<LoadFileResult> => {
      setDragActive(false);
      if (!isTauriRuntime) {
        const error = "File playback requires the KAY desktop app.";
        setIpcError(error);
        return { ok: false, path, loadId: null, error };
      }

      const requestSeq = loadRequestSeqRef.current + 1;
      loadRequestSeqRef.current = requestSeq;
      setIpcError(null);
      const remotePath = isVkTrackPath(path) || isSoundCloudTrackPath(path);
      const importedVk = isVkTrackPath(path)
        ? vkLibraryTracksRef.current.find((track) => track.path === path) ??
          null
        : null;
      const remoteSnapshot = remotePath
        ? remoteTracksRef.current[path] ??
          queueControllerRef.current
            ?.getState()
            .items.find((item) => item.track.path === path)?.track ??
          (importedVk ? storedTrackToSnapshot(importedVk) : null)
        : null;
      if (remoteSnapshot) {
        registerRemoteSnapshots([remoteSnapshot]);
      }
      const previousPath =
        activeLoadRef.current.source === "LIVE" ? activeLoadRef.current.path : null;
      setActiveSource("LIVE");
      // Pending load: loadId stays null until Rust returns the authoritative
      // id, so every event from the previous load is rejected immediately.
      updateActiveLoad(pendingLiveLoad(path));
      if (previousPath !== path) {
        clearLyricsTimeline(path, true);
      } else {
        resetLiveLyricsPosition(path);
      }
      setTrackName(
        remoteSnapshot?.title ??
          (isSoundCloudTrackPath(path)
            ? "SOUNDCLOUD TRACK"
            : remotePath
              ? "VK TRACK"
              : fileNameFromPath(path)),
      );
      setDemoPlaying(false);
      setLiveStatus(null);
      setLivePhase("loading");
      liveDurationRef.current = 0;
      livePositionRef.current = 0;
      syncProgress(0, 0);
      lastFrameAtRef.current = 0;
      visualizerRef.current?.resetAudio();

      try {
        const status = isSoundCloudTrackPath(path)
          ? await invoke<PlaybackStatus>("load_soundcloud_track", {
              trackRef: path,
            })
          : remotePath
            ? await invoke<PlaybackStatus>("load_vk_track", { trackRef: path })
            : await invoke<PlaybackStatus>("load_track", { uri: path });
        if (requestSeq !== loadRequestSeqRef.current) {
          return { ok: false, path, loadId: null, cancelled: true };
        }
        if (
          activeLoadRef.current.source !== "LIVE" ||
          activeLoadRef.current.path !== path
        ) {
          return { ok: false, path, loadId: null, cancelled: true };
        }
        if (!isAudioStatus(status) || status.source !== "LIVE") {
          throw new Error("Rust returned an invalid LIVE status");
        }
        const nextActive = acceptLoadResponse(activeLoadRef.current, status, path);
        if (!nextActive) {
          throw new Error("Rust returned a status for a different load");
        }
        if (nextActive.loadId === null) {
          throw new Error("Rust returned a load without an id");
        }
        updateActiveLoad(nextActive);
        // Bind the queue's pending item to this Rust loadId BEFORE the status
        // reaches the queue controller (running confirmation / error / EOS).
        queueControllerRef.current?.bindPendingLoad(path, nextActive.loadId);
        if (!handleLiveStatus(status)) {
          throw new Error("Rust returned a status that did not match the active load");
        }
        if (!status.error && status.running) {
          setLivePhase("playing");
        }
        return {
          ok: status.error === null,
          path,
          loadId: nextActive.loadId,
          error: status.error ?? null,
        };
      } catch (error) {
        if (requestSeq !== loadRequestSeqRef.current) {
          return { ok: false, path, loadId: null, cancelled: true };
        }
        if (
          activeLoadRef.current.source !== "LIVE" ||
          activeLoadRef.current.path !== path
        ) {
          return { ok: false, path, loadId: null, cancelled: true };
        }
        const message = error instanceof Error ? error.message : String(error);
        setIpcError(message);
        setLivePhase("error");
        return { ok: false, path, loadId: null, error: message };
      }
    },
    [
      clearLyricsTimeline,
      handleLiveStatus,
      isTauriRuntime,
      registerRemoteSnapshots,
      resetLiveLyricsPosition,
      syncProgress,
      updateActiveLoad,
    ],
  );

  const playTrackInContext = useCallback(
    (track: StoredTrack, contextTracks: readonly StoredTrack[]) => {
      // QA-023: Album Detail uses ONLY that album's tracks as queue context.
      const snapshots = toTrackSnapshots(contextTracks);
      registerRemoteSnapshots(snapshots);
      queueControllerRef.current?.playFromList(snapshots, track.id);
    },
    [registerRemoteSnapshots],
  );

  const addToQueue = useCallback(
    (track: StoredTrack) => {
      const snapshot = toTrackSnapshots([track])[0];
      registerRemoteSnapshots([snapshot]);
      queueControllerRef.current?.enqueueTracks([snapshot], "add-to-queue");
    },
    [registerRemoteSnapshots],
  );

  const playTrackNext = useCallback(
    (track: StoredTrack) => {
      const snapshot = toTrackSnapshots([track])[0];
      registerRemoteSnapshots([snapshot]);
      queueControllerRef.current?.enqueueTrackNext(snapshot);
    },
    [registerRemoteSnapshots],
  );

  const playAllLibrary = useCallback(() => {
    // Snapshots are built on demand: deriving them on every search keystroke
    // was an extra full pass over the library for a button most users rarely
    // press.
    const snapshots = toTrackSnapshots(libraryTracksRef.current);
    registerRemoteSnapshots(snapshots);
    queueControllerRef.current?.playAll(snapshots);
  }, [registerRemoteSnapshots]);

  // ---------- Player Core P3: playlists ----------

  const playlistsSnapshotsById = useMemo(() => {
    const map = new Map<string, TrackSnapshot>();
    for (const track of allLibraryTracks) {
      map.set(track.id, toTrackSnapshots([track])[0]);
    }
    return map;
  }, [allLibraryTracks]);

  const durationsById = useMemo(() => {
    const map = new Map<string, number | null>();
    for (const track of allLibraryTracks) {
      map.set(track.id, track.duration_ms);
    }
    return map;
  }, [allLibraryTracks]);

  const openPlaylist = playlistsDoc.playlists.find(
    (playlist) => playlist.id === openPlaylistId,
  ) ?? null;
  const openVkPlaylist = findVkPlaylist(vkPlaylistsDoc, openVkPlaylistId);
  const vkPlaylistAddTarget = findVkPlaylist(
    vkPlaylistsDoc,
    vkPlaylistAddTracksId,
  );
  const addTracksPlaylist = playlistAddTracksId
    ? playlistsDoc.playlists.find((playlist) => playlist.id === playlistAddTracksId) ?? null
    : null;

  const resolvedOpenPlaylist = useMemo(
    () => (openPlaylist ? resolvePlaylistEntries(openPlaylist, /* library map */ {
      get: (trackId: string) => {
        const snap = playlistsSnapshotsById.get(trackId);
        return snap
          ? { path: snap.path, title: snap.title, artist: snap.artist, durationMs: durationsById.get(trackId) ?? null }
          : null;
      },
      has: (trackId: string) => playlistsSnapshotsById.has(trackId),
    } as ReadonlyMap<string, { path: string; title: string; artist: string; durationMs: number | null }>) : []),
    [openPlaylist, playlistsSnapshotsById, durationsById],
  );

  const sortedPlaylists = useMemo(
    () => sortPlaylists(playlistsDoc.playlists, "name"),
    [playlistsDoc.playlists],
  );

  const unifiedLocalPlaylists = useMemo(
    () => playlistsDoc.playlists.map(localPlaylistToUnified),
    [playlistsDoc.playlists],
  );
  const unifiedVkPlaylists = useMemo(
    () => (vkPlaylistsDoc?.playlists ?? []).map(vkPlaylistToUnified),
    [vkPlaylistsDoc],
  );
  const unifiedSoundcloudPlaylists = useMemo(
    () =>
      soundcloudPlaylists.map((playlist) =>
        soundcloudPlaylistToUnified(playlist, soundcloudAuthStatus?.account_id ?? null),
      ),
    [soundcloudPlaylists, soundcloudAuthStatus?.account_id],
  );
  const allUnifiedPlaylists = useMemo(
    () => [
      ...unifiedLocalPlaylists,
      ...unifiedVkPlaylists,
      ...unifiedSoundcloudPlaylists,
    ],
    [unifiedLocalPlaylists, unifiedVkPlaylists, unifiedSoundcloudPlaylists],
  );
  const playlistSourceCounts = useMemo(
    () => countPlaylistsBySource(allUnifiedPlaylists),
    [allUnifiedPlaylists],
  );
  const sortedUnifiedPlaylists = useMemo(
    () =>
      sortUnifiedPlaylists(
        filterUnifiedPlaylists(allUnifiedPlaylists, playlistSourceFilter),
        playlistOverviewSort,
      ),
    [allUnifiedPlaylists, playlistSourceFilter, playlistOverviewSort],
  );

  const playlistAddTrackOptions = useMemo(() => {
    if (!playlistAddTracksId) {
      return [];
    }
    const collator = new Intl.Collator("en", { sensitivity: "base" });
    return allLibraryTracks
      .map((track) => {
        const display = displayTrack(track);
        return {
          id: track.id,
          title: display.title,
          artist: display.artist,
          album: display.album,
          durationMs: track.duration_ms,
        };
      })
      .sort(
        (a, b) =>
          collator.compare(a.title, b.title) ||
          collator.compare(a.artist, b.artist),
      );
  }, [allLibraryTracks, playlistAddTracksId]);

  const queueAddOptions = useMemo(
    () =>
      queueOpen
        ? {
            playlists: sortedPlaylists.map((playlist) => ({
              id: playlist.id,
              name: playlist.name,
              trackCount: playlist.entries.length,
            })),
            albums: allAlbumCollections.albums.map((group) => ({
              key: group.key,
              album: group.album,
              artist: group.artist,
              trackCount: group.tracks.length,
            })),
          }
        : EMPTY_QUEUE_ADD_OPTIONS,
    [queueOpen, sortedPlaylists, allAlbumCollections],
  );

  // ---------- D6: Library view controls ----------

  const selectLibraryMode = useCallback((nextMode: LibraryViewMode) => {
    setLibraryMode(nextMode);
    setOpenAlbumKey(null);
    setOpenArtistKey(null);
    setAddToPlaylistTrackId(null);
  }, []);

  const clearLibrarySearch = useCallback(() => {
    setLibraryQuery("");
    librarySearchRef.current?.focus();
  }, []);

  const handleLibrarySort = useCallback(
    (key: LibrarySortKey) => {
      if (key === librarySort) {
        setLibrarySortDirection((direction) =>
          direction === "asc" ? "desc" : "asc",
        );
        return;
      }
      setLibrarySort(key);
      setLibrarySortDirection(defaultSortDirection(key));
    },
    [librarySort],
  );

  const renderLibrarySortButton = (
    key: LibrarySortKey,
    label: string,
  ) => {
    const active = librarySort === key;
    const arrow = active ? (librarySortDirection === "asc" ? "↑" : "↓") : "";
    return (
      <button
        type="button"
        className={
          active ? "library-sort-button active" : "library-sort-button"
        }
        onClick={() => handleLibrarySort(key)}
        aria-label={
          active
            ? `Сортировка: ${label}, ${librarySortDirection === "asc" ? "по возрастанию" : "по убыванию"}`
            : `Сортировать по: ${label}`
        }
        aria-pressed={active}
      >
        <span>{label}</span>
        {active && (
          <span className="library-sort-arrow" aria-hidden="true">
            {arrow}
          </span>
        )}
      </button>
    );
  };

  const renderLibraryTableHead = (showAlbum: boolean) => (
    <div
      className={
        showAlbum ? "library-table-head" : "library-table-head no-album"
      }
    >
      <span className="library-col-art" aria-hidden="true" />
      <span className="library-col-title-cell">
        {renderLibrarySortButton("title", "НАЗВАНИЕ")}
      </span>
      <span className="library-col-artist-cell">
        {renderLibrarySortButton("artist", "ИСПОЛНИТЕЛЬ")}
      </span>
      {showAlbum && (
        <span className="library-col-album-cell">
          {renderLibrarySortButton("album", "АЛЬБОМ")}
        </span>
      )}
      <span className="library-col-duration-cell">
        {renderLibrarySortButton("duration", "ДЛИТЕЛЬНОСТЬ")}
      </span>
      <span className="library-col-actions" aria-hidden="true" />
    </div>
  );

  const renderLibraryTrackRow = (
    track: StoredTrack,
    contextTracks: readonly StoredTrack[],
    options: { showAlbum?: boolean } = {},
  ) => {
    const showAlbum = options.showAlbum !== false;
    const display = displayTrack(track);
    const isVk = isVkStoredTrack(track);
    const vkDto = isVk ? vkLibraryTrackById.get(track.id) ?? null : null;
    const vkInMyMusic = vkDto
      ? vkDto.in_my_music !== false
      : track.inMyMusic !== false;
    const removedFromVk = isVk && vkDto !== null && !vkInMyMusic;
    const vkReaddRef = vkDto?.source_refs?.[0] ?? null;
    const canReaddVk = removedFromVk && vkReaddRef !== null;
    const vkPending = vkDto
      ? vkActionPending[vkTrackKey(vkDto.track_ref)]
      : undefined;
    const unavailable =
      isVk && !removedFromVk && track.available === false;
    const current =
      isTrackCurrent(track, activeTrackPath) && activeSource === "LIVE";
    const rowClass = [
      "library-row",
      "lib-track",
      isVk ? "source-vk" : "",
      removedFromVk ? "source-not-in-vk" : "",
      unavailable ? "source-unavailable" : "",
      showAlbum ? "" : "no-album",
      current ? "current" : "",
    ]
      .filter(Boolean)
      .join(" ");
    const albumLabel = display.album ?? "—";
    return (
      <li key={track.id}>
        <div className={rowClass}>
          <div className="library-row-art">
            <ArtworkThumb
              artworkKey={track.artworkKey}
              fallbackArtworkKey={resolveAlbumArtworkKey(
                albumKeyForTrack(track),
                artworkByAlbum,
              )}
              remoteArtworkUrl={track.artworkUrl ?? null}
              className="artwork-thumb library-thumb"
            />
            {current ? (
              <span className="library-art-eq" aria-hidden="true">
                <i />
                <i />
                <i />
              </span>
            ) : (
              <span className="library-art-play" aria-hidden="true">
                <PlayIcon />
              </span>
            )}
          </div>
          <button
            type="button"
            className="library-row-main library-row-main-button"
            onClick={() => playTrackInContext(track, contextTracks)}
            aria-label={`Воспроизвести ${display.title} — ${display.artist}`}
            aria-current={current ? "true" : undefined}
          >
            <span className="library-row-titleline">
              {isVk && <span className="library-source-badge">VK</span>}
              {removedFromVk && (
                <span className="library-source-badge unavailable">
                  НЕ В МОЕЙ МУЗЫКЕ
                </span>
              )}
              {unavailable && (
                <span className="library-source-badge unavailable">
                  НЕДОСТУПЕН
                </span>
              )}
              <span className="library-row-title" title={display.title}>
                {display.title}
              </span>
            </span>
            <span className="library-row-sub">
              {display.artist} · {albumLabel}
            </span>
          </button>
          <span className="library-cell-artist" title={display.artist}>
            {display.artist}
          </span>
          {showAlbum && (
            <span
              className={
                display.album
                  ? "library-cell-album"
                  : "library-cell-album is-empty"
              }
              title={display.album ?? undefined}
            >
              {albumLabel}
            </span>
          )}
          <span className="library-cell-duration">
            {display.durationLabel}
          </span>
          <span className="library-row-side">
            {current && (
              <span className="kay-visually-hidden">Сейчас играет</span>
            )}
            {isVk && vkDto && (vkInMyMusic || canReaddVk) && (
              <IconButton
                className="library-row-action vk-collection-row-action"
                onClick={() => {
                  if (vkInMyMusic) {
                    void removeTrackFromVkMyMusic(
                      vkDto.track_ref,
                      vkDto.file_id,
                      display.title,
                    );
                  } else if (vkReaddRef) {
                    void addTrackToVkMyMusic(vkReaddRef, vkDto.file_id);
                  }
                }}
                disabled={Boolean(vkPending)}
                label={
                  vkInMyMusic
                    ? `Убрать ${display.title} из Моей музыки VK`
                    : `Добавить ${display.title} в Мою музыку VK`
                }
                tooltip={
                  vkPending
                    ? "…"
                    : vkInMyMusic
                      ? "УБРАТЬ ИЗ VK"
                      : "В МОЮ МУЗЫКУ VK"
                }
              >
                <span className="vk-row-action-glyph">
                  {vkPending ? "…" : vkInMyMusic ? "−VK" : "+VK"}
                </span>
              </IconButton>
            )}
            <IconButton
              className="library-row-action"
              onClick={() => playTrackNext(track)}
              label={`Воспроизвести ${display.title} следующим`}
              tooltip="СЛЕДУЮЩИМ"
            >
              <PlayNextIcon />
            </IconButton>
            <IconButton
              className="library-row-action"
              onClick={() => addToQueue(track)}
              label={`Добавить ${display.title} в очередь`}
              tooltip="В ОЧЕРЕДЬ"
            >
              <AddQueueIcon />
            </IconButton>
            <div
              className="add-to-playlist-wrap"
              ref={addToPlaylistTrackId === track.id ? addToPlRef : undefined}
            >
              <IconButton
                className="library-row-action"
                onClick={() =>
                  setAddToPlaylistTrackId((currentId) =>
                    currentId === track.id ? null : track.id,
                  )
                }
                label={`Добавить ${display.title} в плейлист`}
                aria-expanded={addToPlaylistTrackId === track.id}
                tooltip="В ПЛЕЙЛИСТ"
              >
                <PlaylistsIcon />
              </IconButton>
              {addToPlaylistTrackId === track.id && (
                <div className="add-to-playlist-popover" role="menu">
                  <p className="add-to-playlist-title">ДОБАВИТЬ В ПЛЕЙЛИСТ</p>
                  {sortedPlaylists.length === 0 && (
                    <p className="add-to-playlist-empty">
                      Пока нет плейлистов
                    </p>
                  )}
                  {sortedPlaylists.map((playlist) => (
                    <button
                      key={playlist.id}
                      type="button"
                      className="add-to-playlist-item"
                      role="menuitem"
                      onClick={() => {
                        void playlistsControllerRef.current?.addTrack(
                          playlist.id,
                          track.id,
                        );
                        setAddToPlaylistTrackId(null);
                        pushToastRef.current(
                          `Добавлено в «${playlist.name}»`,
                        );
                      }}
                    >
                      {playlist.name}
                      <span>{playlist.entries.length}</span>
                    </button>
                  ))}
                  <button
                    type="button"
                    className="add-to-playlist-item new"
                    role="menuitem"
                    onClick={() => {
                      setPlaylistModal({ mode: "create" });
                      setAddToPlaylistTrackId(null);
                    }}
                  >
                    ＋ Новый плейлист
                  </button>
                </div>
              )}
            </div>
          </span>
        </div>
      </li>
    );
  };

  const handleCreatePlaylist = useCallback(
    async (name: string, description: string) => {
      const controller = playlistsControllerRef.current;
      if (!controller) {
        return null;
      }
      return controller.create(name, description);
    },
    [],
  );

  const handlePlaylistPlay = useCallback(
    (playlist: Playlist) => {
      const resolved = resolvePlaylistEntries(playlist, (() => {
        const map = new Map<string, { path: string; title: string; artist: string; durationMs: number | null }>();
        playlistsSnapshotsById.forEach((snap, id) => {
          map.set(id, { path: snap.path, title: snap.title, artist: snap.artist, durationMs: durationsById.get(id) ?? null });
        });
        return map;
      })());
      const available = resolved.filter((entry) => entry.track);
      const missing = resolved.length - available.length;
      if (available.length === 0) {
        pushToastRef.current("В плейлисте нет доступных треков");
        return;
      }
      const snapshots = available.map((entry) => ({
        id: entry.track!.id,
        path: entry.track!.path,
        title: entry.track!.title,
        artist: entry.track!.artist,
      }));
      queueControllerRef.current?.playAll(snapshots);
      if (missing > 0) {
        pushToastRef.current(`Пропущено недоступных треков: ${missing}`);
      }
    },
    [playlistsSnapshotsById, durationsById],
  );

  const handlePlaylistAddToQueue = useCallback(
    (playlist: Playlist) => {
      const resolved = resolvePlaylistEntries(playlist, (() => {
        const map = new Map<string, { path: string; title: string; artist: string; durationMs: number | null }>();
        playlistsSnapshotsById.forEach((snap, id) => {
          map.set(id, { path: snap.path, title: snap.title, artist: snap.artist, durationMs: durationsById.get(id) ?? null });
        });
        return map;
      })());
      const available = resolved.filter((entry) => entry.track);
      if (available.length === 0) {
        pushToastRef.current("В плейлисте нет доступных треков");
        return;
      }
      queueControllerRef.current?.enqueueTracks(
        available.map((entry) => ({
          id: entry.track!.id,
          path: entry.track!.path,
          title: entry.track!.title,
          artist: entry.track!.artist,
        })),
        "add-to-queue",
      );
      const missing = resolved.length - available.length;
      pushToastRef.current(
        missing > 0
          ? `Добавлено ${available.length}, пропущено недоступных: ${missing}`
          : `Добавлено в очередь: ${available.length}`,
      );
    },
    [playlistsSnapshotsById, durationsById],
  );

  const handlePlaylistEntryPlay = useCallback(
    (playlist: Playlist, entryIndex: number) => {
      const resolved = resolvePlaylistEntries(playlist, (() => {
        const map = new Map<string, { path: string; title: string; artist: string; durationMs: number | null }>();
        playlistsSnapshotsById.forEach((snap, id) => {
          map.set(id, { path: snap.path, title: snap.title, artist: snap.artist, durationMs: durationsById.get(id) ?? null });
        });
        return map;
      })());
      // Linear from the clicked entry: playlist order defines the upcoming
      // queue; earlier entries are not re-queued automatically.
      const snapshots = resolved
        .slice(entryIndex)
        .filter((entry) => entry.track)
        .map((entry) => ({
          id: entry.track!.id,
          path: entry.track!.path,
          title: entry.track!.title,
          artist: entry.track!.artist,
        }));
      if (snapshots.length === 0) {
        pushToastRef.current("Трек недоступен");
        return;
      }
      queueControllerRef.current?.playFromList(snapshots, snapshots[0].id);
    },
    [playlistsSnapshotsById, durationsById],
  );

  const handlePlaylistShuffle = useCallback(
    (playlist: Playlist) => {
      const map = new Map<
        string,
        { path: string; title: string; artist: string; durationMs: number | null }
      >();
      playlistsSnapshotsById.forEach((snap, id) => {
        map.set(id, {
          path: snap.path,
          title: snap.title,
          artist: snap.artist,
          durationMs: durationsById.get(id) ?? null,
        });
      });
      const resolved = resolvePlaylistEntries(playlist, map);
      const available = resolved.filter((entry) => entry.track);
      const missing = resolved.length - available.length;
      if (available.length === 0) {
        pushToastRef.current("В плейлисте нет доступных треков");
        return;
      }
      const snapshots = available.map((entry) => ({
        id: entry.track!.id,
        path: entry.track!.path,
        title: entry.track!.title,
        artist: entry.track!.artist,
      }));
      queueControllerRef.current?.playShuffled(snapshots);
      if (missing > 0) {
        pushToastRef.current(`Пропущено недоступных треков: ${missing}`);
      }
    },
    [playlistsSnapshotsById, durationsById],
  );

  const handleAddPlaylistToQueueById = useCallback(
    (playlistId: string) => {
      const playlist = playlistsDoc.playlists.find((item) => item.id === playlistId);
      if (playlist) {
        handlePlaylistAddToQueue(playlist);
      }
    },
    [playlistsDoc.playlists, handlePlaylistAddToQueue],
  );

  const handleAddAlbumToQueue = useCallback(
    (albumKey: string) => {
      const group = allAlbumCollections.albums.find((item) => item.key === albumKey);
      if (!group || group.tracks.length === 0) {
        return;
      }
      queueControllerRef.current?.enqueueTracks(
        toTrackSnapshots(group.tracks),
        "add-to-queue",
      );
      pushToastRef.current(`Добавлено в очередь: ${group.album}`);
    },
    [allAlbumCollections],
  );

  const handleRequestClearQueue = useCallback(() => {
    if (queueUiState.items.length === 0) {
      return;
    }
    void (async () => {
      const confirmed = await requestConfirm({
        title: "ОЧИСТИТЬ ОЧЕРЕДЬ",
        message:
          "Очистить очередь? Текущий трек продолжит играть, остальные элементы будут удалены.",
        confirmLabel: "ОЧИСТИТЬ",
        danger: true,
      });
      if (confirmed) {
        queueControllerRef.current?.clearQueueItems();
      }
    })();
  }, [queueUiState.items.length, requestConfirm]);

  const restartTrack = useCallback(async (path: string) => {
    try {
      await invoke("seek_track", { positionMs: 0 });
      await invoke("resume_track");
    } catch {
      // EOS already released the pipeline — reload the track instead.
      await loadFileRef.current(path);
    }
  }, []);

  const lastAudibleVolumeRef = useRef(1);
  const volumeControlRef = useRef<HTMLDivElement>(null);

  const toggleVolumePopover = useCallback(() => {
    setVolumePinned((pinned) => !pinned);
  }, []);

  const changeVolumeRef = useRef<(value: number) => void>(() => undefined);
  const volumeRef = useRef(volume);
  volumeRef.current = volume;

  const toggleMute = useCallback(() => {
    if (volumeRef.current > 0) {
      lastAudibleVolumeRef.current = volumeRef.current;
      changeVolumeRef.current(0);
    } else {
      changeVolumeRef.current(
        lastAudibleVolumeRef.current > 0 ? lastAudibleVolumeRef.current : 1,
      );
    }
  }, []);

  const dockVolumeClick = useCallback(() => {
    // Second click while the popover is pinned toggles mute.
    if (volumePinned) {
      toggleMute();
      return;
    }
    toggleVolumePopover();
  }, [toggleMute, toggleVolumePopover, volumePinned]);

  const toastIdSeq = useRef(0);
  const pushToast = useCallback((message: string) => {
    toastIdSeq.current += 1;
    const id = toastIdSeq.current;
    setToasts((previous) => [...previous.slice(-2), { id, message }]);
    const remove = () => {
      setToasts((previous) => previous.filter((toast) => toast.id !== id));
    };
    if (prefersReducedMotion()) {
      window.setTimeout(remove, TOAST_VISIBLE_MS);
      return;
    }
    window.setTimeout(() => {
      setToasts((previous) =>
        previous.map((toast) =>
          toast.id === id ? { ...toast, leaving: true } : toast,
        ),
      );
      window.setTimeout(remove, TOAST_EXIT_MS);
    }, TOAST_VISIBLE_MS - TOAST_EXIT_MS);
  }, []);
  pushToastRef.current = pushToast;

  // Create the queue controller once; deps go through refs so the controller
  // instance is stable across renders.
  if (!queueControllerRef.current && isTauriRuntime) {
    queueControllerRef.current = createQueueController({
      loadFile: (path) => loadFileRef.current(path),
      restartCurrent: (path) => {
        void restartTrackRef.current(path);
      },
      onStateChange: (state) => setQueueUiState(state),
      onNotice: (message) => pushToastRef.current(message),
    });
  }
  loadFileRef.current = loadFile;
  restartTrackRef.current = restartTrack;
  if (!playlistsControllerRef.current) {
    playlistsControllerRef.current = createPlaylistsController({
      invoke: <T,>(command: string, args?: Record<string, unknown>) =>
        invoke<T>(command, args),
      onStateChange: (state) => setPlaylistsDoc(state),
      onLoadStateChange: (state) => setPlaylistsLoadState(state),
      onNotice: (message) => pushToastRef.current(message),
      onError: (message) => pushToastRef.current(message),
    });
  }

  // Load persisted playlists once.
  useEffect(() => {
    if (!isTauriRuntime) {
      return;
    }
    void playlistsControllerRef.current?.load();
  }, [isTauriRuntime]);

  // Persist shuffle/repeat between launches (modes only — never autoplay).
  const queueModesKey = "kay_player_modes_v1";
  useEffect(() => {
    if (!isTauriRuntime) {
      return;
    }
    let restored = false;
    try {
      const raw = window.localStorage.getItem(queueModesKey);
      if (raw) {
        const modes = JSON.parse(raw) as { shuffle: boolean; repeat: "off" | "all" | "one" };
        if (
          typeof modes.shuffle === "boolean" &&
          ["off", "all", "one"].includes(modes.repeat)
        ) {
          queueControllerRef.current?.applyRestoredModes(modes);
          restored = true;
        }
      }
    } catch {
      // corrupted settings are ignored, defaults apply
    }
    if (!restored) {
      // Hydration still completes so later user changes can persist.
    }
    setQueueModesHydrated(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isTauriRuntime]);

  useEffect(() => {
    if (!isTauriRuntime || !queueModesHydrated) {
      // Never overwrite saved modes with the initial default state before
      // localStorage hydration has run (QA-007).
      return;
    }
    try {
      window.localStorage.setItem(
        queueModesKey,
        JSON.stringify({ shuffle: queueUiState.shuffle, repeat: queueUiState.repeat }),
      );
    } catch {
      // storage full/unavailable: modes simply do not persist
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [queueUiState.shuffle, queueUiState.repeat, isTauriRuntime, queueModesHydrated]);

  const pauseLive = useCallback(async () => {
    const expected = activeLoadRef.current;
    if (expected.source !== "LIVE" || expected.loadId === null) {
      return;
    }
    try {
      const status = await invoke<PlaybackStatus>("pause_track");
      if (!sameActiveLoad(activeLoadRef.current, expected)) {
        return;
      }
      if (handleLiveStatus(status)) {
        setLivePhase("paused");
      }
    } catch (error) {
      if (!sameActiveLoad(activeLoadRef.current, expected)) {
        return;
      }
      setIpcError(error instanceof Error ? error.message : String(error));
    }
  }, [handleLiveStatus]);

  const resumeLive = useCallback(async () => {
    const expected = activeLoadRef.current;
    if (expected.source !== "LIVE" || expected.loadId === null) {
      return;
    }
    try {
      const status = await invoke<PlaybackStatus>("resume_track");
      if (!sameActiveLoad(activeLoadRef.current, expected)) {
        return;
      }
      if (handleLiveStatus(status)) {
        setLivePhase("playing");
      }
    } catch (error) {
      if (!sameActiveLoad(activeLoadRef.current, expected)) {
        return;
      }
      setIpcError(error instanceof Error ? error.message : String(error));
    }
  }, [handleLiveStatus]);

  const stopLive = useCallback(async () => {
    const expected = activeLoadRef.current;
    if (!isTauriRuntime || expected.source !== "LIVE") {
      return;
    }
    try {
      const status = await invoke<PlaybackStatus>("stop_track");
      if (!sameActiveLoad(activeLoadRef.current, expected)) {
        return;
      }
      handleLiveStatus(status);
    } catch (error) {
      if (!sameActiveLoad(activeLoadRef.current, expected)) {
        return;
      }
      setIpcError(error instanceof Error ? error.message : String(error));
    }
  }, [handleLiveStatus, isTauriRuntime]);

  const seekTo = useCallback(
    async (positionMs: number) => {
      const expected = activeLoadRef.current;
      if (!isTauriRuntime || expected.source !== "LIVE") {
        return;
      }
      if (
        typeof positionMs !== "number" ||
        !Number.isFinite(positionMs) ||
        positionMs < 0 ||
        !(liveDurationRef.current > 0) ||
        seekInFlightRef.current
      ) {
        return;
      }
      const path = expected.path;
      if (!path) {
        return;
      }
      const target = clampSeekPosition(positionMs, liveDurationRef.current);
      seekInFlightRef.current = true;
      try {
        const status = await invoke<PlaybackStatus>("seek_track", {
          positionMs: target,
        });
        if (!sameActiveLoad(activeLoadRef.current, expected)) {
          return;
        }
        if (!handleLiveStatus(status)) {
          return;
        }
        syncProgress(status.positionMs, status.durationMs);
        const seekPosition = status.positionMs ?? target;
        playbackPositionRef.current = seekPosition;
        const kineticCtrl = kineticControllerRef.current;
        if (kineticCtrl) {
          kineticCtrl.seek(seekPosition);
        }
        kineticV2ControllerRef.current?.seek(seekPosition);
      } catch (error) {
        if (!sameActiveLoad(activeLoadRef.current, expected)) {
          return;
        }
        setIpcError(error instanceof Error ? error.message : String(error));
      } finally {
        seekInFlightRef.current = false;
      }
    },
    [handleLiveStatus, isTauriRuntime, syncProgress],
  );

  const handleSeekLyricLine = useCallback(
    (selection: LyricsSeekSelection) => {
      if (!canSeek) {
        return;
      }
      const target = resolveLyricSeekPosition(
        lyricsTimelineRef.current,
        selection,
        liveDurationRef.current,
      );
      if (target === null) {
        return;
      }
      void seekTo(target);
    },
    [canSeek, seekTo],
  );

  const changeVolume = useCallback(
    (value: number) => {
      const clamped = Math.min(1, Math.max(0, value));
      setVolumeLevel(clamped);
      const expected = activeLoadRef.current;
      if (!isTauriRuntime || expected.source !== "LIVE") {
        return;
      }
      void invoke<PlaybackStatus>("set_volume", { volume: clamped })
        .then((status) => {
          if (!sameActiveLoad(activeLoadRef.current, expected)) {
            return;
          }
          handleLiveStatus(status);
        })
        .catch((error) => {
          if (!sameActiveLoad(activeLoadRef.current, expected)) {
            return;
          }
          setIpcError(error instanceof Error ? error.message : String(error));
        });
    },
    [handleLiveStatus, isTauriRuntime],
  );

  const togglePlay = useCallback(() => {
    if (activeSource === "DEMO") {
      if (demoPlaying) {
        void pauseDemo();
      } else {
        void startDemo();
      }
      return;
    }

    if (livePhase === "playing") {
      void pauseLive();
      return;
    }
    if (livePhase === "loading") {
      return;
    }
    if (livePhase === "paused") {
      void resumeLive();
      return;
    }

    const path = activeTrackPath;
    if (path) {
      void loadFile(path);
    }
  }, [
    activeSource,
    activeTrackPath,
    demoPlaying,
    livePhase,
    loadFile,
    pauseDemo,
    pauseLive,
    resumeLive,
    startDemo,
  ]);
  togglePlayRef.current = togglePlay;
  pauseLiveRef.current = pauseLive;
  resumeLiveRef.current = resumeLive;
  stopLiveRef.current = stopLive;
  seekToRef.current = seekTo;
  livePhaseRef.current = livePhase;
  activeSourceRef.current = activeSource;
  activeTrackPathRef.current = activeTrackPath;
  liveStatusRef.current = liveStatus;
  changeVolumeRef.current = changeVolume;

  const handleSeekClick = useCallback(
    (event: ReactMouseEvent<HTMLButtonElement>) => {
      const total = liveDurationRef.current;
      if (!canSeek || total <= 0) {
        return;
      }
      const rect = event.currentTarget.getBoundingClientRect();
      if (rect.width <= 0) {
        return;
      }
      const ratio = Math.min(
        1,
        Math.max(0, (event.clientX - rect.left) / rect.width),
      );
      void seekTo(clampSeekPosition(ratio * total, total));
    },
    [canSeek, seekTo],
  );

  useEffect(() => {
    clientIdRef.current = makeClientId();
    let disposed = false;
    let demoDriver: DemoDriverHandle | null = null;
    let unlistenFrame: UnlistenFn | undefined;
    let unlistenStatus: UnlistenFn | undefined;

    const setup = async () => {
      if (!isTauriRuntime) {
        setDemoPlaying(true);
        if (kineticEngineRef.current === "v1") {
          visualizerRef.current?.start();
        }
        // K2.8: outside Tauri there is no Rust audio source, so the DEMO
        // pipeline is driven locally. This is what makes KINETIC (and the
        // browser visual checks) actually run without the desktop shell.
        const demoOptions = readDemoOptions();
        demoDriver = startDemoDriver({
          lineCount: LYRICS.length,
          // With real word timings the demo must advance lines on the same
          // timebase as those timings, otherwise the cues point at the wrong line.
          lineMs: demoOptions.wordTimings ? DEMO_ENHANCED_LINE_MS : demoOptions.lineMs,
          onFrame: (frame) => {
            visualizerRef.current?.pushAudio(frame);
            playbackPositionRef.current = frame.timestampMs;
            const controller = kineticControllerRef.current;
            if (controller) {
              // The browser demo has no audio-status events, so the playback
              // clock and the audio clock are driven from the frames themselves.
              controller.updatePlayback({
                source: "DEMO",
                playing: true,
                positionMs: frame.timestampMs,
                durationMs: null,
                error: null,
              });
              controller.updateAudio(frame);
            }
            const kineticV2 = kineticV2ControllerRef.current;
            if (kineticV2) {
              kineticV2.setAudio(frame);
              kineticV2.setPlayback(true, frame.timestampMs);
            }
          },
          onLine: (index) => {
            setDemoLyricIndex(index);
          },
        });
        return;
      }

      try {
        unlistenFrame = await listen<AudioFrame>("audio-frame", (event) => {
          const frame = event.payload;
          if (!isAudioFrame(frame)) {
            if (!invalidFrameRef.current) {
              invalidFrameRef.current = true;
              setIpcError("Rust IPC sent an invalid AudioFrame");
            }
            return;
          }

          if (!isFrameForActiveLoad(activeLoadRef.current, frame)) {
            return;
          }

          invalidFrameRef.current = false;
          lastFrameAtRef.current = performance.now();
          // KAY KINETIC-04 diag: frame ordering vs audio-status events.
          kineticDiag.emit("audio-frame", {
            src: frame.source,
            sequence: frame.sequence,
            timestampMs: frame.timestampMs,
            loadId: frame.loadId,
          });
          visualizerRef.current?.pushAudio(frame);

          const kineticCtrl = kineticControllerRef.current;
          if (kineticCtrl) {
            // K2.8: the audio frame only feeds audio state and the audio clock.
            // The composition/lock/word timeline is advanced once per rendered
            // frame by the visualizer tick, so no work is duplicated here and
            // no per-audio-frame layout allocations happen any more.
            kineticCtrl.updateAudio(frame);
          }

          // Update only the two signal bars that consume the levels. Writing
          // CSS custom properties on the app root at 30 Hz invalidated style
          // for the whole document (big library = visible jank).
          if (rmsFillRef.current) {
            rmsFillRef.current.style.transform = `scaleX(${frame.rms.toFixed(3)})`;
          }
          if (peakFillRef.current) {
            peakFillRef.current.style.transform = `scaleX(${frame.peak.toFixed(3)})`;
          }

          if (progressRef.current) {
            const width =
              frame.source === "LIVE"
                ? `${progressPercent(frame.timestampMs, liveDurationRef.current)}%`
                : `${(frame.timestampMs % 180000) / 1800}%`;
            if (lastProgressWidthRef.current !== width) {
              lastProgressWidthRef.current = width;
              progressRef.current.style.width = width;
            }
          }
          livePositionRef.current = frame.timestampMs;
          playbackPositionRef.current = frame.timestampMs;

          const kineticV2 = kineticV2ControllerRef.current;
          if (kineticV2) {
            kineticV2.setAudio(frame);
            kineticV2.setPlayback(isPlayingRef.current, frame.timestampMs);
          }

          if (timeRef.current) {
            const text = formatPlaybackTime(frame.timestampMs);
            if (lastTimeTextRef.current !== text) {
              lastTimeTextRef.current = text;
              timeRef.current.textContent = text;
            }
          }


          if (frame.source === "DEMO") {
            const lyricIndex = Math.floor(frame.sequence / 90) % LYRICS.length;
            setDemoLyricIndex(lyricIndex);
          } else {
            applyLiveLyricsPosition(frame.timestampMs, false);
          }
        });

        unlistenStatus = await listen<PlaybackStatus>("audio-status", (event) => {
          const status = event.payload;
          if (!isAudioStatus(status)) {
            return;
          }
          // KAY KINETIC-04 diag: every status passing validation (both source
          // branches; a DEMO status always carries the hard-coded positionMs=0).
          kineticDiag.emit("audio-status", {
            src: status.source,
            running: status.running,
            positionMs: status.positionMs ?? null,
            durationMs: status.durationMs ?? null,
            loadId: status.loadId ?? null,
            playbackSequence: status.playbackSequence ?? null,
            ended: status.ended,
            error: status.error ?? null,
          });
          if (status.source === "LIVE") {
            // One correlated path: stale/previous-load LIVE statuses are
            // rejected here before UI, queue, duration or KINETIC change.
            kineticV2ControllerRef.current?.setPlayback(
              status.running,
              status.positionMs ?? playbackPositionRef.current,
            );
            handleLiveStatus(status);
            return;
          }
          if (!isDemoStatusForActiveLoad(activeLoadRef.current, status)) {
            return;
          }
          if (!isDemoStatus(status)) {
            return;
          }

          const kineticCtrl = kineticControllerRef.current;
          if (kineticCtrl) {
            kineticCtrl.updatePlayback({
              source: "DEMO",
              playing: status.running,
              positionMs: 0,
              durationMs: null,
              error: status.error ?? null,
            });
          }
          kineticV2ControllerRef.current?.setPlayback(
            status.running,
            playbackPositionRef.current,
          );
          if (status.error) {
            setIpcError(status.error);
            setDemoPlaying(false);
          } else if (status.running) {
            setDemoPlaying(true);
          } else {
            setDemoPlaying(false);
          }
        });

        if (disposed) {
          unlistenFrame?.();
          unlistenStatus?.();
          return;
        }

        await startDemo();
      } catch (error) {
        if (!disposed) {
          setIpcError(error instanceof Error ? error.message : String(error));
          setDemoPlaying(false);
          if (kineticEngineRef.current === "v1") {
            visualizerRef.current?.start();
          }
        }
      }
    };

    void setup();

    return () => {
      disposed = true;
      demoDriver?.stop();
      demoDriver = null;
      unlistenFrame?.();
      unlistenStatus?.();
      if (isTauriRuntime) {
        void invoke("stop_demo_audio", {
          clientId: clientIdRef.current,
        }).catch(() => undefined);
      }
      visualizerRef.current?.stop();
    };
  }, [applyLiveLyricsPosition, handleLiveStatus, isTauriRuntime, startDemo]);

  useEffect(() => {
    if (!isTauriRuntime) {
      return;
    }

    let disposed = false;
    let unlisten: UnlistenFn | undefined;

    void getCurrentWebview()
      .onDragDropEvent((event) => {
        const payload = event.payload;
        if (payload.type === "enter" || payload.type === "over") {
          setDragActive(true);
          return;
        }
        if (payload.type === "leave") {
          setDragActive(false);
          return;
        }
        if (payload.type === "drop") {
          setDragActive(false);
          const path = firstSupportedAudioPath(payload.paths);
          if (path) {
            void loadFile(path);
          } else {
            setIpcError(`Drop an audio file to play (${SUPPORTED_DROP_LABEL}).`);
          }
        }
      })
      .then((stopListening) => {
        if (disposed) {
          stopListening();
        } else {
          unlisten = stopListening;
        }
      })
      .catch((error) => {
        setIpcError(
          `Drag and drop is unavailable: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      });

    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [isTauriRuntime, loadFile]);

  // P4.5/D7: lyrics lookup uses normalized Library metadata (raw tags) with
  // filename fallback; pinned candidates are resolved first, then cache/LRCLIB.
  useEffect(() => {
    let disposed = false;
    const abortController = new AbortController();

    const getActiveSource = (): "DEMO" | "LIVE" =>
      activeLoadRef.current.source === "LIVE" ? "LIVE" : "DEMO";
    const getActivePath = (): string | null => {
      const current = activeLoadRef.current;
      return current.source === "LIVE" ? current.path : null;
    };
    const getActiveLoadId = (): number | null => {
      const current = activeLoadRef.current;
      return current.source === "LIVE" ? current.loadId : null;
    };

    const lookupLyrics = async () => {
      const requestedPath = activeTrackPath;
      if (activeSource !== "LIVE" || !requestedPath) {
        if (!disposed) {
          clearLyricsTimeline(null, true);
          setLyricsState("IDLE");
          setLyricsPlainText("");
          setLyricsSourceLabel("DEMO");
          setLyricsActiveLrclibId(null);
          setLyricsPinnedId(null);
        }
        return;
      }
      // Wait for the Batch 1 load identity before issuing a network lookup;
      // events/results are correlated by both path and Rust loadId.
      if (activeLoad.loadId === null) {
        clearLyricsTimeline(requestedPath, false);
        setLyricsState("SEARCHING");
        setLyricsPlainText("");
        return;
      }
      const requestedLoadId = activeLoad.loadId;

      // Clear any previous track's lyrics before the new lookup settles.
      clearLyricsTimeline(requestedPath, false);
      setLyricsState("SEARCHING");
      setLyricsPlainText("");
      setLyricsSourceLabel("LRCLIB");
      setLyricsActiveLrclibId(null);

      const lyricsContext = buildLyricsRequestContext({
        filename: trackName ?? "",
        track: currentMetadataTrack,
        liveDurationMs: liveDurationRef.current,
      });
      const service = lyricsServiceRef.current;
      if (!service) {
        return;
      }

      const pinnedSelection = getPinnedLyrics(lyricsContext.identity);
      let appliedPin: typeof pinnedSelection = null;
      let result: Awaited<ReturnType<LyricsLookupService["lookup"]>> | undefined;
      try {
        let pinnedApplied = false;
        if (pinnedSelection) {
          const durationSec =
            lyricsContext.durationMs !== null && lyricsContext.durationMs > 0
              ? lyricsContext.durationMs / 1000
              : null;
          const cached = getCacheEntry(lyricsContext.cacheKey);
          const pinnedData = cached?.data;
          if (
            pinnedData &&
            pinnedData.trackId === pinnedSelection.lrclibId &&
            hasUsableLyricsContent(pinnedData) &&
            validateSyncedLyricsTiming(pinnedData.lines, durationSec).valid
          ) {
            appliedPin = pinnedSelection;
            pinnedApplied = true;
            result = {
              status: "cached",
              data: pinnedData,
              cached: true,
            };
          }
        }
        if (!pinnedApplied) {
          result = await service.lookup(
            lyricsContext.options,
            { signal: abortController.signal },
          );
        }
      } catch (error) {
        if (
          shouldApplyLookupResult({
            disposed,
            requestedPath,
            currentPath: getActivePath(),
            activeSource: getActiveSource(),
            requestedLoadId,
            currentLoadId: getActiveLoadId(),
          })
        ) {
          setLyricsState(currentLookupFailureState());
          setLyricsPlainText("");
        }
        return;
      }

      if (!result) {
        return;
      }
      // Cancellation is not a user-visible network error.
      if (result.status === "aborted") {
        return;
      }

      // Drop stale results: a different track/source may have been selected
      // while this lookup was in flight.
      if (
        !shouldApplyLookupResult({
          disposed,
          requestedPath,
          currentPath: getActivePath(),
          activeSource: getActiveSource(),
          requestedLoadId,
          currentLoadId: getActiveLoadId(),
        })
      ) {
        return;
      }

      const display = resolveLyricsDisplay(result);
      const timeline = buildLyricTimeline(
        {
          plain: display.plain,
          lines: display.lines,
          instrumental: display.instrumental,
        },
        liveDurationRef.current > 0
          ? liveDurationRef.current / 1000
          : undefined,
      );
      lyricsTimelineRef.current = timeline;
      setLyricsTimeline(timeline);
      const syncState = createLyricsSyncState(
        { source: "LIVE", trackKey: requestedPath },
        timeline.lines,
        lastLivePositionMsRef.current,
      );
      lyricsSyncRef.current = syncState;
      commitLiveLyricIndex(syncState.activeIndex);
      setLyricsState(
        display.state === "ERROR" ? currentLookupFailureState() : display.state,
      );
      setLyricsPlainText(display.plain);
      setLyricsSourceLabel(
        appliedPin
          ? "LRCLIB · ЗАКРЕПЛЕНО"
          : result.status === "cached"
            ? "LRCLIB · КЭШ"
            : "LRCLIB",
      );
      setLyricsPinnedId(appliedPin ? appliedPin.lrclibId : null);
      setLyricsActiveLrclibId(
        result.data?.trackId && result.data.trackId.length > 0
          ? result.data.trackId
          : null,
      );
    };

    if (activeSource === "LIVE" && activeTrackPath) {
      void lookupLyrics();
    }

    return () => {
      disposed = true;
      abortController.abort();
    };
  }, [
    activeSource,
    activeTrackPath,
    activeLoad.loadId,
    clearLyricsTimeline,
    commitLiveLyricIndex,
    currentMetadataTrack?.title,
    currentMetadataTrack?.artist,
    trackName,
    lyricsReloadNonce,
  ]);

  // D7.5/D7.6: candidate lookup + refresh. Search never mutates the active
  // timeline or the pinned selection until the user explicitly selects one.
  useEffect(() => {
    lyricsCandidatesAbortRef.current?.abort();
    setLyricsCandidatesOpen(false);
    setLyricsCandidatesLoading(false);
    setLyricsCandidatesError(null);
    setLyricsCandidateBusyId(null);
    setLyricsCandidates([]);
  }, [activeTrackPath, activeLoad.loadId]);

  const buildCurrentLyricsContext = useCallback(() => {
    const current = activeLoadRef.current;
    if (current.source !== "LIVE" || !current.path) {
      return null;
    }
    const context = buildLyricsRequestContext({
      filename: trackName ?? "",
      track: currentMetadataTrack,
      liveDurationMs: liveDurationRef.current,
    });
    return { ...context, path: current.path, loadId: current.loadId };
  }, [currentMetadataTrack, trackName]);

  const handleSearchLyricsCandidates = useCallback(async (forceRefresh = false) => {
    const context = buildCurrentLyricsContext();
    if (!context) {
      return;
    }
    lyricsCandidatesAbortRef.current?.abort();
    const controller = new AbortController();
    lyricsCandidatesAbortRef.current = controller;
    const requestedPath = context.path;
    const requestedLoadId = context.loadId;
    const isStale = () =>
      controller.signal.aborted ||
      !shouldApplyLookupResult({
        disposed: false,
        requestedPath,
        currentPath:
          activeLoadRef.current.source === "LIVE"
            ? activeLoadRef.current.path
            : null,
        activeSource:
          activeLoadRef.current.source === "LIVE" ? "LIVE" : "DEMO",
        requestedLoadId,
        currentLoadId:
          activeLoadRef.current.source === "LIVE"
            ? activeLoadRef.current.loadId
            : null,
      });
    setLyricsCandidatesOpen(true);
    setLyricsCandidatesLoading(true);
    setLyricsCandidatesError(null);
    setLyricsCandidateBusyId(null);
    try {
      const client = lyricsClientRef.current;
      if (!client) {
        throw new Error("Lyrics client unavailable");
      }
      const result = await client.searchCandidates(context.options, {
        signal: controller.signal,
        force: forceRefresh,
      });
      if (isStale()) {
        return;
      }
      if (result.status === "aborted") {
        setLyricsCandidatesLoading(false);
        return;
      }
      if (result.status === "error") {
        setLyricsCandidates([]);
        setLyricsCandidatesError(
          result.error ?? "Не удалось загрузить варианты текста",
        );
        setLyricsCandidatesLoading(false);
        return;
      }
      setLyricsCandidates(result.candidates);
      setLyricsCandidatesLoading(false);
    } catch (error) {
      if (isStale()) {
        return;
      }
      setLyricsCandidates([]);
      setLyricsCandidatesError(
        error instanceof Error ? error.message : String(error),
      );
      setLyricsCandidatesLoading(false);
    }
  }, [buildCurrentLyricsContext]);

  const handleCloseLyricsCandidates = useCallback(() => {
    lyricsCandidatesAbortRef.current?.abort();
    setLyricsCandidatesOpen(false);
    setLyricsCandidatesLoading(false);
    setLyricsCandidatesError(null);
    setLyricsCandidateBusyId(null);
  }, []);

  const handleSelectLyricsCandidate = useCallback(
    async (candidateId: string) => {
      const candidate = lyricsCandidates.find(
        (item) => item.id === candidateId,
      );
      if (!candidate) {
        return;
      }
      const context = buildCurrentLyricsContext();
      const current = activeLoadRef.current;
      if (!context || current.source !== "LIVE" || current.loadId === null) {
        return;
      }
      const requestedLoadId = current.loadId;
      const requestedPath = context.path;
      const lrclibId = candidate.lrclibId || candidate.id;
      let candidateData = candidate.data
        ? { ...candidate.data, trackId: lrclibId }
        : undefined;
      let syncType = candidate.syncType;
      let hasWordSync = candidate.hasWordSync;

      if (!candidateData) {
        // Manual selection of a rejected/review candidate: fetch this exact
        // LRCLIB record by ID instead of re-running title search.
        const client = lyricsClientRef.current;
        if (!client) {
          setLyricsCandidatesError("LRCLIB client unavailable");
          return;
        }
        setLyricsCandidateBusyId(candidate.id);
        setLyricsCandidatesError(null);
        try {
          const result = await client.getById(lrclibId);
          if (
            activeLoadRef.current.source !== "LIVE" ||
            activeLoadRef.current.loadId !== requestedLoadId ||
            activeLoadRef.current.path !== requestedPath
          ) {
            return;
          }
          if (result.status !== "found") {
            setLyricsCandidatesError(
              result.status === "not_found"
                ? "LRCLIB не вернул текст для выбранной записи"
                : result.status === "error"
                  ? result.message
                  : "Загрузка отменена",
            );
            return;
          }
          candidateData = { ...result.data, trackId: lrclibId };
          hasWordSync = result.data.hasWordSync;
          syncType = result.data.instrumental
            ? "instrumental"
            : result.data.hasWordSync
              ? "word"
              : result.data.lines.length > 0
                ? "line"
                : "plain";
        } catch (error) {
          setLyricsCandidatesError(
            error instanceof Error ? error.message : String(error),
          );
          return;
        } finally {
          setLyricsCandidateBusyId(null);
        }
      }
      if (!candidateData) {
        return;
      }

      const durationSec =
        context.durationMs !== null && context.durationMs > 0
          ? context.durationMs / 1000
          : null;
      const data = { ...candidateData, trackId: lrclibId };
      const cached = addCacheEntry(
        context.cacheKey,
        data,
        "LRCLIB",
        data.hasWordSync ? "word-level" : "line-level",
        durationSec,
      );
      if (!cached) {
        pushToastRef.current("Не удалось сохранить выбранный текст");
        return;
      }
      const savedPin = setPinnedLyrics(context.identity, {
        lrclibId,
        source: "LRCLIB",
        trackName: candidate.trackName,
        artistName: candidate.artistName,
        albumName: candidate.albumName,
        durationSec: candidate.durationSec ?? durationSec,
        syncType,
        hasWordSync,
        selectedAtMs: Date.now(),
      });
      if (!savedPin) {
        pushToastRef.current("Не удалось сохранить выбор текста");
        return;
      }
      const display = resolveLyricsDisplay({ status: "success", data });
      const timeline = buildLyricTimeline(
        {
          plain: display.plain,
          lines: display.lines,
          instrumental: display.instrumental,
        },
        liveDurationRef.current > 0
          ? liveDurationRef.current / 1000
          : undefined,
      );
      lyricsTimelineRef.current = timeline;
      setLyricsTimeline(timeline);
      const syncState = createLyricsSyncState(
        { source: "LIVE", trackKey: context.path },
        timeline.lines,
        lastLivePositionMsRef.current,
      );
      lyricsSyncRef.current = syncState;
      commitLiveLyricIndex(syncState.activeIndex);
      setLyricsState(
        display.state === "ERROR" ? currentLookupFailureState() : display.state,
      );
      setLyricsPlainText(display.plain);
      setLyricsSourceLabel("LRCLIB · ЗАКРЕПЛЕНО");
      setLyricsActiveLrclibId(lrclibId);
      setLyricsPinnedId(lrclibId);
      setLyricsCandidatesOpen(false);
      pushToastRef.current("Текст закреплён для этого трека");
    },
    [buildCurrentLyricsContext, commitLiveLyricIndex, lyricsCandidates],
  );

  const handleClearPinnedLyrics = useCallback(() => {
    const context = buildCurrentLyricsContext();
    if (!context) {
      return;
    }
    clearPinnedLyrics(context.identity);
    removeCacheEntry(context.cacheKey);
    setLyricsPinnedId(null);
    setLyricsActiveLrclibId(null);
    setLyricsReloadNonce((value) => value + 1);
  }, [buildCurrentLyricsContext]);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        // Modal owns its own Escape (including dirty-close confirmation).
        if (playlistModal !== null || confirmRequest !== null) {
          return;
        }
        if (queueOpen) {
          setQueueOpen(false);
          return;
        }
        if (addToPlaylistTrackId !== null) {
          setAddToPlaylistTrackId(null);
          return;
        }
        if (volumePinned) {
          setVolumePinned(false);
          return;
        }
        // Escape works from anywhere, including focused buttons/inputs.
        setActivePanel(null);
        return;
      }
      const target = event.target;
      const action = resolveGlobalShortcut({
        key: event.key,
        code: event.code,
        targetTagName: target instanceof HTMLElement ? target.tagName : null,
        targetIsContentEditable:
          target instanceof HTMLElement && target.isContentEditable,
        modalOpen: playlistModal !== null || confirmRequest !== null,
        ctrlKey: event.ctrlKey,
        metaKey: event.metaKey,
        altKey: event.altKey,
      });
      if (action === "player") {
        setActivePanel(null);
        applyMode("player", "keyboard");
        setCreative((previous) => ({
          ...previous,
          mode: "everyday",
          lastEverydayView: "player",
        }));
      } else if (action === "lyrics") {
        setActivePanel(null);
        applyMode("lyrics", "keyboard");
        setCreative((previous) => ({
          ...previous,
          mode: "everyday",
          lastEverydayView: "lyrics",
        }));
      } else if (action === "kinetic") {
        setActivePanel(null);
        applyMode("kinetic", "keyboard");
        setCreative((previous) => ({ ...previous, mode: "creative" }));
      } else if (action === "togglePlay") {
        event.preventDefault();
        togglePlay();
      }
    };

    return installGlobalKeydown(window, handleKeyDown);
  }, [
    togglePlay,
    playlistModal,
    confirmRequest,
    queueOpen,
    addToPlaylistTrackId,
    volumePinned,
    applyMode,
  ]);

  // System Integration (MPRIS on Linux, SMTC on Windows): control commands
  // arrive from the OS media service and use the existing Player/Queue handlers.
  useEffect(() => {
    if (!isTauriRuntime) {
      return;
    }
    let disposed = false;
    let unlisten: UnlistenFn | undefined;
    void listen<MprisCommand>("system-media-command", (event) => {
      const payload = event.payload;
      if (!payload || typeof payload.action !== "string") {
        return;
      }
      switch (payload.action) {
        case "play": {
          if (activeSourceRef.current !== "LIVE") {
            break;
          }
          if (livePhaseRef.current === "paused") {
            resumeLiveRef.current();
          } else if (
            livePhaseRef.current !== "playing" &&
            livePhaseRef.current !== "loading"
          ) {
            const path = activeTrackPathRef.current;
            if (path) {
              void loadFileRef.current(path);
            } else {
              const state = queueControllerRef.current?.getState();
              const firstItem = state?.items[0]?.itemId;
              if (firstItem) {
                queueControllerRef.current?.playItem(firstItem);
              }
            }
          }
          break;
        }
        case "pause":
          if (
            activeSourceRef.current === "LIVE" &&
            livePhaseRef.current === "playing"
          ) {
            pauseLiveRef.current();
          }
          break;
        case "play_pause":
          togglePlayRef.current();
          break;
        case "stop":
          if (activeSourceRef.current === "LIVE") {
            stopLiveRef.current();
          }
          break;
        case "next":
          queueControllerRef.current?.next();
          break;
        case "previous":
          queueControllerRef.current?.previous(
            livePositionRef.current > 0 ? livePositionRef.current : null,
          );
          break;
        case "seek":
          if (
            typeof payload.positionMs === "number" &&
            Number.isFinite(payload.positionMs)
          ) {
            void seekToRef.current(payload.positionMs);
          }
          break;
      }
    })
      .then((stopListening) => {
        if (disposed) {
          stopListening();
        } else {
          unlisten = stopListening;
        }
      })
      .catch((error) => {
        setIpcError(
          `System media controls are unavailable: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      });
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [isTauriRuntime]);

  // Publish the current track metadata to the OS media service (MPRIS/SMTC).
  // Metadata is sent on snapshot changes; positions come from Player Core.
  useEffect(() => {
    if (!isTauriRuntime) {
      return;
    }
    const update = buildMprisUpdate({
      activeSource,
      activeTrackPath,
      livePhase,
      canSeek,
      durationMs,
      trackName,
      libraryTrack: currentLibraryTrack,
      remoteTrack: currentRemoteTrack,
      queueItem: currentQueueItem?.track ?? null,
      queueState: queueUiState,
    });
    void invoke("system_media_update_metadata", { update }).catch(() => undefined);
  }, [
    isTauriRuntime,
    activeSource,
    activeTrackPath,
    livePhase,
    canSeek,
    durationMs,
    trackName,
    currentLibraryTrack,
    currentRemoteTrack,
    currentQueueItem,
    queueUiState,
  ]);

  // Click-outside closes the add-to-playlist popover.
  useEffect(() => {
    if (!addToPlaylistTrackId) {
      return;
    }
    const handlePointerDown = (event: PointerEvent) => {
      const target = event.target as Node;
      if (
        addToPlaylistTrackId &&
        addToPlRef.current &&
        !addToPlRef.current.contains(target)
      ) {
        setAddToPlaylistTrackId(null);
      }
    };
    window.addEventListener("pointerdown", handlePointerDown);
    return () => window.removeEventListener("pointerdown", handlePointerDown);
  }, [addToPlaylistTrackId]);

  // Click-outside closes a pinned volume popover.
  useEffect(() => {
    if (!volumePinned) {
      return;
    }
    const handlePointerDown = (event: PointerEvent) => {
      if (volumeControlRef.current && !volumeControlRef.current.contains(event.target as Node)) {
        setVolumePinned(false);
      }
    };
    window.addEventListener("pointerdown", handlePointerDown);
    return () => window.removeEventListener("pointerdown", handlePointerDown);
  }, [volumePinned]);

  const dockArtist = activeSource === "LIVE" ? activeArtist : TRACK_META;

  // The panel mirrors the PLAYBACK order (order), not the logical append
  // order — otherwise a shuffled queue displays misleadingly.
  const queueRows = useMemo(() => {
    const byId = new Map(queueUiState.items.map((item) => [item.itemId, item]));
    const ordered = queueUiState.order
      .map((itemId) => byId.get(itemId))
      .filter((item) => item !== undefined);
    return clipVisibleTracks(ordered, 300);
  }, [queueUiState.items, queueUiState.order]);

  const lyricsView = useMemo(
    () =>
      selectLyricsView({
        source: activeSource,
        state: lyricsState,
        timeline: lyricsTimeline,
        activeIndex: -1,
        demoLines: LYRICS,
        demoActiveIndex: 0,
        trackLabel: trackName,
      }),
    [
      activeSource,
      lyricsState,
      lyricsTimeline,
      trackName,
    ],
  );
  const lyricsSyncSummary =
    activeSource === "DEMO"
      ? "DEMO"
      : lyricsState === "FOUND"
        ? lyricsTimeline.kind === "timed"
          ? lyricsTimeline.hasWordSync
            ? "WORD SYNC · ENHANCED LRC"
            : "LINE SYNC · LRC"
          : lyricsTimeline.kind === "plain"
            ? "PLAIN TEXT"
            : lyricsTimeline.kind === "instrumental"
              ? "INSTRUMENTAL"
              : "NO LYRICS"
        : lyricsState === "SEARCHING"
          ? "ПОИСК…"
          : lyricsState === "NOT_FOUND"
            ? "НЕ НАЙДЕНО"
            : lyricsState === "ERROR" || lyricsState === "OFFLINE"
              ? "ОШИБКА"
              : "—";
  const lyricsTrackText =
    activeSource === "LIVE" ? activeTitle : TRACK_TITLE;
  const lyricsArtistText =
    activeSource === "LIVE" ? activeArtist : TRACK_META;
  const lyricsAlbumText =
    activeSource === "LIVE" ? activeAlbum : null;
  const lyricsActiveCandidateId = lyricsPinnedId ?? lyricsActiveLrclibId;
  const canSeekLyrics =
    canSeek && lyricsView.kind === "lines" && lyricsView.source === "LIVE";
  const durationLabel =
    durationMs > 0 ? formatPlaybackTime(durationMs) : "--:--";
  const displayTitle =
    activeSource === "LIVE" ? activeTitle : TRACK_TITLE;
  const liveMeta =
    activeSource === "LIVE"
      ? `${isRemoteActive ? "VK" : "LOCAL FILE"} · ${durationLabel} · PCM TAP`
      : `${TRACK_META} · 30 FPS IPC`;
  const kineticSyncLabel =
    activeSource === "DEMO"
      ? "DEMO PREVIEW"
      : lyricsState === "FOUND"
        ? lyricsTimeline.kind === "timed"
          ? lyricsTimeline.hasWordSync
            ? "WORD SYNC"
            : "LINE SYNC"
          : lyricsTimeline.kind === "plain"
            ? "PLAIN TEXT"
            : lyricsTimeline.kind === "instrumental"
              ? "INSTRUMENTAL"
              : "NO LYRICS"
        : lyricsState === "SEARCHING"
          ? "SEARCHING LYRICS"
          : lyricsState === "IDLE"
            ? "READY"
            : lyricsState;

  const playlistsWritable =
    playlistsLoadState === "loaded" ||
    playlistsLoadState === "empty" ||
    playlistsLoadState === "missing";
  const activeView: ShellNavView | "settings" =
    activePanel === "library"
      ? "library"
      : activePanel === "search"
        ? "search"
        : activePanel === "playlists"
          ? "playlists"
          : activePanel === "settings"
            ? "settings"
            : mode;
  const topbarTitle =
    activeView === "player"
      ? "Плеер"
      : activeView === "lyrics"
        ? "Текст"
        : activeView === "library"
          ? "Библиотека"
          : activeView === "search"
            ? "Поиск"
            : activeView === "playlists"
              ? "Плейлисты"
              : "Настройки";
  const topbarSubtitle =
    activeView === "library" && openAlbum
      ? openAlbum.album
      : activeView === "playlists" && openPlaylist
        ? openPlaylist.name
        : activeView === "player" || activeView === "lyrics"
          ? displayTitle
          : null;
  const handleNavigate = useCallback((view: ShellNavView) => {
    if (view === "library") {
      // Clicking the already-active section returns from album/artist detail
      // to the Library root, matching standard sidebar navigation semantics.
      if (activePanel === "library") {
        setOpenAlbumKey(null);
        setOpenArtistKey(null);
      }
      setCreative((previous) => ({
        ...previous,
        mode: "everyday",
        lastEverydayView: "library",
      }));
      setActivePanel("library");
      applyMode("player");
      return;
    }
    if (view === "search") {
      setCreative((previous) => ({
        ...previous,
        mode: "everyday",
        lastEverydayView: "search",
      }));
      setActivePanel("search");
      applyMode("player");
      return;
    }
    if (view === "playlists") {
      if (activePanel === "playlists") {
        setOpenPlaylistId(null);
        setAddToPlaylistTrackId(null);
        setOpenVkPlaylistId(null);
        setOpenSoundcloudPlaylist(null);
      }
      setCreative((previous) => ({
        ...previous,
        mode: "everyday",
        lastEverydayView: "playlists",
      }));
      setActivePanel("playlists");
      applyMode("player");
      return;
    }
    if (view === "kinetic") {
      setActivePanel(null);
      applyMode("kinetic");
      setCreative((previous) => ({ ...previous, mode: "creative" }));
      return;
    }
    setActivePanel(null);
    applyMode(view);
    setCreative((previous) => ({
      ...previous,
      mode: "everyday",
      lastEverydayView: view,
    }));
  }, [activePanel, applyMode]);

  const handleExperienceModeChange = useCallback(
    (next: "everyday" | "creative") => {
      if (next === "creative") {
        setActivePanel(null);
        applyMode("kinetic");
        setCreative((previous) =>
          previous.mode === "creative"
            ? previous
            : { ...previous, mode: "creative" },
        );
        return;
      }
      const last = creative.lastEverydayView;
      if (last === "library") {
        setActivePanel("library");
        applyMode("player");
      } else if (last === "search") {
        setActivePanel("search");
        applyMode("player");
      } else if (last === "playlists") {
        setActivePanel("playlists");
        applyMode("player");
      } else {
        setActivePanel(null);
        applyMode(last === "lyrics" ? "lyrics" : "player");
      }
      setCreative((previous) =>
        previous.mode === "everyday"
          ? previous
          : { ...previous, mode: "everyday" },
      );
    },
    [creative.lastEverydayView, applyMode],
  );

  const handleCreativeChange = useCallback((next: CreativeSettings) => {
    setCreative(sanitizeCreativeSettings(next));
  }, []);

  const handleSelectScene = useCallback((scene: ShotId | null) => {
    setCreative((previous) => ({ ...previous, scenePin: scene }));
    setKineticScene(scene);
  }, []);

  const handleNextScene = useCallback(() => {
    const controller = kineticControllerRef.current;
    if (controller) {
      const next = controller.cycleScene(1);
      activeKineticSceneRef.current = next;
      setKineticScene(next);
      setCreative((previous) => ({ ...previous, scenePin: next }));
      return;
    }
    setCreative((previous) => {
      const current = previous.scenePin ?? getKineticScene();
      const index = current ? SHOT_IDS.indexOf(current) : -1;
      const next = SHOT_IDS[(index + 1 + SHOT_IDS.length) % SHOT_IDS.length];
      return { ...previous, scenePin: next };
    });
  }, []);

  const handleToggleWorkspace = useCallback(() => {
    setCreative((previous) => ({
      ...previous,
      workspaceCollapsed: !previous.workspaceCollapsed,
    }));
  }, []);

  const toggleQueue = useCallback(() => {
    setQueueOpen((open) => !open);
  }, []);

  return (
    <div
      className={`app app-shell-root mode-${mode}`}
      ref={appRef}
      data-sidebar={sidebarCollapsed ? "collapsed" : "expanded"}
      data-experience={creative.mode}
      data-workspace={creative.workspaceCollapsed ? "collapsed" : "open"}
      data-mode-transition={modeTransition}
      data-kinetic-engine={creative.kineticEngine}
      data-reduced-motion={
        systemReducedMotion || creative.reduceMotion ? "true" : "false"
      }
    >
      <div className="grain" aria-hidden="true" />
      <AppShell
        sidebarCollapsed={sidebarCollapsed}
        sidebar={
          <Sidebar
            activeView={activeView}
            collapsed={sidebarCollapsed}
            experienceMode={creative.mode}
            onExperienceModeChange={handleExperienceModeChange}
            onNavigate={handleNavigate}
            onToggleCollapsed={() => setSidebarCollapsed((value) => !value)}
          />
        }
        background={
          <canvas ref={canvasRef} className="visual-canvas" aria-hidden="true" />
        }
        topbar={
          activeView === "kinetic" ? undefined : (
            <Topbar
              title={topbarTitle}
              subtitle={topbarSubtitle}
              queueOpen={queueOpen}
              settingsOpen={activePanel === "settings"}
              onToggleQueue={toggleQueue}
              onToggleSettings={() =>
                setActivePanel((panel) =>
                  panel === "settings" ? null : "settings",
                )
              }
            />
          )
        }
        player={
          <PersistentPlayer
            artwork={
              <ArtworkThumb
                artworkKey={currentLibraryTrack?.artworkKey ?? null}
                fallbackArtworkKey={resolveAlbumArtworkKey(
                  currentTrackAlbumKey,
                  artworkByAlbum,
                )}
                remoteArtworkUrl={currentRemoteTrack?.artworkUrl ?? null}
                className="album-mark artwork-dock"
              />
            }
            title={displayTitle}
            artist={dockArtist}
            activeSource={activeSource}
            isPlaying={isPlaying}
            shuffle={queueUiState.shuffle}
            repeat={queueUiState.repeat}
            canSeek={canSeek}
            progressRef={progressRef}
            timeRef={timeRef}
            currentTimeLabel={formatPlaybackTime(
              activeSource === "LIVE" ? livePositionRef.current : 0,
            )}
            durationLabel={activeSource === "LIVE" ? durationLabel : "03:00"}
            volume={volume}
            volumeOpen={volumeOpen}
            volumePinned={volumePinned}
            volumeControlRef={volumeControlRef}
            queueOpen={queueOpen}
            onSetVolumeHover={setVolumeHover}
            onChangeVolume={changeVolume}
            onVolumeToggle={dockVolumeClick}
            onQueueToggle={toggleQueue}
            onTogglePlay={togglePlay}
            onPrevious={() =>
              queueControllerRef.current?.previous(
                livePositionRef.current > 0 ? livePositionRef.current : null,
              )
            }
            onNext={() => queueControllerRef.current?.next()}
            onToggleShuffle={() => queueControllerRef.current?.toggleShuffleMode()}
            onCycleRepeat={() => queueControllerRef.current?.cycleRepeatMode()}
            onSeekClick={handleSeekClick}
            onSwitchDemo={() => void startDemo()}
          />
        }
        queuePanel={
          <QueuePanel
            open={queueOpen}
            onClose={() => setQueueOpen(false)}
            queueState={queueUiState}
            rows={queueRows}
            libraryTracksCount={libraryTracks.length}
            durations={durationsById}
            renderArtwork={(item) => {
              const art = artworkByTrackId.get(item.track.id);
              return (
                <ArtworkThumb
                  artworkKey={art?.artworkKey ?? null}
                  fallbackArtworkKey={art?.fallbackArtworkKey ?? null}
                  remoteArtworkUrl={item.track.artworkUrl ?? null}
                  className="artwork-thumb queue-art"
                />
              );
            }}
            addOptions={queueAddOptions}
            onAddPlaylist={handleAddPlaylistToQueueById}
            onAddAlbum={handleAddAlbumToQueue}
            onOpenLibrary={() => {
              setQueueOpen(false);
              setCreative((previous) => ({
                ...previous,
                mode: "everyday",
                lastEverydayView: "library",
              }));
              setActivePanel("library");
              applyMode("player");
            }}
            onOpenPlayer={() => {
              setQueueOpen(false);
              setActivePanel(null);
              applyMode("player");
              setCreative((previous) => ({
                ...previous,
                mode: "everyday",
                lastEverydayView: "player",
              }));
            }}
            onMoveItemTo={(itemId, targetIndex) =>
              queueControllerRef.current?.moveItemTo(itemId, targetIndex)
            }
            onClear={handleRequestClearQueue}
            onPlayAll={playAllLibrary}
            onPlayItem={(itemId) =>
              queueControllerRef.current?.playItem(itemId)
            }
            onMoveUp={(itemId) =>
              queueControllerRef.current?.moveItemUp(itemId)
            }
            onMoveDown={(itemId) =>
              queueControllerRef.current?.moveItemDown(itemId)
            }
            onRemove={(itemId) =>
              queueControllerRef.current?.removeFromQueue(itemId)
            }
          />
        }
        overlays={
          <>
      {dragActive && (
        <div className="drop-overlay" aria-hidden="true">
          <div className="drop-card">
            <p>DROP AUDIO</p>
            <span>{SUPPORTED_DROP_LABEL}</span>
            <small>PLAYS THROUGH THE KAY VISUALIZER</small>
          </div>
        </div>
      )}

      {ipcError && (
        <div className="error-banner" role="alert">
          {ipcError}
        </div>
      )}

      <Presence open={addTracksPlaylist !== null}>
        {addTracksPlaylist ? (
          <PlaylistAddTracksDialog
            playlistName={addTracksPlaylist.name}
            tracks={playlistAddTrackOptions}
            onAdd={(trackId) => {
              void playlistsControllerRef.current?.addTrack(
                addTracksPlaylist.id,
                trackId,
              );
            }}
            onClose={() => setPlaylistAddTracksId(null)}
          />
        ) : null}
      </Presence>

      <Presence open={vkPlaylistAddTarget !== null}>
        {vkPlaylistAddTarget ? (
          <VkPlaylistAddTracksDialog
            playlist={vkPlaylistAddTarget}
            tracks={vkLibraryDoc?.tracks ?? []}
            pending={vkPlaylistPendingAction === "add-track"}
            onAdd={(track) => {
              void addTrackToVkPlaylist(vkPlaylistAddTarget, {
                ref: vkLibraryTrackAddRef(track),
                title: track.title,
              });
            }}
            onClose={() => setVkPlaylistAddTracksId(null)}
          />
        ) : null}
      </Presence>

      <Presence open={vkPlaylistModal !== null}>
        {vkPlaylistModal ? (
          <PlaylistModal
            mode={vkPlaylistModal.mode}
            initialName={
              vkPlaylistModal.mode === "edit"
                ? (findVkPlaylist(vkPlaylistsDoc, vkPlaylistModal.playlistId)
                    ?.title ?? "")
                : ""
            }
            initialDescription={
              vkPlaylistModal.mode === "edit"
                ? (findVkPlaylist(vkPlaylistsDoc, vkPlaylistModal.playlistId)
                    ?.description ?? "")
                : ""
            }
            onSubmit={submitVkPlaylistModal}
            onClose={() => setVkPlaylistModal(null)}
          />
        ) : null}
      </Presence>

      <Presence open={lyricsCandidatesOpen}>
        {lyricsCandidatesOpen ? (
          <LyricsCandidatesDialog
            trackLabel={lyricsTrackText}
            candidates={lyricsCandidates}
            loading={lyricsCandidatesLoading}
            error={lyricsCandidatesError}
            activeId={lyricsActiveCandidateId}
            pinnedId={lyricsPinnedId}
            onSelect={handleSelectLyricsCandidate}
            busyCandidateId={lyricsCandidateBusyId}
            onRetry={() => void handleSearchLyricsCandidates(true)}
            onClose={handleCloseLyricsCandidates}
          />
        ) : null}
      </Presence>

      <Presence open={playlistModal !== null}>
        {playlistModal ? (
          <PlaylistModal
            mode={playlistModal.mode}
            initialName={
              playlistModal.mode === "edit"
                ? (playlistsControllerRef.current?.getPlaylist(playlistModal.playlistId)?.name ?? "")
                : ""
            }
            initialDescription={
              playlistModal.mode === "edit"
                ? (playlistsControllerRef.current?.getPlaylist(playlistModal.playlistId)?.description ?? "")
                : ""
            }
            onSubmit={async (name, description) => {
              if (playlistModal.mode === "create") {
                const created = await handleCreatePlaylist(name, description);
                if (created) {
                  pushToastRef.current(`Плейлист «${created.name}» создан`);
                  setOpenPlaylistId(created.id);
                  return true;
                }
                return false;
              }
              const ok = await playlistsControllerRef.current?.rename(
                playlistModal.playlistId,
                name,
                description,
              );
              if (ok) {
                pushToastRef.current("Плейлист обновлён");
              }
              return ok ?? false;
            }}
            onClose={() => setPlaylistModal(null)}
          />
        ) : null}
      </Presence>

      <Presence open={confirmRequest !== null}>
        {confirmRequest ? (
          <ConfirmDialog
            title={confirmRequest.title}
            message={confirmRequest.message}
            confirmLabel={confirmRequest.confirmLabel}
            cancelLabel={confirmRequest.cancelLabel}
            danger={confirmRequest.danger}
            onConfirm={() => {
              const request = confirmRequest;
              setConfirmRequest(null);
              request.resolve(true);
            }}
            onCancel={() => {
              const request = confirmRequest;
              setConfirmRequest(null);
              request.resolve(false);
            }}
          />
        ) : null}
      </Presence>

      {toasts.length > 0 && (
        <div className="toast-stack" aria-live="polite">
          {toasts.map((toast) => (
            <div
              key={toast.id}
              className={toast.leaving ? "toast leaving" : "toast"}
            >
              {toast.message}
            </div>
          ))}
        </div>
      )}


          </>
        }
      >
        {mode === "player" && (
          <section className="mode-layer player-layer" aria-label="Player mode">
            <div className="track-card">
              <p className="eyebrow">
                NOW PLAYING <span>/</span>{" "}
                {activeSource === "LIVE"
                  ? isRemoteActive
                    ? "VK STREAM"
                    : "LIVE FILE"
                  : "DEMO TRACK"}
              </p>
              {activeSource === "LIVE" ? (
                <h1 className="track-title track-file-title">{displayTitle}</h1>
              ) : (
                <h1 className="track-title">
                  VIOLET
                  <br />
                  <em>STATIC</em>
                </h1>
              )}
              <p className="track-meta">{liveMeta}</p>
              <div className="signal-readout">
                <div className="signal-row">
                  <span>RMS</span>
                  <div className="signal-track">
                    <i className="signal-fill rms" ref={rmsFillRef} />
                  </div>
                </div>
                <div className="signal-row">
                  <span>PEAK</span>
                  <div className="signal-track">
                    <i className="signal-fill peak" ref={peakFillRef} />
                  </div>
                </div>
              </div>
              <p className="demo-note">
                {activeSource === "LIVE"
                  ? "REAL AUDIO / VISUALIZER DRIVEN BY PCM TAP"
                  : "SYNTHETIC ENERGY / NO AUDIO PLAYBACK"}
              </p>
            </div>
          </section>
        )}

        {mode === "lyrics" && (
          <section className="mode-layer lyrics-layer" aria-label="Lyrics mode">
            <div className="lyrics-top">
              <div className="lyrics-meta">
                <p className="eyebrow lyrics-kicker">{lyricsView.kicker}</p>
                <p className="lyrics-meta-line">
                  <span className="lyrics-meta-title" title={lyricsTrackText}>
                    {lyricsTrackText}
                  </span>
                  <span className="lyrics-meta-artist" title={lyricsArtistText}>
                    {lyricsArtistText}
                  </span>
                  {lyricsAlbumText && (
                    <span className="lyrics-meta-album" title={lyricsAlbumText}>
                      {lyricsAlbumText}
                    </span>
                  )}
                  <span className="lyrics-sync-badge">{lyricsSyncSummary}</span>
                  <span className="lyrics-source-badge">{lyricsSourceLabel}</span>
                  {lyricsPinnedId && (
                    <span className="lyrics-pin-badge">ЗАКРЕПЛЕНО</span>
                  )}
                </p>
              </div>
              {activeSource === "LIVE" && (
                <div className="lyrics-actions">
                  {lyricsPinnedId && (
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={handleClearPinnedLyrics}
                    >
                      АВТО
                    </Button>
                  )}
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => void handleSearchLyricsCandidates(false)}
                    disabled={lyricsCandidatesLoading}
                  >
                    ВАРИАНТЫ
                  </Button>
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={() => void handleSearchLyricsCandidates(true)}
                    disabled={lyricsCandidatesLoading}
                  >
                    {lyricsCandidatesLoading ? "ПОИСК…" : "ОБНОВИТЬ ТЕКСТ"}
                  </Button>
                </div>
              )}
            </div>
            {activeSource === "DEMO" ? (
              <DemoLyricsStage
                key={`${activeSource}:${trackName ?? ""}`}
                view={lyricsView}
              />
            ) : (
              <LiveLyricsStage
                key={`${activeSource}:${trackName ?? ""}`}
                view={lyricsView}
                onSeekLine={
                  canSeekLyrics ? handleSeekLyricLine : undefined
                }
              />
            )}
            <p className="lyrics-foot">{lyricsView.footer}</p>
          </section>
        )}

        {mode === "kinetic" && (
          <section className="mode-layer kinetic-layer" aria-label="Kinetic mode">
            {creative.kineticEngine === "v2" && (
              <KineticV2Stage
                controllerRef={kineticV2ControllerRef}
                accent={kineticV2Accent}
                reduceMotion={
                  systemReducedMotion || creative.kineticV2.reduceMotion
                }
                settings={creative.kineticV2}
                emptyMessage={
                  lyricsView.kind === "status" ? lyricsView.detail : null
                }
                onReady={handleKineticV2Ready}
              />
            )}
            <KineticWorkspaceStage
              settings={creative}
              theme={appearance.theme}
              systemReducedMotion={systemReducedMotion}
              albumPalette={creativeAlbumPalette}
              onChange={handleCreativeChange}
              onSelectScene={handleSelectScene}
              onNextScene={handleNextScene}
              onToggleCollapsed={handleToggleWorkspace}
            />
            <div className="kinetic-chrome">
              <div className="kinetic-chrome-title">
                <span className="kinetic-chrome-dot" aria-hidden="true" />
                <span>KINETIC</span>
              </div>
              <p className="kinetic-chrome-track" title={displayTitle}>
                {displayTitle}
              </p>
              <div className="kinetic-chrome-meta">
                <span className="kinetic-chip accent">
                  {activeSource === "LIVE" ? "LIVE" : "DEMO"}
                </span>
                <span className="kinetic-chip">{kineticSyncLabel}</span>
              </div>
              <div className="kinetic-chrome-actions">
                <IconButton
                  className="shell-icon-button kinetic-chrome-action"
                  label={
                    creative.workspaceCollapsed
                      ? "Открыть творческую студию"
                      : "Свернуть творческую студию"
                  }
                  tooltip="СТУДИЯ"
                  aria-pressed={!creative.workspaceCollapsed}
                  onClick={handleToggleWorkspace}
                >
                  <StudioIcon />
                </IconButton>
                <IconButton
                  className="shell-icon-button kinetic-chrome-action"
                  label={queueOpen ? "Закрыть очередь" : "Открыть очередь"}
                  tooltip="ОЧЕРЕДЬ"
                  aria-pressed={queueOpen}
                  onClick={toggleQueue}
                >
                  <QueueIcon />
                </IconButton>
                <IconButton
                  className="shell-icon-button kinetic-chrome-action"
                  label="Настройки"
                  tooltip="НАСТРОЙКИ"
                  aria-pressed={activePanel === "settings"}
                  onClick={() =>
                    setActivePanel((panel) =>
                      panel === "settings" ? null : "settings",
                    )
                  }
                >
                  <SettingsIcon />
                </IconButton>
              </div>
            </div>
          </section>
        )}

        <section
          className="mode-layer library-layer"
          aria-label="Библиотека"
          hidden={activePanel !== "library"}
        >
          <SectionHeader
            eyebrow={
              <>
                БИБЛИОТЕКА <span>/</span>{" "}
                {librarySummaryRu(libraryDoc, vkLibraryTracks.length)}
              </>
            }
            title="МОЯ МУЗЫКА"
            actions={
              <>
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={playAllLibrary}
                  disabled={libraryTracks.length === 0}
                >
                  ИГРАТЬ ВСЁ
                </Button>
                <IconButton
                  className="library-tool-button"
                  onClick={() => void rescanLibrary()}
                  disabled={
                    libraryDoc.folders.length === 0 || libraryBusy !== null
                  }
                  label="Пересканировать библиотеку"
                  tooltip="ПЕРЕСКАНИРОВАТЬ"
                >
                  <RefreshIcon />
                </IconButton>
                <IconButton
                  className="library-tool-button"
                  onClick={() => void rereadLibraryTags()}
                  disabled={
                    libraryDoc.tracks.length === 0 || libraryBusy !== null
                  }
                  label="Перечитать теги файлов"
                  tooltip="ПЕРЕЧИТАТЬ ТЕГИ"
                >
                  <TagsIcon />
                </IconButton>
                <Button
                  className="library-add-button"
                  size="sm"
                  onClick={() => void addMusicFolders()}
                >
                  <FolderPlusIcon />
                  ДОБАВИТЬ ПАПКУ
                </Button>
              </>
            }
          />

          {libraryError && (
            <div className="library-notice error" role="alert">
              <span>{libraryError}</span>
              <IconButton
                className="library-notice-close"
                label="Скрыть сообщение об ошибке"
                tooltip="СКРЫТЬ"
                onClick={() => setLibraryError(null)}
              >
                <CloseIcon />
              </IconButton>
            </div>
          )}
          {libraryBusy && !libraryError && (
            <div className="library-notice" role="status">
              <span className="library-spinner" aria-hidden="true" />
              <span>{libraryBusy}</span>
            </div>
          )}

          {libraryLoaded && allLibraryTracks.length > 0 && (
            <div className="library-toolbar">
              <div className="library-search-wrap">
                <span className="library-search-icon" aria-hidden="true">
                  <SearchIcon />
                </span>
                <input
                  ref={librarySearchRef}
                  type="search"
                  className="library-search"
                  placeholder="Трек, исполнитель или альбом"
                  value={libraryQuery}
                  onChange={(event) => setLibraryQuery(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === "Escape" && libraryQuery) {
                      event.preventDefault();
                      event.stopPropagation();
                      clearLibrarySearch();
                    }
                  }}
                  aria-label="Поиск по библиотеке"
                />
                {libraryQuery && (
                  <IconButton
                    className="library-search-clear"
                    label="Очистить поиск"
                    tooltip="ОЧИСТИТЬ"
                    onClick={clearLibrarySearch}
                  >
                    <CloseIcon />
                  </IconButton>
                )}
              </div>
              <div
                className="library-mode-switch"
                role="tablist"
                aria-label="Разделы библиотеки"
              >
                <button
                  type="button"
                  className={libraryMode === "tracks" ? "active" : ""}
                  onClick={() => selectLibraryMode("tracks")}
                  role="tab"
                  aria-selected={libraryMode === "tracks"}
                >
                  ТРЕКИ
                </button>
                <button
                  type="button"
                  className={libraryMode === "albums" ? "active" : ""}
                  onClick={() => selectLibraryMode("albums")}
                  role="tab"
                  aria-selected={libraryMode === "albums"}
                >
                  АЛЬБОМЫ
                </button>
                <button
                  type="button"
                  className={libraryMode === "artists" ? "active" : ""}
                  onClick={() => selectLibraryMode("artists")}
                  role="tab"
                  aria-selected={libraryMode === "artists"}
                >
                  ИСПОЛНИТЕЛИ
                </button>
              </div>
              <div
                className="library-provider-filter library-source-filter"
                role="group"
                aria-label="Источник музыки"
              >
                <button
                  type="button"
                  className={libraryProviderFilter === "all" ? "active" : ""}
                  aria-pressed={libraryProviderFilter === "all"}
                  onClick={() => setLibraryProviderFilter("all")}
                >
                  ВСЁ <span>{librarySourceCounts.all}</span>
                </button>
                {LIBRARY_SOURCES.map((source) => (
                  <button
                    key={source.id}
                    type="button"
                    className={
                      libraryProviderFilter === source.id ? "active" : ""
                    }
                    aria-pressed={libraryProviderFilter === source.id}
                    onClick={() => setLibraryProviderFilter(source.id)}
                  >
                    {source.label}{" "}
                    <span>{librarySourceCounts[source.id]}</span>
                  </button>
                ))}
              </div>
              <label className="library-sort-control">
                <span className="library-toolbar-label">СОРТИРОВКА</span>
                <select
                  className="library-sort-select"
                  aria-label="Сортировка музыки"
                  value={(() => {
                    const value = `${librarySort}:${librarySortDirection}`;
                    return LIBRARY_SORT_OPTIONS.some((o) => o.value === value)
                      ? value
                      : "custom";
                  })()}
                  onChange={(event) => {
                    const option = LIBRARY_SORT_OPTIONS.find(
                      (candidate) => candidate.value === event.target.value,
                    );
                    if (option) {
                      setLibrarySort(option.sortKey);
                      setLibrarySortDirection(option.direction);
                    }
                  }}
                >
                  {!LIBRARY_SORT_OPTIONS.some(
                    (option) =>
                      option.value === `${librarySort}:${librarySortDirection}`,
                  ) && (
                    <option value="custom" disabled>
                      ТЕКУЩАЯ СОРТИРОВКА
                    </option>
                  )}
                  {LIBRARY_SORT_OPTIONS.map((option) => (
                    <option key={option.value} value={option.value}>
                      {option.label}
                    </option>
                  ))}
                </select>
              </label>
            </div>
          )}

          {libraryLoaded &&
            libraryDoc.folders.length > 0 &&
            !openAlbum &&
            !openArtist && (
            <div className="library-folders" aria-label="Папки библиотеки">
              {libraryDoc.folders.map((folder) => (
                <span
                  key={folder.path}
                  className="library-folder-chip"
                  title={folder.path}
                >
                  <span className="library-folder-icon" aria-hidden="true">
                    <FolderIcon />
                  </span>
                  <span className="library-folder-name">
                    {folderLabel(folder.path)}
                  </span>
                  <IconButton
                    className="library-folder-remove"
                    onClick={() => void removeMusicFolder(folder.path)}
                    label={`Убрать папку ${folder.path}`}
                    tooltip="УБРАТЬ ПАПКУ"
                  >
                    <CloseIcon />
                  </IconButton>
                </span>
              ))}
            </div>
          )}

          <div className="library-body">
            {!libraryLoaded ? (
              <div className="library-loading" role="status">
                <span className="library-spinner" aria-hidden="true" />
                <span>ЗАГРУЖАЕМ БИБЛИОТЕКУ…</span>
              </div>
            ) : allLibraryTracks.length === 0 ? (
              libraryError ? (
                <EmptyState
                  className="compact"
                  role="alert"
                  title="НЕ УДАЛОСЬ ЗАГРУЗИТЬ БИБЛИОТЕКУ"
                  copy={libraryError}
                >
                  <Button
                    onClick={() => {
                      setLibraryLoaded(false);
                      void loadLibrary();
                    }}
                  >
                    ПОВТОРИТЬ
                  </Button>
                </EmptyState>
              ) : (
                <EmptyState
                  className="compact"
                  title="БИБЛИОТЕКА ПУСТА"
                  copy="Добавьте папку с музыкой — KAY просканирует WAV, MP3, FLAC, OGG, M4A, AAC и OPUS — или импортируйте личную библиотеку VK."
                >
                  <Button onClick={() => void addMusicFolders()}>
                    ДОБАВИТЬ ПАПКУ
                  </Button>
                </EmptyState>
              )
            ) : providerFilteredTracks.length === 0 ? (
              <EmptyState
                className="compact"
                title="НЕТ ТРЕКОВ В ВЫБРАННОМ ИСТОЧНИКЕ"
                copy="В библиотеке есть записи других источников. Переключите фильтр или импортируйте VK."
              >
                <Button
                  variant="ghost"
                  onClick={() => setLibraryProviderFilter("all")}
                >
                  ПОКАЗАТЬ ВСЕ
                </Button>
              </EmptyState>
            ) : libraryTracks.length === 0 ? (
              <EmptyState
                className="compact"
                title="НИЧЕГО НЕ НАЙДЕНО"
                copy={
                  libraryQuery
                    ? `По запросу «${libraryQuery}» ничего нет. Проверьте написание или измените запрос.`
                    : "В выбранном источнике нет подходящих записей."
                }
              >
                <Button variant="ghost" onClick={clearLibrarySearch}>
                  СБРОСИТЬ ПОИСК
                </Button>
              </EmptyState>
            ) : libraryMode === "tracks" ? (
              <div className="library-table">
                {renderLibraryTableHead(true)}
                <LibraryTrackList
                  tracks={libraryTracks}
                  resetKey={`${libraryMode}|${libraryQuery}|${librarySort}|${librarySortDirection}|${libraryProviderFilter}`}
                  renderRow={(track, contextTracks) =>
                    renderLibraryTrackRow(track, contextTracks)
                  }
                />
                {libraryTracks.length > 0 && (
                  <p className="library-status library-table-foot">
                    ВСЕГО {libraryTracks.length} ТРЕКОВ
                  </p>
                )}
              </div>
            ) : libraryMode === "albums" ? (
              openAlbum ? (
                <>
                  <div className="album-detail-head">
                    <IconButton
                      className="playlist-back"
                      onClick={() => setOpenAlbumKey(null)}
                      label="Назад к альбомам"
                      tooltip="НАЗАД"
                    >
                      ←
                    </IconButton>
                    <ArtworkThumb
                      artworkKey={openAlbum.artworkKey}
                      fallbackArtworkKey={resolveAlbumArtworkKey(
                        openAlbum.key,
                        artworkByAlbum,
                      )}
                      className="album-card-art large"
                    />
                    <div className="album-detail-copy">
                      <p className="eyebrow">
                        АЛЬБОМ
                        {openAlbum.year ? ` · ${openAlbum.year}` : ""} ·{" "}
                        {pluralizeRu(
                          openAlbumTracks.length,
                          "трек",
                          "трека",
                          "треков",
                        )}
                      </p>
                      <h2 className="library-title">{openAlbum.album}</h2>
                      <p className="album-card-artist">{openAlbum.artist}</p>
                    </div>
                    <div className="album-detail-actions">
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => {
                          if (openAlbumTracks.length === 0) return;
                          queueControllerRef.current?.enqueueTracks(
                            toTrackSnapshots(openAlbumTracks),
                            "add-to-queue",
                          );
                          pushToastRef.current(
                            `Добавлено в очередь: ${openAlbum.album}`,
                          );
                        }}
                        disabled={openAlbumTracks.length === 0}
                      >
                        В ОЧЕРЕДЬ
                      </Button>
                      <Button
                        onClick={() => {
                          // QA-023: Play Album queues exactly the selected album.
                          queueControllerRef.current?.playAll(
                            toTrackSnapshots(openAlbumTracks),
                          );
                        }}
                        disabled={openAlbumTracks.length === 0}
                      >
                        ИГРАТЬ АЛЬБОМ
                      </Button>
                    </div>
                  </div>
                  <div className="library-table no-album album-detail-table">
                    {renderLibraryTableHead(false)}
                    <ul className="library-list">
                      {clipVisibleTracks(openAlbumTracks).visible.map((track) =>
                        renderLibraryTrackRow(track, openAlbumTracks, {
                          showAlbum: false,
                        }),
                      )}
                    </ul>
                    {openAlbumTracks.length > LIBRARY_RENDER_LIMIT && (
                      <p className="library-status library-table-foot">
                        ПОКАЗАНО {LIBRARY_RENDER_LIMIT} ИЗ {openAlbumTracks.length}
                      </p>
                    )}
                  </div>
                </>
              ) : (
                <div className="library-scroll">
                  {albumGroups.length > 0 ? (
                    <div className="album-grid">
                      {albumGroups.slice(0, LIBRARY_CARD_RENDER_LIMIT).map((group) => (
                        <button
                          key={group.key}
                          type="button"
                          className="album-card"
                          onClick={() => setOpenAlbumKey(group.key)}
                        >
                          <ArtworkThumb
                            artworkKey={group.artworkKey}
                            fallbackArtworkKey={resolveAlbumArtworkKey(
                              group.key,
                              artworkByAlbum,
                            )}
                            className="album-card-art"
                          />
                          <span
                            className="album-card-name"
                            title={group.album}
                          >
                            {group.album}
                          </span>
                          <span
                            className="album-card-artist"
                            title={group.artist}
                          >
                            {group.artist}
                          </span>
                          <span className="album-card-meta">
                            {group.year ? `${group.year} · ` : ""}
                            {pluralizeRu(
                              group.tracks.length,
                              "трек",
                              "трека",
                              "треков",
                            )}
                          </span>
                        </button>
                      ))}
                    </div>
                  ) : (
                    <p className="library-status">
                      В БИБЛИОТЕКЕ ПОКА НЕТ АЛЬБОМОВ С ТЕГОМ АЛЬБОМА.
                    </p>
                  )}
                  {albumGroups.length > LIBRARY_CARD_RENDER_LIMIT && (
                    <p className="library-status">
                      ПОКАЗАНО {LIBRARY_CARD_RENDER_LIMIT} ИЗ {albumGroups.length} — УТОЧНИТЕ ПОИСК
                    </p>
                  )}
                  {untaggedTracks.length > 0 && (
                    <div className="untagged-section">
                      <p className="library-section-label">
                        СИНГЛЫ / БЕЗ АЛЬБОМА <span>·</span>{" "}
                        {pluralizeRu(
                          untaggedTracks.length,
                          "трек",
                          "трека",
                          "треков",
                        )}
                      </p>
                      <div className="library-table no-album">
                        {renderLibraryTableHead(false)}
                        <ul className="library-list">
                          {clipVisibleTracks(untaggedTracks, LIBRARY_CARD_RENDER_LIMIT).visible.map((track) =>
                            renderLibraryTrackRow(track, untaggedTracks, {
                              showAlbum: false,
                            }),
                          )}
                        </ul>
                        {untaggedTracks.length > LIBRARY_CARD_RENDER_LIMIT && (
                          <p className="library-status library-table-foot">
                            ПОКАЗАНО {LIBRARY_CARD_RENDER_LIMIT} ИЗ {untaggedTracks.length} — УТОЧНИТЕ ПОИСК
                          </p>
                        )}
                      </div>
                    </div>
                  )}
                </div>
              )
            ) : openArtist ? (
              <>
                <div className="album-detail-head artist-detail-head">
                  <IconButton
                    className="playlist-back"
                    onClick={() => setOpenArtistKey(null)}
                    label="Назад к исполнителям"
                    tooltip="НАЗАД"
                  >
                    ←
                  </IconButton>
                  <ArtworkThumb
                    artworkKey={openArtist.artworkKey}
                    fallbackArtworkKey={null}
                    className="album-card-art large"
                  />
                  <div className="album-detail-copy">
                    <p className="eyebrow">ИСПОЛНИТЕЛЬ</p>
                    <h2 className="library-title">{openArtist.artist}</h2>
                    <p className="album-card-artist">
                      {pluralizeRu(
                        openArtist.trackCount,
                        "трек",
                        "трека",
                        "треков",
                      )}
                      {openArtist.albumCount > 0
                        ? ` · ${pluralizeRu(
                            openArtist.albumCount,
                            "альбом",
                            "альбома",
                            "альбомов",
                          )}`
                        : ""}
                    </p>
                  </div>
                  <div className="album-detail-actions">
                    <Button
                      onClick={() =>
                        queueControllerRef.current?.playAll(
                          toTrackSnapshots(openArtistTracks),
                        )
                      }
                      disabled={openArtistTracks.length === 0}
                    >
                      ИГРАТЬ ВСЁ
                    </Button>
                  </div>
                </div>
                {openArtist.albums.length > 0 && (
                  <div
                    className="artist-albums"
                    aria-label="Альбомы исполнителя"
                  >
                    {openArtist.albums.map((group) => (
                      <button
                        key={group.key}
                        type="button"
                        className="album-card album-card-sm"
                        onClick={() => {
                          setLibraryMode("albums");
                          setOpenArtistKey(null);
                          setOpenAlbumKey(group.key);
                        }}
                      >
                        <ArtworkThumb
                          artworkKey={group.artworkKey}
                          fallbackArtworkKey={resolveAlbumArtworkKey(
                            group.key,
                            artworkByAlbum,
                          )}
                          className="album-card-art"
                        />
                        <span className="album-card-name" title={group.album}>
                          {group.album}
                        </span>
                        <span className="album-card-meta">
                          {pluralizeRu(
                            group.tracks.length,
                            "трек",
                            "трека",
                            "треков",
                          )}
                        </span>
                      </button>
                    ))}
                  </div>
                )}
                <div className="library-table artist-track-table">
                  {renderLibraryTableHead(true)}
                  <ul className="library-list">
                    {clipVisibleTracks(openArtistTracks).visible.map((track) =>
                      renderLibraryTrackRow(track, openArtistTracks),
                    )}
                  </ul>
                  {openArtistTracks.length > LIBRARY_RENDER_LIMIT && (
                    <p className="library-status library-table-foot">
                      ПОКАЗАНО {LIBRARY_RENDER_LIMIT} ИЗ {openArtistTracks.length}
                    </p>
                  )}
                </div>
              </>
            ) : (
              <div className="library-scroll">
                <div className="artist-grid">
                  {artistGroups.slice(0, LIBRARY_CARD_RENDER_LIMIT).map((group) => (
                    <button
                      key={group.key}
                      type="button"
                      className="artist-card"
                      onClick={() => setOpenArtistKey(group.key)}
                    >
                      <ArtworkThumb
                        artworkKey={group.artworkKey}
                        fallbackArtworkKey={null}
                        className="artwork-thumb artist-card-art"
                      />
                      <span className="artist-card-copy">
                        <span
                          className="artist-card-name"
                          title={group.artist}
                        >
                          {group.artist}
                        </span>
                        <span className="artist-card-meta">
                          {pluralizeRu(
                            group.trackCount,
                            "трек",
                            "трека",
                            "треков",
                          )}
                          {group.albumCount > 0
                            ? ` · ${pluralizeRu(
                                group.albumCount,
                                "альбом",
                                "альбома",
                                "альбомов",
                              )}`
                            : ""}
                        </span>
                      </span>
                    </button>
                  ))}
                </div>
                {artistGroups.length > LIBRARY_CARD_RENDER_LIMIT && (
                  <p className="library-status">
                    ПОКАЗАНО {LIBRARY_CARD_RENDER_LIMIT} ИЗ {artistGroups.length} — УТОЧНИТЕ ПОИСК
                  </p>
                )}
              </div>
            )}
          </div>
        </section>

        <section
          className="mode-layer library-layer search-layer"
          aria-label="Поиск"
          hidden={activePanel !== "search"}
        >
          <SectionHeader
            eyebrow={
              <>
                ПОИСК <span>/</span> КАТАЛОГИ МУЗЫКАЛЬНЫХ СЕРВИСОВ
              </>
            }
            title="ПОИСК МУЗЫКИ"
          />
          <GlobalSearchPanel
            vkLibraryDocument={vkLibraryDoc}
            vkConnected={vkAuthPhase === "connected"}
            pendingVkActions={vkActionPending}
            vkCollectionError={vkCollectionError}
            soundcloudStatus={soundcloudProviderStatus}
            soundcloudLikedIds={soundcloudLikedIds}
            onAddToVkMyMusic={(track) => {
              void addTrackToVkMyMusic(track.track_ref, track.file_id);
            }}
            onRemoveFromVkMyMusic={(track) => {
              void removeTrackFromVkMyMusic(
                track.track_ref,
                track.file_id,
                track.title,
              );
            }}
            onSoundcloudLikeChanged={(trackId, liked) =>
              setSoundcloudTrackLiked(trackId, liked)
            }
            onPlaySnapshots={(snapshots, selectedId) => {
              registerRemoteSnapshots(snapshots);
              queueControllerRef.current?.playFromList(snapshots, selectedId);
            }}
            onEnqueueSnapshot={(snapshot) => {
              registerRemoteSnapshots([snapshot]);
              queueControllerRef.current?.enqueueTracks(
                [snapshot],
                "add-to-queue",
              );
              pushToastRef.current(`Добавлено в очередь: ${snapshot.title}`);
            }}
            onOpenSoundcloudPlaylist={(playlist) => {
              void openSoundcloudPlaylistDetail(playlist);
            }}
          />
        </section>

        <section
          className="mode-layer library-layer playlists-layer"
          aria-label="Playlists"
          hidden={activePanel !== "playlists"}
        >
          {openPlaylist ? (
            <PlaylistDetail
              playlist={openPlaylist}
              currentPath={activeTrackPath}
              liveActive={activeSource === "LIVE"}
              resolved={resolvedOpenPlaylist}
              artworkForTrack={artworkForTrackId}
              onBack={() => setOpenPlaylistId(null)}
              onEdit={() =>
                setPlaylistModal({ mode: "edit", playlistId: openPlaylist.id })
              }
              onPlayShuffle={() => handlePlaylistShuffle(openPlaylist)}
              onAddTracks={() => setPlaylistAddTracksId(openPlaylist.id)}
              onDelete={() => {
                void (async () => {
                  const confirmed = await requestConfirm({
                    title: "УДАЛИТЬ ПЛЕЙЛИСТ",
                    message: `Удалить плейлист «${openPlaylist.name}»? Аудиофайлы и библиотека не изменятся.`,
                    confirmLabel: "УДАЛИТЬ",
                    danger: true,
                  });
                  if (!confirmed) {
                    return;
                  }
                  void playlistsControllerRef.current?.remove(openPlaylist.id);
                  setOpenPlaylistId(null);
                  pushToastRef.current("Плейлист удалён");
                })();
              }}
              onPlayAll={() => handlePlaylistPlay(openPlaylist)}
              onAddToQueue={() => handlePlaylistAddToQueue(openPlaylist)}
              onEntryPlay={(index) => handlePlaylistEntryPlay(openPlaylist, index)}
              onEntryPlayNext={(index) => {
                const entry = resolvedOpenPlaylist[index];
                if (entry?.track) {
                  queueControllerRef.current?.enqueueTrackNext({
                    id: entry.track.id,
                    path: entry.track.path,
                    title: entry.track.title,
                    artist: entry.track.artist,
                  });
                }
              }}
              onEntryRemove={(entryId) =>
                playlistsControllerRef.current?.removeEntryFrom(openPlaylist.id, entryId)
              }
              onEntryMove={(entryId, direction) =>
                playlistsControllerRef.current?.moveEntryIn(openPlaylist.id, entryId, direction)
              }
            />
          ) : openVkPlaylistId ? (
            <VkPlaylistDetail
              playlist={openVkPlaylist}
              loadingTracks={vkPlaylistTracksLoading}
              pendingAction={vkPlaylistPendingAction}
              error={vkPlaylistActionError}
              currentPath={activeTrackPath}
              liveActive={activeSource === "LIVE"}
              onBack={() => setOpenVkPlaylistId(null)}
              onRefresh={() => {
                if (openVkPlaylist) {
                  void syncVkPlaylistTracks(
                    openVkPlaylist.owner_id,
                    openVkPlaylist.playlist_id,
                  );
                }
              }}
              onPlayAll={() => {
                if (openVkPlaylist) playVkPlaylist(openVkPlaylist);
              }}
              onPlayShuffle={() => {
                if (openVkPlaylist) playVkPlaylist(openVkPlaylist, true);
              }}
              onAddToQueue={() => {
                if (openVkPlaylist) addVkPlaylistToQueue(openVkPlaylist);
              }}
              onAddTracks={() => {
                if (openVkPlaylist) setVkPlaylistAddTracksId(openVkPlaylist.id);
              }}
              onEdit={() => {
                if (openVkPlaylist) {
                  setVkPlaylistModal({
                    mode: "edit",
                    playlistId: openVkPlaylist.id,
                  });
                }
              }}
              onDelete={() => {
                if (openVkPlaylist) void deleteVkPlaylist(openVkPlaylist);
              }}
              onEntryPlay={(index) => {
                if (!openVkPlaylist) return;
                const snapshots = vkPlaylistToSnapshots(openVkPlaylist);
                const snapshot = snapshots[index];
                if (!snapshot) return;
                registerRemoteSnapshots(snapshots);
                queueControllerRef.current?.playFromList(snapshots, snapshot.id);
              }}
              onEntryPlayNext={(index) => {
                if (!openVkPlaylist) return;
                const snapshot = vkPlaylistToSnapshots(openVkPlaylist)[index];
                if (!snapshot) return;
                registerRemoteSnapshots([snapshot]);
                queueControllerRef.current?.enqueueTrackNext(snapshot);
              }}
              onEntryRemove={(index) => {
                if (openVkPlaylist) {
                  void removeTrackFromVkPlaylist(openVkPlaylist, index);
                }
              }}
              onEntryMove={(index, direction) => {
                if (openVkPlaylist) {
                  void moveTrackInVkPlaylist(openVkPlaylist, index, direction);
                }
              }}
            />
          ) : openSoundcloudPlaylist ? (
            <SoundcloudPlaylistDetail
              playlist={openSoundcloudPlaylist}
              loadingTracks={soundcloudPlaylistLoading}
              error={soundcloudPlaylistError}
              currentPath={activeTrackPath}
              liveActive={activeSource === "LIVE"}
              canDelete={
                Boolean(soundcloudAuthStatus?.account_id) &&
                openSoundcloudPlaylist.owner_id ===
                  soundcloudAuthStatus?.account_id
              }
              onBack={() => {
                setOpenSoundcloudPlaylist(null);
                setSoundcloudPlaylistError(null);
              }}
              onRefresh={() => void refreshSoundcloudPlaylist()}
              onPlayAll={() => {
                const snapshots =
                  soundcloudPlaylistToSnapshots(openSoundcloudPlaylist);
                if (snapshots.length === 0) return;
                registerRemoteSnapshots(snapshots);
                queueControllerRef.current?.playAll(snapshots);
              }}
              onPlayShuffle={() => {
                const snapshots =
                  soundcloudPlaylistToSnapshots(openSoundcloudPlaylist);
                if (snapshots.length === 0) return;
                registerRemoteSnapshots(snapshots);
                queueControllerRef.current?.playShuffled(snapshots);
              }}
              onAddToQueue={() => {
                const snapshots =
                  soundcloudPlaylistToSnapshots(openSoundcloudPlaylist);
                if (snapshots.length === 0) return;
                registerRemoteSnapshots(snapshots);
                queueControllerRef.current?.enqueueTracks(
                  snapshots,
                  "add-to-queue",
                );
                pushToastRef.current(
                  `Добавлено в очередь: ${openSoundcloudPlaylist.title}`,
                );
              }}
              onDelete={() => void deleteSoundcloudPlaylist(openSoundcloudPlaylist)}
              onEntryPlay={(index) => {
                const snapshots =
                  soundcloudPlaylistToSnapshots(openSoundcloudPlaylist);
                const snapshot = snapshots[index];
                if (!snapshot) return;
                registerRemoteSnapshots(snapshots);
                queueControllerRef.current?.playFromList(snapshots, snapshot.id);
              }}
              onEntryPlayNext={(index) => {
                const snapshot =
                  soundcloudPlaylistToSnapshots(openSoundcloudPlaylist)[
                    index
                  ];
                if (!snapshot) return;
                registerRemoteSnapshots([snapshot]);
                queueControllerRef.current?.enqueueTrackNext(snapshot);
              }}
            />
          ) : (
            <>
              <SectionHeader
                eyebrow={
                  <>
                    ПЛЕЙЛИСТЫ <span>/</span>{" "}
                    {pluralizeRu(
                      allUnifiedPlaylists.length,
                      "плейлист",
                      "плейлиста",
                      "плейлистов",
                    )}
                  </>
                }
                title="ВСЕ ПЛЕЙЛИСТЫ"
                actions={
                  <Button
                    onClick={() => setPlaylistModal({ mode: "create" })}
                    disabled={!playlistsWritable}
                  >
                    СОЗДАТЬ ПЛЕЙЛИСТ
                  </Button>
                }
              />

              <div className="playlist-overview-toolbar">
                <div
                  className="library-provider-filter playlist-source-filter"
                  role="group"
                  aria-label="Источник плейлистов"
                >
                  <button
                    type="button"
                    className={playlistSourceFilter === "all" ? "active" : ""}
                    aria-pressed={playlistSourceFilter === "all"}
                    onClick={() => setPlaylistSourceFilter("all")}
                  >
                    ВСЁ <span>{playlistSourceCounts.all}</span>
                  </button>
                  {PLAYLIST_SOURCES.map((source) => (
                    <button
                      key={source.id}
                      type="button"
                      className={
                        playlistSourceFilter === source.id ? "active" : ""
                      }
                      aria-pressed={playlistSourceFilter === source.id}
                      onClick={() => setPlaylistSourceFilter(source.id)}
                    >
                      {source.label}{" "}
                      <span>{playlistSourceCounts[source.id]}</span>
                    </button>
                  ))}
                </div>
                <label className="playlist-overview-sort">
                  <span className="playlist-toolbar-label">СОРТИРОВКА</span>
                  <select
                    className="library-sort-select"
                    value={playlistOverviewSort}
                    onChange={(event) =>
                      setPlaylistOverviewSort(
                        event.target.value as UnifiedPlaylistSortKey,
                      )
                    }
                    aria-label="Сортировка плейлистов"
                  >
                    {UNIFIED_PLAYLIST_SORT_OPTIONS.map((option) => (
                      <option key={option.id} value={option.id}>
                        {option.label}
                      </option>
                    ))}
                  </select>
                </label>
              </div>

              {(playlistsLoadState === "idle" ||
                playlistsLoadState === "loading") && (
                <div className="library-loading" role="status">
                  <span className="library-spinner" aria-hidden="true" />
                  <span>ЗАГРУЖАЕМ ПЛЕЙЛИСТЫ…</span>
                </div>
              )}

              {(playlistsLoadState === "corrupted" ||
                playlistsLoadState === "unreadable" ||
                playlistsLoadState === "error") && (
                <EmptyState
                  className="compact"
                  role="alert"
                  title={
                    playlistsLoadState === "corrupted"
                      ? "ФАЙЛ ПЛЕЙЛИСТОВ ПОВРЕЖДЁН"
                      : playlistsLoadState === "unreadable"
                        ? "ФАЙЛ ПЛЕЙЛИСТОВ НЕДОСТУПЕН"
                        : "ОШИБКА ХРАНИЛИЩА ПЛЕЙЛИСТОВ"
                  }
                  copy={
                    <>
                      Запись поверх файла заблокирована, чтобы не потерять данные.
                      {playlistsLoadState !== "error" &&
                        " Явный сброс сначала сохранит и проверит backup исходного файла."}
                    </>
                  }
                >
                  {(playlistsLoadState === "corrupted" ||
                    playlistsLoadState === "unreadable") && (
                    <Button
                      onClick={() =>
                        void playlistsControllerRef.current?.resetCorrupted()
                      }
                    >
                      СБРОСИТЬ ПЛЕЙЛИСТЫ (С BACKUP)
                    </Button>
                  )}
                </EmptyState>
              )}

              {playlistsLoadState !== "idle" &&
              playlistsLoadState !== "loading" &&
              allUnifiedPlaylists.length === 0 ? (
                <EmptyState
                  className="compact"
                  title="ПЛЕЙЛИСТОВ ПОКА НЕТ"
                  copy="Создайте первый плейлист и собирайте треки из библиотеки."
                >
                  <Button
                    onClick={() => setPlaylistModal({ mode: "create" })}
                    disabled={!playlistsWritable}
                  >
                    СОЗДАТЬ ПЛЕЙЛИСТ
                  </Button>
                </EmptyState>
              ) : sortedUnifiedPlaylists.length === 0 &&
                allUnifiedPlaylists.length > 0 ? (
                <EmptyState
                  className="compact"
                  title="НЕТ ПЛЕЙЛИСТОВ В ВЫБРАННОМ ИСТОЧНИКЕ"
                  copy="Переключите источник или создайте локальный плейлист."
                >
                  <Button
                    variant="ghost"
                    onClick={() => setPlaylistSourceFilter("all")}
                  >
                    ПОКАЗАТЬ ВСЕ
                  </Button>
                </EmptyState>
              ) : (
                <div className="playlist-grid">
                  {sortedUnifiedPlaylists.map((playlist) => {
                    const local = playlist.localPlaylist;
                    const vk = playlist.vkPlaylist;
                    const sc = playlist.soundcloudPlaylist;
                    return (
                      <button
                        key={playlist.id}
                        type="button"
                        className="playlist-card"
                        onClick={() => {
                          if (local) {
                            setOpenVkPlaylistId(null);
                            setOpenSoundcloudPlaylist(null);
                            setOpenPlaylistId(local.id);
                          } else if (vk) {
                            setOpenPlaylistId(null);
                            setOpenSoundcloudPlaylist(null);
                            handleOpenVkPlaylist(vk);
                          } else if (sc) {
                            setOpenPlaylistId(null);
                            setOpenVkPlaylistId(null);
                            void openSoundcloudPlaylistDetail(sc);
                          }
                        }}
                        title="Открыть плейлист"
                      >
                        {local ? (
                          <PlaylistArtwork
                            tracks={local.entries
                              .slice(0, 4)
                              .map((entry) => artworkForTrackId(entry.trackId))}
                            className="playlist-card-art"
                          />
                        ) : (
                          <ArtworkThumb
                            artworkKey={null}
                            remoteArtworkUrl={playlist.artworkUrl}
                            className="artwork-thumb playlist-card-art"
                          />
                        )}
                        <span className="playlist-card-head">
                          <span
                            className={`playlist-card-source source-${playlist.source}`}
                          >
                            {playlistSourceLabel(playlist.source)}
                          </span>
                        </span>
                        <span
                          className="playlist-card-name"
                          title={playlist.name}
                        >
                          {playlist.name}
                        </span>
                        <span className="playlist-card-meta">
                          {playlist.trackCount === null
                            ? "—"
                            : pluralizeRu(
                                playlist.trackCount,
                                "трек",
                                "трека",
                                "треков",
                              )}
                        </span>
                        <span className="playlist-card-date">
                          ДОБАВЛЕН {formatPlaylistDate(playlist.addedAtMs)}
                          {playlist.updatedAtMs !== null
                            ? ` · ИЗМЕНЁН ${formatPlaylistDate(playlist.updatedAtMs)}`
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
                    );
                  })}
                </div>
              )}
            </>
          )}
        </section>

        <section
          className="mode-layer settings-layer"
          aria-label="Настройки"
          hidden={activePanel !== "settings"}
        >
          <SettingsPanel
            appearance={appearance}
            onChange={setAppearance}
            onClose={() => setActivePanel(null)}
            sources={
              <SourcesPanel
                vkDocument={vkLibraryDoc}
                vkLoaded={vkLibraryLoaded}
                vkImporting={vkLibraryImporting}
                vkEnriching={vkEnriching}
                vkEnrichError={vkEnrichError}
                vkProgress={vkImportProgress}
                vkError={vkLibraryError}
                onVkImport={() => void importVkLibrary()}
                onVkCancel={() => void cancelVkImport()}
                vkPlaylistsSyncing={vkPlaylistsSyncing}
                vkPlaylistsError={vkPlaylistsError}
                vkAuthPhase={vkAuthPhase}
                vkAuthAccountName={vkAuthAccountName}
                vkAuthError={vkAuthError}
                vkAuthBusy={vkAuthBusy}
                onVkConnect={() => void connectVk()}
                onVkCancelConnect={() => void cancelVkConnect()}
                onVkDisconnect={() => void disconnectVk()}
                onVkPlaylistsSync={() => void syncVkPlaylists()}
                onVkPlaylistsCreate={() =>
                  setVkPlaylistModal({ mode: "create" })
                }
                soundcloudAuth={soundcloudAuthStatus}
                soundcloudStatus={soundcloudProviderStatus}
                soundcloudAuthError={soundcloudAuthError}
                soundcloudAuthBusy={soundcloudAuthBusy}
                soundcloudLibraryError={soundcloudLibraryError}
                soundcloudLibraryLoading={soundcloudLibraryLoading}
                onSoundcloudConnect={() => void connectSoundcloud()}
                onSoundcloudCancel={() => void cancelSoundcloudConnect()}
                onSoundcloudDisconnect={() => void disconnectSoundcloud()}
                onPlaySoundcloudSnapshots={(snapshots, selectedId) => {
                  registerRemoteSnapshots(snapshots);
                  queueControllerRef.current?.playFromList(
                    snapshots,
                    selectedId,
                  );
                }}
                onEnqueueSoundcloudTrack={(snapshot) => {
                  registerRemoteSnapshots([snapshot]);
                  queueControllerRef.current?.enqueueTracks(
                    [snapshot],
                    "add-to-queue",
                  );
                  pushToastRef.current(
                    `Добавлено в очередь: ${snapshot.title}`,
                  );
                }}
              />
            }
          />
        </section>
      </AppShell>
    </div>
  );
}
export default App;
