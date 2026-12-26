// Player Core P2.0 — pure queue model.
//
// No Tauri, no React, no playback: every operation is a pure function over
// immutable state, so the whole queue is testable in node:test. Randomness,
// time and id generation are injected through QueueEnv, which makes shuffle
// and ids deterministic under test.
//
// Core identity rule: an element of the queue (QueueItem.itemId) is NOT the
// track (trackId). The same track may legally appear in the queue several
// times; each occurrence is its own element with its own history entry.

export type RepeatMode = "off" | "all" | "one";

export type QueueSource = "library" | "play-all" | "play-next" | "add-to-queue";

export interface TrackSnapshot {
  id: string;
  path: string;
  title: string;
  artist: string;
  /** Optional metadata for remote/provider tracks (local tracks omit these). */
  album?: string | null;
  durationMs?: number | null;
  artworkUrl?: string | null;
  providerId?: string | null;
  providerTrackId?: string | null;
  genre?: string | null;
}

export interface QueueItem {
  itemId: string;
  trackId: string;
  track: TrackSnapshot;
  source: QueueSource;
  addedAtMs: number;
}

export interface QueueState {
  items: readonly QueueItem[];
  /** Playback order as itemIds; === items order when shuffle is off. */
  order: readonly string[];
  /** Cursor into `order`. */
  cursor: number;
  currentItemId: string | null;
  /** itemId of actually started playbacks, most recent first. */
  history: readonly string[];
  shuffle: boolean;
  repeat: RepeatMode;
}

/** Injected environment: makes randomness/time/ids deterministic in tests. */
export interface QueueEnv {
  random: () => number;
  nowMs: () => number;
  makeId: () => string;
}

export const DEFAULT_QUEUE_ENV: QueueEnv = {
  random: () => Math.random(),
  nowMs: () => Date.now(),
  makeId: () =>
    typeof crypto !== "undefined" && "randomUUID" in crypto
      ? crypto.randomUUID()
      : `q-${Date.now()}-${Math.random().toString(16).slice(2)}`,
};

export function createQueueState(): QueueState {
  return {
    items: [],
    order: [],
    cursor: -1,
    currentItemId: null,
    history: [],
    shuffle: false,
    repeat: "off",
  };
}

/** Position-restart threshold for Previous (P2 spec: 3 seconds). */
export const PREVIOUS_RESTART_THRESHOLD_MS = 3000;
/** Hard cap of consecutive auto-skips over unavailable files. */
export const MAX_CONSECUTIVE_SKIPS = 50;

export type QueueAction =
  | { type: "play"; itemId: string }
  | { type: "restart" }
  | { type: "stop" }
  | { type: "none" };

export interface QueueDecision {
  state: QueueState;
  action: QueueAction;
}

/* --------------------------------- helpers -------------------------------- */

function itemIds(items: readonly QueueItem[]): string[] {
  return items.map((item) => item.itemId);
}

function findItem(
  state: QueueState,
  itemId: string | null,
): QueueItem | null {
  if (itemId === null) {
    return null;
  }
  return state.items.find((item) => item.itemId === itemId) ?? null;
}

/** Fisher–Yates on a copy; rng injected for determinism. */
function shuffled<T>(input: readonly T[], random: () => number): T[] {
  const array = [...input];
  for (let i = array.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    const temp = array[i];
    array[i] = array[j];
    array[j] = temp;
  }
  return array;
}

/** Keep the invariant: shuffle off ⇒ order mirrors items. */
function withOrderMirroringItems(state: QueueState, items: readonly QueueItem[]): QueueState {
  const order = itemIds(items);
  const cursor = state.currentItemId ? order.indexOf(state.currentItemId) : -1;
  return { ...state, items, order, cursor };
}

/* --------------------------------- mutations ------------------------------ */

export function enqueue(
  state: QueueState,
  tracks: readonly TrackSnapshot[],
  source: QueueSource,
  env: QueueEnv = DEFAULT_QUEUE_ENV,
): QueueState {
  if (tracks.length === 0) {
    return state;
  }
  const added: QueueItem[] = tracks.map((track) => ({
    itemId: env.makeId(),
    trackId: track.id,
    track,
    source,
    addedAtMs: env.nowMs(),
  }));
  const items = [...state.items, ...added];
  if (!state.shuffle) {
    return withOrderMirroringItems(state, items);
  }
  // Shuffle on: appended items join the tail of the playback order.
  const order = [...state.order, ...itemIds(added)];
  return { ...state, items, order };
}

/** Insert right after the current element (Play Next). */
export function enqueueNext(
  state: QueueState,
  track: TrackSnapshot,
  env: QueueEnv = DEFAULT_QUEUE_ENV,
): QueueState {
  const item: QueueItem = {
    itemId: env.makeId(),
    trackId: track.id,
    track,
    source: "play-next",
    addedAtMs: env.nowMs(),
  };
  if (!state.shuffle) {
    // Order mirrors items, so the element must physically sit right after
    // the current item inside `items` for Play Next to mean anything.
    const currentIndex = state.currentItemId
      ? state.items.findIndex((existing) => existing.itemId === state.currentItemId)
      : -1;
    const items = [...state.items];
    items.splice(currentIndex + 1, 0, item);
    return withOrderMirroringItems(state, items);
  }
  const items = [...state.items, item];
  // Insert after the cursor in the playback order.
  const order = [...state.order];
  order.splice(state.cursor + 1, 0, item.itemId);
  return { ...state, items, order };
}

/** Remove one element. The currently playing element is protected. */
export function removeItem(
  state: QueueState,
  itemId: string,
): QueueDecision {
  if (itemId === state.currentItemId) {
    return { state, action: { type: "none" } };
  }
  const items = state.items.filter((item) => item.itemId !== itemId);
  if (items.length === state.items.length) {
    return { state, action: { type: "none" } };
  }
  if (!state.shuffle) {
    return {
      state: withOrderMirroringItems(state, items),
      action: { type: "none" },
    };
  }
  const index = state.order.indexOf(itemId);
  const order = state.order.filter((id) => id !== itemId);
  const cursor = index !== -1 && index < state.cursor ? state.cursor - 1 : state.cursor;
  return { state: { ...state, items, order, cursor }, action: { type: "none" } };
}

/**
 * Force-retire one element, including the current one. Used when a load or an
 * active playback fails: the failed item must disappear from items, order and
 * history so it can never be retried or reached by Previous. Other queue item
 * identities are preserved; duplicate trackIds remain independent.
 */
export function retireItem(state: QueueState, itemId: string): QueueState {
  if (!state.items.some((item) => item.itemId === itemId)) {
    return state;
  }
  const orderIndex = state.order.indexOf(itemId);
  const wasCurrent = state.currentItemId === itemId;
  const items = state.items.filter((item) => item.itemId !== itemId);
  const order = state.order.filter((id) => id !== itemId);
  const history = state.history.filter((id) => id !== itemId);
  let currentItemId = state.currentItemId;
  let cursor = state.cursor;
  if (wasCurrent) {
    currentItemId = null;
    cursor =
      order.length === 0 || orderIndex === -1
        ? -1
        : Math.min(Math.max(orderIndex - 1, -1), order.length - 1);
  } else if (currentItemId) {
    cursor = order.indexOf(currentItemId);
  } else if (cursor >= order.length) {
    cursor = order.length - 1;
  }
  return { ...state, items, order, cursor, currentItemId, history };
}

/**
 * Clear the queue. The currently playing element stays (it keeps playing and
 * remains the queue's current item); everything else is removed, history is
 * cleared so Previous cannot jump into removed elements.
 */
export function clearQueue(state: QueueState): QueueState {
  const current = findItem(state, state.currentItemId);
  const items = current ? [current] : [];
  return {
    ...state,
    items,
    order: current ? [current.itemId] : [],
    cursor: current ? 0 : -1,
    history: [],
  };
}

/** Move an element by ±1 inside the *playback* order (the Up Next list). */
export function moveItem(
  state: QueueState,
  itemId: string,
  direction: -1 | 1,
): QueueState {
  // The current element is anchored: moving it would break cursor/current
  // semantics. Blocks next to it are also rejected for the same reason.
  if (itemId === state.currentItemId) {
    return state;
  }
  const order = [...state.order];
  const index = order.indexOf(itemId);
  if (index === -1) {
    return state;
  }
  const target = index + direction;
  if (
    target < 0 ||
    target >= order.length ||
    target === state.cursor ||
    index === state.cursor
  ) {
    return state;
  }
  const swapped = order[target];
  order[index] = swapped;
  order[target] = itemId;
  if (!state.shuffle) {
    // Keep items in the same visible order so nothing resets later.
    const byId = new Map(state.items.map((item) => [item.itemId, item]));
    const items = order
      .map((id) => byId.get(id))
      .filter((item): item is QueueItem => item !== undefined);
    return withOrderMirroringItems(state, items);
  }
  // Cursor follows the current element wherever it now sits.
  const cursor = state.currentItemId ? order.indexOf(state.currentItemId) : state.cursor;
  return { ...state, order, cursor };
}

/**
 * Move an element to an absolute index in the playback order (drag-and-drop).
 * The currently playing element is anchored: it cannot be moved, and when it
 * exists the target is constrained to the Up Next region after it. Item
 * identities (itemId) and duplicate track occurrences are preserved; with
 * shuffle off `items` is rebuilt to mirror the new playback order.
 */
export function moveItemTo(
  state: QueueState,
  itemId: string,
  targetIndex: number,
): QueueState {
  if (!Number.isFinite(targetIndex) || itemId === state.currentItemId) {
    return state;
  }
  const from = state.order.indexOf(itemId);
  if (from === -1 || state.order.length < 2) {
    return state;
  }
  const order = [...state.order];
  const currentPos = state.currentItemId
    ? order.indexOf(state.currentItemId)
    : -1;
  const minIndex = currentPos >= 0 ? currentPos + 1 : 0;
  const target = Math.min(
    order.length - 1,
    Math.max(minIndex, Math.trunc(targetIndex)),
  );
  if (target === from) {
    return state;
  }
  const [moved] = order.splice(from, 1);
  order.splice(target, 0, moved);
  const cursor = state.currentItemId
    ? order.indexOf(state.currentItemId)
    : state.cursor >= 0
      ? Math.min(state.cursor, order.length - 1)
      : -1;
  if (!state.shuffle) {
    const byId = new Map(state.items.map((item) => [item.itemId, item]));
    const items = order
      .map((id) => byId.get(id))
      .filter((item): item is QueueItem => item !== undefined);
    return { ...state, items, order, cursor };
  }
  return { ...state, order, cursor };
}

/** Select an element as current without starting playback decision logic. */
export function selectCurrent(state: QueueState, itemId: string): QueueState {
  const cursor = state.order.indexOf(itemId);
  if (cursor === -1) {
    return state;
  }
  return { ...state, cursor, currentItemId: itemId };
}

/** History is written only after a confirmed successful start. */
export function recordSuccessfulStart(
  state: QueueState,
  itemId: string,
): QueueState {
  const history = state.history[0] === itemId ? state.history : [itemId, ...state.history];
  return selectCurrent({ ...state, history }, itemId);
}

/* --------------------------------- navigation ----------------------------- */

/**
 * Decide what plays after the current element.
 * `reason` distinguishes manual Next from EOS auto-advance; Repeat One
 * repeats only on EOS — a manual Next always moves forward.
 */
export function decideNext(
  state: QueueState,
  reason: "manual" | "eos",
  env: QueueEnv = DEFAULT_QUEUE_ENV,
): QueueDecision {
  // Repeat One + EOS always replays the current element, wherever the cursor
  // is; a manual Next never does (it always moves forward or stops).
  if (reason === "eos" && state.repeat === "one") {
    const current = findItem(state, state.currentItemId);
    if (current) {
      return { state, action: { type: "play", itemId: current.itemId } };
    }
  }
  const nextIndex = state.cursor + 1;
  if (nextIndex < state.order.length) {
    const itemId = state.order[nextIndex];
    return {
      state: { ...state, cursor: nextIndex, currentItemId: itemId },
      action: { type: "play", itemId },
    };
  }
  // End of the playback order.
  if (reason === "manual" && state.repeat === "one") {
    // Manual Next always switches tracks, even with Repeat One.
    return { state, action: { type: "stop" } };
  }
  if (state.repeat === "all" && state.order.length > 0) {
    if (state.shuffle) {
      // New cycle: fresh permutation; current element opens the new order.
      return decideShuffleCycle(state, env);
    }
    return {
      state: { ...state, cursor: 0, currentItemId: state.order[0] },
      action: { type: "play", itemId: state.order[0] },
    };
  }
  return { state, action: { type: "stop" } };
}

/** A fresh shuffle cycle that starts with the current element (anti-seam). */
function decideShuffleCycle(state: QueueState, env: QueueEnv): QueueDecision {
  const current = state.order[state.cursor] ?? null;
  const rest = state.order.filter((_, index) => index !== state.cursor);
  const mixed = shuffled(rest, env.random);
  const order = current ? [current, ...mixed] : mixed;
  return {
    state: {
      ...state,
      order,
      cursor: current ? 0 : -1,
      currentItemId: current,
    },
    action: current ? { type: "play", itemId: current } : { type: "stop" },
  };
}

/**
 * Previous. Position above the threshold restarts the current track;
 * otherwise walk the actual playback history (skipping dangling entries
 * of elements that were removed from the queue).
 */
export function decidePrevious(
  state: QueueState,
  positionMs: number | null | undefined,
): QueueDecision {
  if (
    typeof positionMs === "number" &&
    Number.isFinite(positionMs) &&
    positionMs > PREVIOUS_RESTART_THRESHOLD_MS &&
    state.currentItemId
  ) {
    return { state, action: { type: "restart" } };
  }
  for (const itemId of state.history) {
    if (itemId === state.currentItemId) {
      continue;
    }
    const cursor = state.order.indexOf(itemId);
    if (cursor === -1) {
      continue; // element was removed from the queue
    }
    // Drop the played-back entries from history: previous walks BACKWARD
    // through the stack. Keeping the target would re-push it on the next
    // successful start and cycle between the last two elements forever.
    const targetIndex = state.history.indexOf(itemId);
    return {
      state: {
        ...state,
        cursor,
        currentItemId: itemId,
        history: state.history.slice(targetIndex + 1),
      },
      action: { type: "play", itemId },
    };
  }
  // Nothing playable in history: restart what we have, or nothing.
  if (state.currentItemId) {
    return { state, action: { type: "restart" } };
  }
  return { state, action: { type: "none" } };
}

/* ---------------------------------- modes --------------------------------- */

export function toggleShuffle(state: QueueState, env: QueueEnv = DEFAULT_QUEUE_ENV): QueueState {
  if (state.shuffle) {
    // Off: restore the user's logical order, keep the current element current.
    return { ...withOrderMirroringItems(state, state.items), shuffle: false };
  }
  // On: current element stays first, the rest is Fisher–Yates shuffled.
  const currentId = state.currentItemId ?? state.order[state.cursor] ?? null;
  const rest = state.order.filter((id) => id !== currentId);
  const order = currentId ? [currentId, ...shuffled(rest, env.random)] : shuffled(state.order, env.random);
  return {
    ...state,
    shuffle: true,
    order,
    cursor: currentId ? 0 : -1,
  };
}

export function setRepeat(state: QueueState, repeat: RepeatMode): QueueState {
  return { ...state, repeat };
}

export function cycleRepeat(state: QueueState): QueueState {
  const next: RepeatMode =
    state.repeat === "off" ? "all" : state.repeat === "all" ? "one" : "off";
  return setRepeat(state, next);
}

/* --------------------------------- getters -------------------------------- */

export function getCurrentItem(state: QueueState): QueueItem | null {
  return findItem(state, state.currentItemId);
}

/** Elements that follow the cursor in playback order. */
export function getUpNext(state: QueueState, limit = Infinity): QueueItem[] {
  const byId = new Map(state.items.map((item) => [item.itemId, item]));
  const result: QueueItem[] = [];
  for (let i = state.cursor + 1; i < state.order.length && result.length < limit; i++) {
    const item = byId.get(state.order[i]);
    if (item) {
      result.push(item);
    }
  }
  return result;
}

/**
 * The skip plan for auto-advance: element ids to try in order, bounded by
 * MAX_CONSECUTIVE_SKIPS. A loop, never a recursion; when the plan is empty
 * the queue is effectively over.
 */
export function skipPlan(state: QueueState): string[] {
  const plan: string[] = [];
  for (let i = state.cursor + 1; i < state.order.length && plan.length < MAX_CONSECUTIVE_SKIPS; i++) {
    plan.push(state.order[i]);
  }
  return plan;
}
