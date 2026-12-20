// Batch 6 (QA-021/QA-022) — keyboard shortcut gate and modal keyboard helpers.
// Pure helpers so shortcut suppression and modal Enter behavior are testable
// without a DOM.

export type GlobalShortcut = "player" | "lyrics" | "kinetic" | "togglePlay" | null;

export interface ShortcutInput {
  key: string;
  code?: string;
  targetTagName?: string | null;
  targetIsContentEditable?: boolean;
  modalOpen: boolean;
  ctrlKey?: boolean;
  metaKey?: boolean;
  altKey?: boolean;
}

/** True for text-entry controls where global shortcuts must not fire. */
export function isEditableShortcutTarget(input: {
  targetTagName?: string | null;
  targetIsContentEditable?: boolean;
}): boolean {
  if (input.targetIsContentEditable) {
    return true;
  }
  const tag = (input.targetTagName ?? "").toUpperCase();
  return (
    tag === "INPUT" ||
    tag === "TEXTAREA" ||
    tag === "SELECT" ||
    tag === "BUTTON"
  );
}

/** Map a keyboard event to a global player shortcut, or null to ignore it. */
export function resolveGlobalShortcut(input: ShortcutInput): GlobalShortcut {
  if (input.modalOpen) {
    return null;
  }
  // Never intercept OS/browser combinations.
  if (input.ctrlKey || input.metaKey || input.altKey) {
    return null;
  }
  if (isEditableShortcutTarget(input)) {
    return null;
  }
  if (input.key === "1") {
    return "player";
  }
  if (input.key === "2") {
    return "lyrics";
  }
  if (input.key === "3") {
    return "kinetic";
  }
  if (input.code === "Space" || input.key === " ") {
    return "togglePlay";
  }
  return null;
}

/**
 * Enter in the playlist description textarea must insert a newline, never
 * submit the modal. Single-line name input may submit via native form.
 */
export function resolveModalEnterBehavior(
  targetTagName: string | null | undefined,
): "newline" | "submit" {
  return (targetTagName ?? "").toUpperCase() === "TEXTAREA"
    ? "newline"
    : "submit";
}

/** Focus trap index helper (Tab / Shift+Tab cycling inside a modal). */
export function nextFocusIndex(
  currentIndex: number,
  count: number,
  shiftKey: boolean,
): number {
  if (count <= 0) {
    return -1;
  }
  if (currentIndex < 0) {
    return shiftKey ? count - 1 : 0;
  }
  if (shiftKey) {
    return currentIndex <= 0 ? count - 1 : currentIndex - 1;
  }
  return currentIndex >= count - 1 ? 0 : currentIndex + 1;
}

export interface KeydownTarget {
  addEventListener(type: "keydown", listener: (event: KeyboardEvent) => void): void;
  removeEventListener(type: "keydown", listener: (event: KeyboardEvent) => void): void;
}

/** Install one global keydown listener; returned cleanup is idempotent. */
export function installGlobalKeydown(
  target: KeydownTarget,
  listener: (event: KeyboardEvent) => void,
): () => void {
  target.addEventListener("keydown", listener);
  let disposed = false;
  return () => {
    if (disposed) {
      return;
    }
    disposed = true;
    target.removeEventListener("keydown", listener);
  };
}
