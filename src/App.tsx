import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
} from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { getCurrentWebview } from "@tauri-apps/api/webview";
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
import { selectLyricsView } from "./lyrics/lyrics-presentation";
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
import { syncLyricsToVisualizer } from "./lyrics/visualizer-sync";
import {
  KineticController,
  type KineticViewSize,
} from "./kinetic";
import { SHOT_IDS, type ShotId } from "./kinetic/shot-types";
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
  clipVisibleTracks,
  defaultSortDirection,
  displayTrack,
  formatTrackDuration,
  emptyLibraryDocument,
  filterAndSortTracks,
  folderLabel,
  isTrackCurrent,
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
import { buildArtistCollections } from "./player/artist-groups";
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
  type PlaylistSortKey,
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
import { prefersReducedMotion } from "./ui/reduced-motion";
import { CreativeWorkspace } from "./ui/creative/CreativeWorkspace";
import {
  applyCreativeToDocument,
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
import { QueuePanel } from "./ui/shell/QueuePanel";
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
  const demoLyricIndexRef = useRef(0);
  const activeLoadRef = useRef<ActiveLoad>(DEMO_ACTIVE_LOAD);
  const loadRequestSeqRef = useRef(0);
  const libraryDocRef = useRef<LibraryDocument>(emptyLibraryDocument());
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

  const [creative, setCreative] = useState<CreativeSettings>(
    () => initialCreativeRef.current!,
  );
  const [mode, setMode] = useState<VisualMode>(() =>
    initialCreativeRef.current!.mode === "creative"
      ? "kinetic"
      : initialCreativeRef.current!.lastEverydayView === "lyrics"
        ? "lyrics"
        : "player",
  );
  const modeRef = useRef<VisualMode>(mode);
  modeRef.current = mode;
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
  const [activeKineticScene, setActiveKineticScene] = useState<ShotId | null>(
    () => initialCreativeRef.current?.scenePin ?? null,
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
  const [demoLyricIndex, setDemoLyricIndex] = useState(0);
  const [libraryDoc, setLibraryDoc] = useState<LibraryDocument>(
    emptyLibraryDocument,
  );
  const [libraryBusy, setLibraryBusy] = useState<string | null>(null);
  const [libraryError, setLibraryError] = useState<string | null>(null);
  const [libraryQuery, setLibraryQuery] = useState("");
  const [libraryMode, setLibraryMode] = useState<LibraryViewMode>(
    () => initialLibraryViewRef.current?.mode ?? "tracks",
  );
  const [openAlbumKey, setOpenAlbumKey] = useState<string | null>(null);
  const [openArtistKey, setOpenArtistKey] = useState<string | null>(null);
  const [librarySort, setLibrarySort] = useState<LibrarySortKey>(
    () => initialLibraryViewRef.current?.sortKey ?? "title",
  );
  const [librarySortDirection, setLibrarySortDirection] =
    useState<LibrarySortDirection>(
      () => initialLibraryViewRef.current?.sortDirection ?? "asc",
    );
  const [libraryLoaded, setLibraryLoaded] = useState(false);
  const [queueUiState, setQueueUiState] = useState<QueueState>(() =>
    createQueueState(),
  );
  const [queueModesHydrated, setQueueModesHydrated] = useState(false);
  /** Single source of truth: the panels are mutually exclusive views. */
  const [activePanel, setActivePanel] = useState<
    "library" | "playlists" | "settings" | null
  >(() => {
    const initial = initialCreativeRef.current!;
    if (initial.mode === "everyday") {
      if (initial.lastEverydayView === "library") return "library";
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
  const [playlistOverviewSort, setPlaylistOverviewSort] =
    useState<PlaylistSortKey>("recent");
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
  const [liveLyricIndex, setLiveLyricIndex] = useState(-1);
  const [lyricsSourceLabel, setLyricsSourceLabel] = useState("—");
  const [lyricsActiveLrclibId, setLyricsActiveLrclibId] = useState<string | null>(null);
  const [lyricsPinnedId, setLyricsPinnedId] = useState<string | null>(null);
  const [lyricsCandidates, setLyricsCandidates] = useState<LyricsCandidateItem[]>([]);
  const [lyricsCandidatesOpen, setLyricsCandidatesOpen] = useState(false);
  const [lyricsCandidatesLoading, setLyricsCandidatesLoading] = useState(false);
  const [lyricsCandidatesError, setLyricsCandidatesError] = useState<string | null>(null);
  const lyricsCandidatesAbortRef = useRef<AbortController | null>(null);
  const [lyricsReloadNonce, setLyricsReloadNonce] = useState(0);

  const activeTrackPath = activeLoad.source === "LIVE" ? activeLoad.path : null;
  libraryDocRef.current = libraryDoc;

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
  const currentTrackAlbumKey = activeTrackSelection.albumKey;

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
        progressRef.current.style.width = `${progressPercent(positionMs, totalMs)}%`;
      }
      if (timeRef.current) {
        timeRef.current.textContent = formatPlaybackTime(positionMs);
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
      setLiveStatus(status);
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
        setVolumeLevel(status.volume);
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
    visualizer.start();
    const initialState = controller.getRenderState(measureText);
    visualizer.setKineticRenderState(initialState);
    const initialScene = initialState.motionPreset as ShotId | null;
    if (initialScene) {
      activeKineticSceneRef.current = initialScene;
      setActiveKineticScene(initialScene);
    }
    visualizer.setKineticTickCallback((nowMs) => {
      const state = controller.tick(nowMs, measureText);
      const shot = state.motionPreset as ShotId | null;
      if (shot && shot !== activeKineticSceneRef.current) {
        activeKineticSceneRef.current = shot;
        setActiveKineticScene(shot);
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
    setActiveKineticScene(shot);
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
    if (controller && visualizer) {
      const source = activeSource;
      const timeline = lyricsTimeline;
      const activeIndex =
        source === "LIVE" ? liveLyricIndex : demoLyricIndex;
      controller.updateTrack({
        source,
        timeline,
        activeIndex,
        plainText: lyricsPlainText,
        state: lyricsState,
        trackName:
          source === "LIVE"
            ? (currentLibraryTrack?.title?.trim() || trackName || "")
            : "",
        artistName: source === "LIVE" ? (currentLibraryTrack?.artist?.trim() ?? "") : "",
        albumName: source === "LIVE" ? (currentLibraryTrack?.album?.trim() ?? "") : "",
        trackPath: source === "LIVE" ? activeTrackPath : null,
        loadId: source === "LIVE" ? activeLoad.loadId : null,
        durationMs: liveStatus?.durationMs ?? null,
        demoLines: LYRICS,
        demoTimedLines: DEMO_TIMED_LINES,
        demoIndex: demoLyricIndex,
      });
      const size = viewSizeFromCanvas();
      if (size) {
        controller.setViewSize(size);
      }
      visualizer.setKineticRenderState(controller.getRenderState(measureText));
    }
  }, [
    lyricsPlainText,
    lyricsState,
    lyricsTimeline,
    liveLyricIndex,
    demoLyricIndex,
    activeSource,
    trackName,
    activeTrackPath,
    activeLoad.loadId,
    currentLibraryTrack?.title,
    currentLibraryTrack?.artist,
    currentLibraryTrack?.album,
    liveStatus?.durationMs,
    measureText,
  ]);

  useEffect(() => {
    visualizerRef.current?.setMode(mode);
  }, [mode]);

  useEffect(() => {
    const visualizer = visualizerRef.current;
    if (!visualizer) {
      return;
    }
    if (isPlaying) {
      visualizer.start();
    } else {
      visualizer.stop();
    }
  }, [isPlaying]);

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
    syncProgress(0, 0);
    clearLyricsTimeline(null, true);
    demoLyricIndexRef.current = 0;
    setDemoLyricIndex(0);
    visualizerRef.current?.resetAudio();

    if (!isTauriRuntime) {
      setDemoPlaying(true);
      visualizerRef.current?.start();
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
      visualizerRef.current?.start();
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

  const libraryTracks = useMemo(
    () =>
      filterAndSortTracks(
        libraryDoc.tracks,
        libraryQuery,
        librarySort,
        librarySortDirection,
      ),
    [libraryDoc.tracks, libraryQuery, librarySort, librarySortDirection],
  );

  // QA-024: real albums only; untagged tracks stay in a separate list and are
  // never merged into a fake "UNKNOWN ALBUM".
  const allAlbumCollections = useMemo(
    () => buildAlbumCollections(libraryDoc.tracks),
    [libraryDoc.tracks],
  );
  const albumCollections = useMemo(
    () => buildAlbumCollections(libraryTracks),
    [libraryTracks],
  );
  const albumGroups = albumCollections.albums;
  const untaggedTracks = albumCollections.untagged;

  const allArtistCollections = useMemo(
    () => buildArtistCollections(libraryDoc.tracks),
    [libraryDoc.tracks],
  );
  const artistCollections = useMemo(
    () => buildArtistCollections(libraryTracks),
    [libraryTracks],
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
  const creativeAlbumSeed = currentLibraryTrack
    ? `${currentLibraryTrack.album ?? ""}|${currentLibraryTrack.artist ?? ""}|${currentLibraryTrack.title ?? ""}`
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

  const libraryRows = useMemo(
    () => clipVisibleTracks(libraryTracks),
    [libraryTracks],
  );

  useEffect(() => {
    void loadLibrary();
  }, [loadLibrary]);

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
      setTrackName(fileNameFromPath(path));
      setDemoPlaying(false);
      setLiveStatus(null);
      setLivePhase("loading");
      liveDurationRef.current = 0;
      syncProgress(0, 0);
      lastFrameAtRef.current = 0;
      visualizerRef.current?.resetAudio();

      try {
        const status = await invoke<PlaybackStatus>("load_track", { uri: path });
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
      resetLiveLyricsPosition,
      syncProgress,
      updateActiveLoad,
    ],
  );

  const librarySnapshots = useMemo<TrackSnapshot[]>(
    () => toTrackSnapshots(libraryTracks),
    [libraryTracks],
  );

  const playTrackInContext = useCallback(
    (track: StoredTrack, contextTracks: readonly StoredTrack[]) => {
      // QA-023: Album Detail uses ONLY that album's tracks as queue context.
      queueControllerRef.current?.playFromList(
        toTrackSnapshots(contextTracks),
        track.id,
      );
    },
    [],
  );

  const addToQueue = useCallback((track: StoredTrack) => {
    const display = displayTrack(track);
    queueControllerRef.current?.enqueueTracks(
      [{ id: track.id, path: track.path, title: display.title, artist: display.artist }],
      "add-to-queue",
    );
  }, []);

  const playTrackNext = useCallback((track: StoredTrack) => {
    const display = displayTrack(track);
    queueControllerRef.current?.enqueueTrackNext({
      id: track.id,
      path: track.path,
      title: display.title,
      artist: display.artist,
    });
  }, []);

  const playAllLibrary = useCallback(() => {
    queueControllerRef.current?.playAll(librarySnapshots);
  }, [librarySnapshots]);

  // ---------- Player Core P3: playlists ----------

  const playlistsSnapshotsById = useMemo(() => {
    const map = new Map<string, TrackSnapshot>();
    for (const track of libraryDoc.tracks) {
      const display = displayTrack(track);
      map.set(track.id, {
        id: track.id,
        path: track.path,
        title: display.title,
        artist: display.artist,
      });
    }
    return map;
  }, [libraryDoc.tracks]);

  const durationsById = useMemo(() => {
    const map = new Map<string, number | null>();
    for (const track of libraryDoc.tracks) {
      map.set(track.id, track.duration_ms);
    }
    return map;
  }, [libraryDoc.tracks]);

  const openPlaylist = playlistsDoc.playlists.find(
    (playlist) => playlist.id === openPlaylistId,
  ) ?? null;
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
    () => sortPlaylists(playlistsDoc.playlists, playlistOverviewSort),
    [playlistsDoc.playlists, playlistOverviewSort],
  );

  const playlistAddTrackOptions = useMemo(() => {
    const collator = new Intl.Collator("en", { sensitivity: "base" });
    return libraryDoc.tracks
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
  }, [libraryDoc.tracks]);

  const queueAddOptions = useMemo(
    () => ({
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
    }),
    [sortedPlaylists, allAlbumCollections],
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
    const current =
      isTrackCurrent(track, activeTrackPath) && activeSource === "LIVE";
    const rowClass = [
      "library-row",
      "lib-track",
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
            <span className="library-row-title" title={display.title}>
              {display.title}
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
        const kineticCtrl = kineticControllerRef.current;
        if (kineticCtrl) {
          kineticCtrl.seek(status.positionMs ?? target);
        }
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
        visualizerRef.current?.start();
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
          },
          onLine: (index) => {
            if (demoLyricIndexRef.current === index) return;
            demoLyricIndexRef.current = index;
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
          visualizerRef.current?.pushAudio(frame);

          const kineticCtrl = kineticControllerRef.current;
          if (kineticCtrl) {
            // K2.8: the audio frame only feeds audio state and the audio clock.
            // The composition/lock/word timeline is advanced once per rendered
            // frame by the visualizer tick, so no work is duplicated here and
            // no per-audio-frame layout allocations happen any more.
            kineticCtrl.updateAudio(frame);
          }

          const app = appRef.current;
          if (app) {
            app.style.setProperty("--rms", frame.rms.toFixed(3));
            app.style.setProperty("--peak", frame.peak.toFixed(3));
            app.style.setProperty("--low", frame.low.toFixed(3));
            app.style.setProperty("--mid", frame.mid.toFixed(3));
            app.style.setProperty("--high", frame.high.toFixed(3));
          }

          if (progressRef.current) {
            if (frame.source === "LIVE") {
              progressRef.current.style.width = `${progressPercent(
                frame.timestampMs,
                liveDurationRef.current,
              )}%`;
            } else {
              const progress = (frame.timestampMs % 180000) / 1800;
              progressRef.current.style.width = `${progress}%`;
            }
          }

          if (timeRef.current) {
            timeRef.current.textContent = formatPlaybackTime(frame.timestampMs);
          }


          if (frame.source === "DEMO") {
            const lyricIndex = Math.floor(frame.sequence / 90) % LYRICS.length;
            if (demoLyricIndexRef.current !== lyricIndex) {
              demoLyricIndexRef.current = lyricIndex;
              setDemoLyricIndex(lyricIndex);
            }
          } else {
            applyLiveLyricsPosition(frame.timestampMs, false);
          }
        });

        unlistenStatus = await listen<PlaybackStatus>("audio-status", (event) => {
          const status = event.payload;
          if (!isAudioStatus(status)) {
            return;
          }
          if (status.source === "LIVE") {
            // One correlated path: stale/previous-load LIVE statuses are
            // rejected here before UI, queue, duration or KINETIC change.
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
          visualizerRef.current?.start();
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
        track: currentLibraryTrack,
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
    currentLibraryTrack?.title,
    currentLibraryTrack?.artist,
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
    setLyricsCandidates([]);
  }, [activeTrackPath, activeLoad.loadId]);

  const buildCurrentLyricsContext = useCallback(() => {
    const current = activeLoadRef.current;
    if (current.source !== "LIVE" || !current.path) {
      return null;
    }
    const context = buildLyricsRequestContext({
      filename: trackName ?? "",
      track: currentLibraryTrack,
      liveDurationMs: liveDurationRef.current,
    });
    return { ...context, path: current.path, loadId: current.loadId };
  }, [currentLibraryTrack, trackName]);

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
  }, []);

  const handleSelectLyricsCandidate = useCallback(
    (candidateId: string) => {
      const candidate = lyricsCandidates.find(
        (item) => item.id === candidateId,
      );
      if (!candidate || !candidate.data || candidate.status === "rejected") {
        return;
      }
      const context = buildCurrentLyricsContext();
      const current = activeLoadRef.current;
      if (!context || current.source !== "LIVE" || current.loadId === null) {
        return;
      }
      const durationSec =
        context.durationMs !== null && context.durationMs > 0
          ? context.durationMs / 1000
          : null;
      const lrclibId = candidate.lrclibId || candidate.id;
      const data = { ...candidate.data, trackId: lrclibId };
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
        syncType: candidate.syncType,
        hasWordSync: candidate.hasWordSync,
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

  const currentQueueItem = queueUiState.items.find(
    (item) => item.itemId === queueUiState.currentItemId,
  );
  const dockArtist =
    activeSource === "LIVE"
      ? (currentLibraryTrack?.artist?.trim() ||
          currentQueueItem?.track.artist ||
          "LOCAL FILE")
      : TRACK_META;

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
        activeIndex: liveLyricIndex,
        demoLines: LYRICS,
        demoActiveIndex: demoLyricIndex,
        trackLabel: trackName,
      }),
    [
      activeSource,
      demoLyricIndex,
      liveLyricIndex,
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
    activeSource === "LIVE"
      ? currentLibraryTrack?.title?.trim() || trackName || TRACK_TITLE
      : TRACK_TITLE;
  const lyricsArtistText =
    activeSource === "LIVE"
      ? currentLibraryTrack?.artist?.trim() ||
        currentQueueItem?.track.artist ||
        "LOCAL FILE"
      : TRACK_META;
  const lyricsAlbumText =
    activeSource === "LIVE" ? currentLibraryTrack?.album?.trim() || null : null;
  const lyricsActiveCandidateId = lyricsPinnedId ?? lyricsActiveLrclibId;
  const canSeekLyrics =
    canSeek && lyricsView.kind === "lines" && lyricsView.source === "LIVE";
  const durationLabel =
    durationMs > 0 ? formatPlaybackTime(durationMs) : "--:--";
  const displayTitle =
    activeSource === "LIVE"
      ? (currentLibraryTrack?.title?.trim() || trackName || TRACK_TITLE)
      : TRACK_TITLE;
  const liveMeta =
    activeSource === "LIVE"
      ? `LOCAL FILE · ${durationLabel} · PCM TAP`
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
    if (view === "playlists") {
      if (activePanel === "playlists") {
        setOpenPlaylistId(null);
        setAddToPlaylistTrackId(null);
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
    setActiveKineticScene(scene);
  }, []);

  const handleNextScene = useCallback(() => {
    const controller = kineticControllerRef.current;
    if (controller) {
      const next = controller.cycleScene(1);
      activeKineticSceneRef.current = next;
      setActiveKineticScene(next);
      setCreative((previous) => ({ ...previous, scenePin: next }));
      return;
    }
    setCreative((previous) => {
      const current = previous.scenePin ?? activeKineticScene;
      const index = current ? SHOT_IDS.indexOf(current) : -1;
      const next = SHOT_IDS[(index + 1 + SHOT_IDS.length) % SHOT_IDS.length];
      return { ...previous, scenePin: next };
    });
  }, [activeKineticScene]);

  const handleToggleWorkspace = useCallback(() => {
    setCreative((previous) => ({
      ...previous,
      workspaceCollapsed: !previous.workspaceCollapsed,
    }));
  }, []);

  const effectiveActiveScene: ShotId | null =
    creative.scenePin ?? activeKineticScene;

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
            currentTimeLabel={
              activeSource === "LIVE"
                ? formatPlaybackTime(liveStatus?.positionMs)
                : "00:00"
            }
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
              queueControllerRef.current?.previous(liveStatus?.positionMs ?? null)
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
                {activeSource === "LIVE" ? "LIVE FILE" : "DEMO TRACK"}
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
                    <i className="signal-fill rms" />
                  </div>
                </div>
                <div className="signal-row">
                  <span>PEAK</span>
                  <div className="signal-track">
                    <i className="signal-fill peak" />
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
            <LyricsStage
              key={`${activeSource}:${trackName ?? ""}`}
              view={lyricsView}
              onSeekLine={
                canSeekLyrics ? handleSeekLyricLine : undefined
              }
            />
            <p className="lyrics-foot">{lyricsView.footer}</p>
          </section>
        )}

        {mode === "kinetic" && (
          <section className="mode-layer kinetic-layer" aria-label="Kinetic mode">
            <CreativeWorkspace
              settings={creative}
              theme={appearance.theme}
              activeScene={effectiveActiveScene}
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
                ЛОКАЛЬНАЯ БИБЛИОТЕКА <span>/</span> {librarySummaryRu(libraryDoc)}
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

          {libraryLoaded && libraryDoc.tracks.length > 0 && (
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
            ) : libraryDoc.tracks.length === 0 ? (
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
                  copy="Добавьте папку с музыкой — KAY просканирует WAV, MP3, FLAC, OGG, M4A, AAC и OPUS."
                >
                  <Button onClick={() => void addMusicFolders()}>
                    ДОБАВИТЬ ПАПКУ
                  </Button>
                </EmptyState>
              )
            ) : libraryTracks.length === 0 ? (
              <EmptyState
                className="compact"
                title="НИЧЕГО НЕ НАЙДЕНО"
                copy={`По запросу «${libraryQuery}» ничего нет. Проверьте написание или измените запрос.`}
              >
                <Button variant="ghost" onClick={clearLibrarySearch}>
                  СБРОСИТЬ ПОИСК
                </Button>
              </EmptyState>
            ) : libraryMode === "tracks" ? (
              <div className="library-table">
                {renderLibraryTableHead(true)}
                <ul className="library-list">
                  {libraryRows.visible.map((track) =>
                    renderLibraryTrackRow(track, libraryTracks),
                  )}
                </ul>
                {libraryRows.clipped > 0 && (
                  <p className="library-status library-table-foot">
                    ПОКАЗАНО {libraryRows.visible.length} ИЗ{" "}
                    {libraryRows.total} — УТОЧНИТЕ ПОИСК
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
                      {openAlbumTracks.map((track) =>
                        renderLibraryTrackRow(track, openAlbumTracks, {
                          showAlbum: false,
                        }),
                      )}
                    </ul>
                  </div>
                </>
              ) : (
                <div className="library-scroll">
                  {albumGroups.length > 0 ? (
                    <div className="album-grid">
                      {albumGroups.map((group) => (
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
                          {untaggedTracks.map((track) =>
                            renderLibraryTrackRow(track, untaggedTracks, {
                              showAlbum: false,
                            }),
                          )}
                        </ul>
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
                    {openArtistTracks.map((track) =>
                      renderLibraryTrackRow(track, openArtistTracks),
                    )}
                  </ul>
                </div>
              </>
            ) : (
              <div className="library-scroll">
                <div className="artist-grid">
                  {artistGroups.map((group) => (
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
              </div>
            )}
          </div>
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
          ) : (
            <>
              <SectionHeader
                eyebrow={
                  <>
                    ПЛЕЙЛИСТЫ <span>/</span>{" "}
                    {pluralizeRu(
                      playlistsDoc.playlists.length,
                      "плейлист",
                      "плейлиста",
                      "плейлистов",
                    )}
                  </>
                }
                title="МОИ ПЛЕЙЛИСТЫ"
                actions={
                  <>
                    <label className="playlist-overview-sort">
                      <span className="playlist-toolbar-label">
                        СОРТИРОВКА
                      </span>
                      <select
                        className="library-sort-select"
                        value={playlistOverviewSort}
                        onChange={(event) =>
                          setPlaylistOverviewSort(
                            event.target.value as PlaylistSortKey,
                          )
                        }
                        aria-label="Сортировка плейлистов"
                      >
                        <option value="recent">НЕДАВНИЕ</option>
                        <option value="name">ПО НАЗВАНИЮ</option>
                        <option value="created">ПО ДАТЕ СОЗДАНИЯ</option>
                      </select>
                    </label>
                    <Button
                      onClick={() => setPlaylistModal({ mode: "create" })}
                      disabled={!playlistsWritable}
                    >
                      СОЗДАТЬ ПЛЕЙЛИСТ
                    </Button>
                  </>
                }
              />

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
              playlistsDoc.playlists.length === 0 ? (
                <EmptyState
                  className="compact"
                  title="ПЛЕЙЛИСТОВ ПОКА НЕТ"
                  copy="Создайте первый плейлист и собирайте треки из локальной библиотеки."
                >
                  <Button
                    onClick={() => setPlaylistModal({ mode: "create" })}
                    disabled={!playlistsWritable}
                  >
                    СОЗДАТЬ ПЛЕЙЛИСТ
                  </Button>
                </EmptyState>
              ) : playlistsDoc.playlists.length > 0 ? (
                <div className="playlist-grid">
                  {sortedPlaylists.map((playlist) => {
                    let totalMs = 0;
                    for (const entry of playlist.entries) {
                      const duration = durationsById.get(entry.trackId);
                      if (
                        typeof duration === "number" &&
                        Number.isFinite(duration) &&
                        duration > 0
                      ) {
                        totalMs += duration;
                      }
                    }
                    const artworkTracks = playlist.entries
                      .slice(0, 4)
                      .map((entry) => artworkForTrackId(entry.trackId));
                    return (
                      <button
                        key={playlist.id}
                        type="button"
                        className="playlist-card"
                        onClick={() => setOpenPlaylistId(playlist.id)}
                        title="Открыть плейлист"
                      >
                        <PlaylistArtwork
                          tracks={artworkTracks}
                          className="playlist-card-art"
                        />
                        <span
                          className="playlist-card-name"
                          title={playlist.name}
                        >
                          {playlist.name}
                        </span>
                        <span className="playlist-card-meta">
                          {pluralizeRu(
                            playlist.entries.length,
                            "трек",
                            "трека",
                            "треков",
                          )}
                          {totalMs > 0
                            ? ` · ${formatTotalDuration(totalMs)}`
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
              ) : null}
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
          />
        </section>
      </AppShell>
    </div>
  );
}
export default App;
