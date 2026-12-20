// Player Core P2.1/P2.2 — queue controller (Batch 2 state machine).
//
// The single owner of "what plays next". Bridges the pure queue model
// (queue.ts) to the existing playback path: every start goes through the
// caller-provided `loadFile`, so Lyrics and KINETIC keep their synchronization.
//
// Batch 2 correlation model:
// - A pending load stores { token, itemId, path, loadId }. `loadId` is the
//   Rust-assigned identity from Batch 1, bound by App via bindPendingLoad()
//   (or by the correlated loadFile outcome).
// - Running confirmation requires LIVE source + exact expected loadId + exact
//   trackPath. Stale statuses can never confirm a newer pending item.
// - Failures are handled once through one correlated path (status error while
//   pending or loadFile outcome), retire the failed item (even if current),
//   and continue with a bounded skip chain respecting repeat/shuffle order.
// - Active runtime errors are matched against the active confirmed loadId and
//   handled once per loadId; old errors cannot affect a new queue operation.
// - EOS is accepted only for the active confirmed loadId, at most once per
//   loadId. No global lastRunningSequence is used for correlation.

import {
  clearQueue,
  createQueueState,
  cycleRepeat,
  decideNext,
  decidePrevious,
  enqueue,
  enqueueNext,
  MAX_CONSECUTIVE_SKIPS,
  moveItem,
  moveItemTo,
  recordSuccessfulStart,
  removeItem,
  retireItem,
  selectCurrent,
  toggleShuffle,
  DEFAULT_QUEUE_ENV,
  type QueueAction,
  type QueueEnv,
  type QueueState,
  type TrackSnapshot,
} from "./queue.ts";

/** Shape of the playback status the controller consumes. */
export interface ControllerPlaybackStatus {
  running: boolean;
  source: "DEMO" | "LIVE";
  ended?: boolean | null;
  playbackSequence?: number | null;
  /** Batch 1 load identity. Required for LIVE confirmation/error/EOS. */
  loadId?: number | null;
  trackPath?: string | null;
  positionMs?: number | null;
  durationMs?: number | null;
  error?: string | null;
}

/** Correlated result of one loadFile(path) attempt. */
export interface LoadFileResult {
  ok: boolean;
  path?: string;
  loadId?: number | null;
  error?: string | null;
  /** Request was superseded by a newer load/stop outside the queue. */
  cancelled?: boolean;
}

export interface QueueControllerDeps {
  /** The existing playback entry point (App.tsx loadFile). */
  loadFile: (path: string) => void | LoadFileResult | Promise<void | LoadFileResult>;
  /**
   * Restart the given track in place: seek(0)+resume when the pipeline is
   * still alive, fallback to loadFile after EOS has released it.
   */
  restartCurrent: (path: string) => void | Promise<void>;
  env?: QueueEnv;
  /** Optional observer for UI re-render and toasts. */
  onStateChange?: (state: QueueState) => void;
  onNotice?: (message: string) => void;
}

export interface ToastNotice {
  kind: "info" | "error";
  message: string;
}

export interface QueueController {
  /** Read-only snapshot for UI. */
  getState(): QueueState;
  /** Library-facing operations. */
  enqueueTracks(tracks: readonly TrackSnapshot[], source?: "library" | "add-to-queue" | "play-all"): void;
  enqueueTrackNext(track: TrackSnapshot): void;
  /** Replace the queue with the given list and start the chosen element. */
  playFromList(tracks: readonly TrackSnapshot[], startTrackId: string): void;
  playAll(tracks: readonly TrackSnapshot[]): void;
  /** Replace the queue with a shuffled order and start playing (D7 Shuffle). */
  playShuffled(tracks: readonly TrackSnapshot[]): void;
  playItem(itemId: string): void;
  next(): void;
  previous(positionMs: number | null | undefined): void;
  removeFromQueue(itemId: string): void;
  clearQueueItems(): void;
  moveItemUp(itemId: string): void;
  moveItemDown(itemId: string): void;
  /** Absolute reorder in playback order (drag-and-drop Up Next). */
  moveItemTo(itemId: string, targetIndex: number): void;
  toggleShuffleMode(): void;
  cycleRepeatMode(): void;
  /** Feed every live playback status here (from the audio-status listener). */
  handlePlaybackStatus(status: ControllerPlaybackStatus): void;
  /** Bind the Rust loadId to the currently pending load attempt. */
  bindPendingLoad(path: string, loadId: number): void;
  /**
   * Legacy/outcome entry point. `ok` only binds the loadId and waits for the
   * matching running status; a failure is processed once for the pending item.
   */
  notifyLoadOutcome(path: string, ok: boolean, loadId?: number | null): void;
  /** Restore mode flags after app restart. */
  applyRestoredModes(modes: { shuffle: boolean; repeat: "off" | "all" | "one" }): void;
  getModes(): { shuffle: boolean; repeat: "off" | "all" | "one" };
}

interface PendingLoad {
  token: number;
  itemId: string;
  path: string;
  loadId: number | null;
  /** Whether this load belongs to an EOS/failure auto-advance chain. */
  auto: boolean;
}

interface ActivePlayback {
  itemId: string;
  path: string;
  loadId: number;
}

function isValidLoadId(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isSafeInteger(value) &&
    value > 0
  );
}

function isPromiseLike<T>(value: unknown): value is PromiseLike<T> {
  return (
    value !== null &&
    (typeof value === "object" || typeof value === "function") &&
    typeof (value as { then?: unknown }).then === "function"
  );
}

export function createQueueController(deps: QueueControllerDeps): QueueController {
  const env = deps.env ?? DEFAULT_QUEUE_ENV;
  let state: QueueState = createQueueState();
  let loadToken = 0;
  let pending: PendingLoad | null = null;
  let active: ActivePlayback | null = null;
  // Per-load dedupe of terminal events (Rust loadId is monotonic/unique).
  const handledEosLoadIds = new Set<number>();
  const handledErrorLoadIds = new Set<number>();
  let failureChainCount = 0;
  // Aggregate "failed to play" toasts into one summary notice.
  let failedTitles: string[] = [];
  let failedTimer: ReturnType<typeof setTimeout> | null = null;

  function noticeFailed(title: string): void {
    failedTitles.push(title);
    if (failedTimer) {
      clearTimeout(failedTimer);
    }
    failedTimer = setTimeout(() => {
      if (failedTitles.length > 0) {
        const count = failedTitles.length;
        notice(
          `Не удалось воспроизвести ${count} ${count === 1 ? "трек" : "трека"} — пропущены`,
        );
        failedTitles = [];
      }
      failedTimer = null;
    }, 900);
  }

  const emit = () => deps.onStateChange?.(state);
  const notice = (message: string) => deps.onNotice?.(message);

  function selectCurrentInModel(itemId: string): void {
    state = selectCurrent(state, itemId);
  }

  function findCurrentPath(): string | null {
    const item = state.items.find((candidate) => candidate.itemId === state.currentItemId);
    return item?.track.path ?? null;
  }

  /** Start one queue item and create its correlated pending load. */
  function startItem(itemId: string, options?: { auto?: boolean }): void {
    const item = state.items.find((candidate) => candidate.itemId === itemId);
    if (!item) {
      return;
    }
    selectCurrentInModel(itemId);
    loadToken += 1;
    const token = loadToken;
    pending = {
      token,
      itemId,
      path: item.track.path,
      loadId: null,
      auto: options?.auto ?? false,
    };
    // A new load invalidates the previous confirmed playback identity. Old EOS
    // / running / error statuses must no longer match anything.
    active = null;

    let raw: void | LoadFileResult | Promise<void | LoadFileResult>;
    try {
      raw = deps.loadFile(item.track.path);
    } catch (error) {
      raw = {
        ok: false,
        path: item.track.path,
        loadId: null,
        error: error instanceof Error ? error.message : String(error),
      };
    }
    const onResult = (result: void | LoadFileResult) => {
      handleLoadResult(token, item.track.path, result);
    };
    if (isPromiseLike<void | LoadFileResult>(raw)) {
      Promise.resolve(raw).then(onResult).catch((error) => {
        onResult({
          ok: false,
          path: item.track.path,
          loadId: null,
          error: error instanceof Error ? error.message : String(error),
        });
      });
      return;
    }
    onResult(raw);
  }

  function handleLoadResult(
    token: number,
    attemptPath: string,
    result: void | LoadFileResult,
  ): void {
    if (!result || typeof result !== "object" || typeof result.ok !== "boolean") {
      return; // legacy stub without an outcome; tests drive status/notify.
    }
    if (!pending || pending.token !== token) {
      // Stale outcome for an older attempt: never touch a newer pending item.
      return;
    }
    if (result.path !== undefined && result.path !== attemptPath) {
      return;
    }
    if (result.cancelled) {
      pending = null;
      active = null;
      return;
    }
    if (isValidLoadId(result.loadId)) {
      if (pending.loadId === null) {
        pending.loadId = result.loadId;
      } else if (pending.loadId !== result.loadId) {
        return;
      }
    }
    if (result.ok) {
      // Load command succeeded; confirmation still requires the matching LIVE
      // running status (expected loadId + trackPath).
      return;
    }
    const failed = pending;
    failPending(failed);
    emit();
  }

  function failPending(failed: PendingLoad): void {
    if (!pending || pending.token !== failed.token) {
      return; // already handled (status error + outcome race)
    }
    pending = null;
    active = null;
    const failedItem = state.items.find((item) => item.itemId === failed.itemId);
    noticeFailed(failedItem?.track.title ?? failed.path);
    retireAndContinue(failed.itemId);
  }

  /**
   * Remove the failed element and start the next available element in playback
   * order. Bounded by MAX_CONSECUTIVE_SKIPS; failures never retry the same
   * item because it is retired from items/order/history first.
   */
  function retireAndContinue(failedItemId: string): void {
    const oldOrderIndex = state.order.indexOf(failedItemId);
    state = retireItem(state, failedItemId);
    failureChainCount += 1;
    if (failureChainCount >= MAX_CONSECUTIVE_SKIPS) {
      pending = null;
      active = null;
      notice(
        `Очередь застряла: ${failureChainCount} треков подряд недоступны — остановка.`,
      );
      return;
    }
    if (state.order.length === 0) {
      pending = null;
      active = null;
      notice("Дальше в очереди нет доступных треков — воспроизведение остановлено.");
      return;
    }
    let nextIndex =
      oldOrderIndex >= 0
        ? Math.min(oldOrderIndex, state.order.length)
        : state.cursor + 1;
    if (nextIndex >= state.order.length) {
      if (state.repeat === "all") {
        nextIndex = 0;
      } else {
        state = { ...state, currentItemId: null, cursor: -1 };
        pending = null;
        active = null;
        notice("Дальше в очереди нет доступных треков — воспроизведение остановлено.");
        return;
      }
    }
    const nextItemId = state.order[nextIndex];
    startItem(nextItemId, { auto: true });
  }

  /** Decide and act on the next track after EOS or manual next. */
  function advance(reason: "manual" | "eos"): void {
    const decision = decideNext(state, reason, env);
    state = decision.state;
    const action: QueueAction = decision.action;
    if (action.type === "play") {
      if (reason === "manual") {
        failureChainCount = 0;
      }
      startItem(action.itemId, { auto: reason === "eos" });
      emit();
      return;
    }
    if (action.type === "restart") {
      const currentPath = findCurrentPath();
      if (currentPath) {
        if (pending && state.currentItemId) {
          // Do not seek a pipeline that belongs to a superseded load attempt.
          startItem(state.currentItemId);
        } else {
          void Promise.resolve(deps.restartCurrent(currentPath)).catch(() => undefined);
        }
      }
      emit();
      return;
    }
    if (action.type === "stop") {
      if (pending) {
        pending = null;
        active = null;
      }
      emit();
      return;
    }
    emit();
  }

  /** Replace queue content while preserving playback session modes. */
  function replaceQueue(
    tracks: readonly TrackSnapshot[],
    source: "library" | "play-all",
  ): void {
    const previousModes = { shuffle: state.shuffle, repeat: state.repeat };
    let next = enqueue(
      { ...createQueueState(), shuffle: false, repeat: previousModes.repeat },
      tracks,
      source,
      env,
    );
    if (next.items.length === 0) {
      return;
    }
    const firstItemId = next.items[0].itemId;
    next = selectCurrent(next, firstItemId);
    if (previousModes.shuffle) {
      // Keep the selected first track first; shuffle the rest as a valid
      // permutation (QA-007: modes survive list replacement).
      next = toggleShuffle(next, env);
    }
    state = next;
  }

  const controller: QueueController = {
    getState: () => state,

    enqueueTracks(tracks, source = "add-to-queue") {
      state = enqueue(state, tracks, source, env);
      emit();
    },

    enqueueTrackNext(track) {
      state = enqueueNext(state, track, env);
      notice("Трек добавлен следующим");
      emit();
    },

    playFromList(tracks, startTrackId) {
      // Fresh queue from the current Library view; selected track plays first,
      // the rest of the visible list follows in display order.
      const startIndex = tracks.findIndex((track) => track.id === startTrackId);
      if (startIndex === -1) {
        return;
      }
      const ordered = [...tracks.slice(startIndex), ...tracks.slice(0, startIndex)];
      const before = state;
      replaceQueue(ordered, "library");
      if (state === before || state.items.length === 0) {
        return;
      }
      failureChainCount = 0;
      startItem(state.items[0].itemId);
      emit();
    },

    playAll(tracks) {
      if (tracks.length === 0) {
        return;
      }
      const before = state;
      replaceQueue(tracks, "play-all");
      if (state === before || state.items.length === 0) {
        return;
      }
      failureChainCount = 0;
      startItem(state.items[0].itemId);
      emit();
    },

    playShuffled(tracks) {
      if (tracks.length === 0) {
        return;
      }
      const before = state;
      let next = enqueue(
        {
          ...createQueueState(),
          shuffle: false,
          repeat: state.repeat,
        },
        tracks,
        "play-all",
        env,
      );
      if (next.items.length === 0) {
        return;
      }
      const pickedIndex = Math.min(
        next.items.length - 1,
        Math.max(0, Math.floor(env.random() * next.items.length)),
      );
      const pickedItemId = next.items[pickedIndex].itemId;
      next = selectCurrent(next, pickedItemId);
      next = toggleShuffle(next, env);
      state = next;
      if (state === before || !state.currentItemId) {
        return;
      }
      failureChainCount = 0;
      startItem(state.currentItemId);
      emit();
    },

    playItem(itemId) {
      failureChainCount = 0;
      startItem(itemId);
      emit();
    },

    next() {
      failureChainCount = 0;
      advance("manual");
    },

    previous(positionMs) {
      const decision = decidePrevious(state, positionMs);
      state = decision.state;
      if (decision.action.type === "play") {
        failureChainCount = 0;
        startItem(decision.action.itemId);
      } else if (decision.action.type === "restart") {
        const currentPath = findCurrentPath();
        if (currentPath) {
          if (pending && state.currentItemId) {
            startItem(state.currentItemId);
          } else {
            void Promise.resolve(deps.restartCurrent(currentPath)).catch(() => undefined);
          }
        }
      }
      emit();
    },

    removeFromQueue(itemId) {
      const result = removeItem(state, itemId);
      state = result.state;
      emit();
    },

    clearQueueItems() {
      state = clearQueue(state);
      notice("Очередь очищена");
      emit();
    },

    moveItemUp(itemId) {
      state = moveItem(state, itemId, -1);
      emit();
    },

    moveItemDown(itemId) {
      state = moveItem(state, itemId, 1);
      emit();
    },

    moveItemTo(itemId, targetIndex) {
      state = moveItemTo(state, itemId, targetIndex);
      emit();
    },

    toggleShuffleMode() {
      state = toggleShuffle(state, env);
      emit();
    },

    cycleRepeatMode() {
      state = cycleRepeat(state);
      emit();
    },

    bindPendingLoad(path, loadId) {
      if (!pending || !isValidLoadId(loadId)) {
        return;
      }
      if (pending.path !== path) {
        return;
      }
      if (pending.loadId === null) {
        pending.loadId = loadId;
      } else if (pending.loadId !== loadId) {
        return;
      }
    },

    handlePlaybackStatus(status) {
      if (status.source !== "LIVE") {
        return;
      }
      const statusLoadId = isValidLoadId(status.loadId) ? status.loadId : null;
      const statusPath =
        typeof status.trackPath === "string" && status.trackPath.length > 0
          ? status.trackPath
          : null;

      // Successful start confirmation: strictly matching pending attempt.
      if (status.running && !status.error) {
        if (!pending) {
          return;
        }
        if (statusLoadId === null || pending.loadId === null) {
          return;
        }
        if (statusLoadId !== pending.loadId) {
          return;
        }
        if (statusPath === null || statusPath !== pending.path) {
          return;
        }
        state = recordSuccessfulStart(state, pending.itemId);
        active = {
          itemId: pending.itemId,
          path: pending.path,
          loadId: statusLoadId,
        };
        pending = null;
        failureChainCount = 0;
        emit();
        return;
      }

      if (status.error) {
        // 1) Load failure of the pending item.
        if (pending) {
          if (
            statusLoadId !== null &&
            pending.loadId !== null &&
            statusLoadId === pending.loadId &&
            statusPath === pending.path
          ) {
            const failed = pending;
            failPending(failed);
            emit();
          }
          return;
        }
        // 2) Runtime failure of the active, already confirmed playback.
        if (!active) {
          return;
        }
        if (statusLoadId === null || statusLoadId !== active.loadId) {
          return;
        }
        if (statusPath === null || statusPath !== active.path) {
          return;
        }
        if (handledErrorLoadIds.has(statusLoadId)) {
          return;
        }
        handledErrorLoadIds.add(statusLoadId);
        const failed = active;
        active = null;
        const failedItem = state.items.find((item) => item.itemId === failed.itemId);
        noticeFailed(failedItem?.track.title ?? failed.path);
        retireAndContinue(failed.itemId);
        emit();
        return;
      }

      if (status.ended === true) {
        if (!active) {
          return;
        }
        if (statusLoadId === null || statusLoadId !== active.loadId) {
          return;
        }
        if (statusPath === null || statusPath !== active.path) {
          return;
        }
        if (handledEosLoadIds.has(statusLoadId)) {
          return; // duplicate ended status for the same playback
        }
        handledEosLoadIds.add(statusLoadId);
        active = null;
        advance("eos");
      }
    },

    notifyLoadOutcome(path, ok, loadId) {
      if (!pending || pending.path !== path) {
        return;
      }
      if (isValidLoadId(loadId)) {
        if (pending.loadId === null) {
          pending.loadId = loadId;
        } else if (pending.loadId !== loadId) {
          return;
        }
      }
      if (ok) {
        return; // wait for the matching running status
      }
      const failed = pending;
      failPending(failed);
      emit();
    },

    applyRestoredModes(modes) {
      let next = state;
      if (next.shuffle !== modes.shuffle) {
        next = toggleShuffle(next, env);
      }
      state = { ...next, repeat: modes.repeat };
      emit();
    },

    getModes() {
      return { shuffle: state.shuffle, repeat: state.repeat };
    },
  };

  return controller;
}
