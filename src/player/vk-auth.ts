// VK Windows UI auth state. Only safe status flags and an optional display
// name cross the Rust/frontend boundary; cookies and web tokens never do.

export type VkAuthPhase =
  | "disconnected"
  | "connecting"
  | "awaiting_auth"
  | "connected"
  | "auth_error"
  | "session_expired";

export interface VkWebAuthStatusDto {
  windowOpen: boolean;
  keyringHasSession: boolean;
  flowRunning: boolean;
}

export interface VkWebAuthOpenDto {
  ok: boolean;
  windowOpen: boolean;
}

export interface VkWebAuthCompleteDto {
  ok?: boolean;
  connected?: boolean;
  accountName?: string | null;
  reason?: string;
}

export interface VkWebAuthRefreshDto {
  ok: boolean;
  connected?: boolean;
  accountName?: string | null;
  userIdPresent?: boolean;
  lifetimeSeconds?: number;
}

export interface VkWebAuthDisconnectDto {
  ok: boolean;
  connected: boolean;
}

export function vkAuthStateLabel(
  phase: VkAuthPhase,
  accountName: string | null,
): string {
  switch (phase) {
    case "connected":
      return accountName ? `ПОДКЛЮЧЕНО: ${accountName}` : "ПОДКЛЮЧЕНО";
    case "connecting":
      return "ПОДКЛЮЧЕНИЕ…";
    case "awaiting_auth":
      return "ОЖИДАНИЕ ВХОДА В VK";
    case "auth_error":
      return "ОШИБКА ПОДКЛЮЧЕНИЯ";
    case "session_expired":
      return "СЕССИЯ ИСТЕКЛА";
    default:
      return "НЕ ПОДКЛЮЧЕНО";
  }
}

export function vkAuthErrorText(cause: unknown): string {
  const raw = cause instanceof Error ? cause.message : String(cause ?? "");
  const lower = raw.trim().toLowerCase();
  if (!lower) {
    return "Не удалось выполнить операцию VK.";
  }
  if (lower.includes("auth window is not open")) {
    return "Окно входа VK закрыто до завершения авторизации. Попробуйте подключить VK заново.";
  }
  if (lower.includes("not available yet")) {
    return "Вход в VK ещё не завершён.";
  }
  if (
    lower.includes("web_token rejected") ||
    lower.includes("web_token exchange") ||
    lower.includes("session expired")
  ) {
    return "VK не подтвердил сессию. Войдите в аккаунт заново.";
  }
  if (
    lower.includes("not connected") ||
    lower.includes("session cookies are not available")
  ) {
    return "Сохранённая сессия VK не найдена. Подключите VK.";
  }
  if (lower.includes("failed") || lower.includes("unexpected")) {
    return "Сервис VK временно недоступен. Проверьте соединение и попробуйте снова.";
  }
  return "Не удалось подключить VK. Попробуйте ещё раз.";
}
