// D5 — Persist the shell Sidebar collapsed state (UI preference only).

export const SIDEBAR_STORAGE_KEY = "kay_shell_sidebar_v1";

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

function resolveStorage(storage?: StorageLike | null): StorageLike | null {
  if (storage !== undefined) {
    return storage;
  }
  try {
    if (typeof window !== "undefined" && window.localStorage) {
      return window.localStorage;
    }
  } catch {
    // storage may be unavailable
  }
  return null;
}

export function loadSidebarCollapsed(storage?: StorageLike | null): boolean {
  const target = resolveStorage(storage);
  if (!target) {
    return false;
  }
  try {
    const raw = target.getItem(SIDEBAR_STORAGE_KEY);
    if (!raw) {
      return false;
    }
    const parsed: unknown = JSON.parse(raw);
    return (
      typeof parsed === "object" &&
      parsed !== null &&
      (parsed as { collapsed?: unknown }).collapsed === true
    );
  } catch {
    return false;
  }
}

export function saveSidebarCollapsed(
  collapsed: boolean,
  storage?: StorageLike | null,
): boolean {
  const target = resolveStorage(storage);
  if (!target) {
    return false;
  }
  try {
    target.setItem(
      SIDEBAR_STORAGE_KEY,
      JSON.stringify({ collapsed: collapsed === true }),
    );
    return true;
  } catch {
    return false;
  }
}
