// Player Core P3.1 / Batch 3 — playlist controller with safe persistence.
//
// Persistence + command layer over the pure playlist model.
// Batch 3 (QA-009): load state is tracked explicitly. A corrupted/unreadable
// file or an IPC read error is NEVER converted into an empty writable
// document. Mutations are blocked until a valid document is loaded (or the
// file is confirmed missing) or the user runs the explicit recovery path,
// which asks Rust to verify a raw backup before writing a fresh document.

import {
  addTrackToPlaylist,
  createPlaylist,
  deletePlaylist,
  emptyPlaylistsDocument,
  isPlaylistsDocument,
  moveEntry,
  removeEntry,
  renamePlaylist,
  resolvePlaylistEntries,
  sortPlaylists,
  type Playlist,
  type PlaylistsDocument,
  type PlaylistSortKey,
} from "./playlists.ts";

export type PlaylistsLoadState =
  | "idle"
  | "loading"
  | "loaded"
  | "empty"
  | "missing"
  | "corrupted"
  | "unreadable"
  | "error";

export interface PlaylistsLoadResponse {
  status: "loaded" | "empty" | "missing" | "corrupted" | "unreadable";
  document?: PlaylistsDocument | null;
  error?: string | null;
  path?: string;
}

export interface PlaylistsRecoveryOutcome {
  backupPath?: string | null;
  document: PlaylistsDocument;
}

export interface PlaylistControllerDeps {
  invoke: <T>(command: string, args?: Record<string, unknown>) => Promise<T>;
  onStateChange?: (state: PlaylistsDocument) => void;
  onLoadStateChange?: (state: PlaylistsLoadState) => void;
  onNotice?: (message: string) => void;
  onError?: (message: string) => void;
}

export interface PlaylistController {
  getState(): PlaylistsDocument;
  getLoadState(): PlaylistsLoadState;
  load(): Promise<void>;
  /** Explicit user recovery: backend verifies raw backup before resetting. */
  resetCorrupted(): Promise<boolean>;
  create(name: string, description: string | null): Promise<Playlist | null>;
  rename(
    playlistId: string,
    name: string,
    description: string | null | undefined,
  ): Promise<boolean>;
  remove(playlistId: string): Promise<void>;
  addTrack(playlistId: string, trackId: string): Promise<void>;
  removeEntryFrom(playlistId: string, entryId: string): void;
  moveEntryIn(playlistId: string, entryId: string, direction: -1 | 1): void;
  sorted(sortKey: PlaylistSortKey): Playlist[];
  getPlaylist(playlistId: string): Playlist | null;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function createPlaylistsController(
  deps: PlaylistControllerDeps,
): PlaylistController {
  let state: PlaylistsDocument = emptyPlaylistsDocument();
  let lastPersistedState: PlaylistsDocument = state;
  let loadState: PlaylistsLoadState = "idle";
  let persistChain: Promise<boolean> | null = null;
  let dirty = false;

  const emit = () => deps.onStateChange?.(state);
  function setLoadState(next: PlaylistsLoadState): void {
    loadState = next;
    deps.onLoadStateChange?.(next);
  }
  function isWritable(): boolean {
    return (
      loadState === "loaded" ||
      loadState === "empty" ||
      loadState === "missing"
    );
  }
  function blockIfNotWritable(): boolean {
    if (isWritable()) {
      return true;
    }
    deps.onError?.(
      `Playlists are read-only (${loadState}): resolve the storage problem first`,
    );
    return false;
  }

  /**
   * Serialized persistence loop. Rapid synchronous mutations coalesce into the
   * latest state without losing any of them. On write failure the in-memory
   * state rolls back to the last confirmed persisted document and the error is
   * surfaced (never reported as success).
   */
  function persist(): Promise<boolean> {
    if (!isWritable()) {
      deps.onError?.(
        `Playlists are read-only (${loadState}): resolve the storage problem first`,
      );
      return Promise.resolve(false);
    }
    dirty = true;
    if (persistChain) {
      return persistChain;
    }
    const run = async (): Promise<boolean> => {
      let ok = true;
      try {
        while (dirty) {
          dirty = false;
          const snapshot = state;
          try {
            await deps.invoke("playlists_set", { document: snapshot });
            lastPersistedState = snapshot;
            if (loadState === "missing") {
              setLoadState(snapshot.playlists.length === 0 ? "empty" : "loaded");
            }
          } catch (error) {
            ok = false;
            dirty = false;
            deps.onError?.(errorMessage(error));
            state = lastPersistedState;
            emit();
            break;
          }
        }
      } finally {
        persistChain = null;
      }
      return ok;
    };
    persistChain = run();
    return persistChain;
  }

  function adoptLoadedDocument(
    document: PlaylistsDocument,
    nextState: "loaded" | "empty" | "missing",
  ): void {
    state = document;
    lastPersistedState = document;
    setLoadState(nextState);
    emit();
  }

  const controller: PlaylistController = {
    getState: () => state,
    getLoadState: () => loadState,

    async load() {
      setLoadState("loading");
      try {
        const payload = await deps.invoke<unknown>("playlists_get");
        if (
          payload !== null &&
          typeof payload === "object" &&
          "status" in payload &&
          typeof (payload as { status?: unknown }).status === "string"
        ) {
          const response = payload as PlaylistsLoadResponse;
          switch (response.status) {
            case "loaded":
            case "empty": {
              if (!isPlaylistsDocument(response.document)) {
                setLoadState("corrupted");
                deps.onError?.(
                  "Playlists document has invalid structure — writes are blocked",
                );
                emit();
                return;
              }
              const next =
                response.status === "empty"
                  ? ("empty" as const)
                  : response.document.playlists.length === 0
                    ? ("empty" as const)
                    : ("loaded" as const);
              adoptLoadedDocument(response.document, next);
              return;
            }
            case "missing": {
              const document = isPlaylistsDocument(response.document)
                ? response.document
                : emptyPlaylistsDocument();
              adoptLoadedDocument(document, "missing");
              return;
            }
            case "corrupted": {
              setLoadState("corrupted");
              deps.onError?.(
                response.error ??
                  "Playlists file is corrupted — writes are blocked",
              );
              emit();
              return;
            }
            case "unreadable": {
              setLoadState("unreadable");
              deps.onError?.(
                response.error ??
                  "Playlists file cannot be read — writes are blocked",
              );
              emit();
              return;
            }
            default: {
              setLoadState("error");
              deps.onError?.("Unexpected playlists load response");
              return;
            }
          }
        }
        // Legacy plain-document payload: validate strictly; invalid shape is
        // corruption, never an empty writable document.
        if (isPlaylistsDocument(payload)) {
          adoptLoadedDocument(
            payload,
            payload.playlists.length === 0 ? "empty" : "loaded",
          );
          return;
        }
        setLoadState("corrupted");
        deps.onError?.(
          "Playlists document has invalid schema or structure — writes are blocked",
        );
        emit();
      } catch (error) {
        // IPC/storage read failure: keep any previous state untouched and
        // block writes; do not pretend the file is a valid empty document.
        setLoadState("error");
        deps.onError?.(errorMessage(error));
      }
    },

    async resetCorrupted() {
      if (loadState !== "corrupted" && loadState !== "unreadable") {
        return false;
      }
      try {
        const result = await deps.invoke<PlaylistsRecoveryOutcome>(
          "playlists_reset_corrupted",
        );
        if (!result || !isPlaylistsDocument(result.document)) {
          throw new Error("Recovery returned an invalid playlists document");
        }
        state = result.document;
        lastPersistedState = state;
        setLoadState("empty");
        emit();
        deps.onNotice?.(
          result.backupPath
            ? `Повреждённые плейлисты сохранены в ${result.backupPath}`
            : "Плейлисты сброшены",
        );
        return true;
      } catch (error) {
        deps.onError?.(errorMessage(error));
        return false;
      }
    },

    async create(name, description) {
      if (!blockIfNotWritable()) {
        return null;
      }
      const result = createPlaylist(state, name, description);
      if (result.error || !result.playlist) {
        deps.onError?.(result.error ?? "CREATE FAILED");
        return null;
      }
      state = result.state;
      emit();
      const ok = await persist();
      return ok ? result.playlist : null;
    },

    async rename(playlistId, name, description) {
      if (!blockIfNotWritable()) {
        return false;
      }
      const result = renamePlaylist(state, playlistId, name, description);
      if (result.error) {
        deps.onError?.(result.error);
        return false;
      }
      state = result.state;
      emit();
      return persist();
    },

    async remove(playlistId) {
      if (!blockIfNotWritable()) {
        return;
      }
      const next = deletePlaylist(state, playlistId);
      if (next === state) {
        return;
      }
      state = next;
      emit();
      await persist();
    },

    async addTrack(playlistId, trackId) {
      if (!blockIfNotWritable()) {
        return;
      }
      const result = addTrackToPlaylist(state, playlistId, trackId);
      if (result.error) {
        deps.onError?.(result.error);
        return;
      }
      state = result.state;
      emit();
      await persist();
    },

    removeEntryFrom(playlistId, entryId) {
      if (!blockIfNotWritable()) {
        return;
      }
      const next = removeEntry(state, playlistId, entryId);
      if (next === state) {
        return;
      }
      state = next;
      emit();
      void persist();
    },

    moveEntryIn(playlistId, entryId, direction) {
      if (!blockIfNotWritable()) {
        return;
      }
      const next = moveEntry(state, playlistId, entryId, direction);
      if (next === state) {
        return;
      }
      state = next;
      emit();
      void persist();
    },

    sorted(sortKey) {
      return sortPlaylists(state.playlists, sortKey);
    },

    getPlaylist(playlistId) {
      return state.playlists.find((playlist) => playlist.id === playlistId) ?? null;
    },
  };
  return controller;
}

/** Re-export for App-level resolution (binds the library track map). */
export { resolvePlaylistEntries };
