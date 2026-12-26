// SC-02B: SoundCloud OAuth status DTOs and safe UI helpers.
// Tokens and the application secret are never part of these DTOs or state.
export interface SoundCloudAuthStatusDto {
  app_configured: boolean;
  connected: boolean;
  account_id: string | null;
  account_name: string | null;
  expires_at: number | null;
  expires_in_sec: number | null;
  session_expired: boolean;
  reauth_required?: boolean;
  scope?: string | null;
  pending: boolean;
  blocking_reason: string | null;
  last_error: string | null;
}

export interface SoundCloudAuthEventDto {
  status: SoundCloudAuthStatusDto;
  error: string | null;
}

export function soundcloudAuthAccountName(
  status: SoundCloudAuthStatusDto | null | undefined,
): string | null {
  if (!status) {
    return null;
  }
  const name = status.account_name?.trim();
  if (name) {
    return name;
  }
  const id = status.account_id?.trim();
  return id || null;
}

export function soundcloudAuthStateLabel(
  status: SoundCloudAuthStatusDto | null | undefined,
): string {
  if (!status) {
    return "СОСТОЯНИЕ НЕИЗВЕСТНО";
  }
  if (status.pending) {
    return "ПОДКЛЮЧЕНИЕ…";
  }
  if (status.connected) {
    const name = soundcloudAuthAccountName(status);
    return name ? `ПОДКЛЮЧЕНО: ${name}` : "ПОДКЛЮЧЕНО";
  }
  if (status.reauth_required) {
    return "ТРЕБУЕТСЯ ПОВТОРНАЯ АВТОРИЗАЦИЯ";
  }
  if (status.session_expired) {
    return "СЕССИЯ ИСТЕКЛА";
  }
  return "НЕ ПОДКЛЮЧЕНО";
}

export function soundcloudAuthErrorText(cause: unknown): string {
  const raw = cause instanceof Error ? cause.message : String(cause ?? "");
  const text = raw.trim();
  if (!text) {
    return "Не удалось выполнить операцию SoundCloud.";
  }
  const lower = text.toLowerCase();
  if (lower.includes("already in progress")) {
    return "Подключение SoundCloud уже выполняется.";
  }
  if (lower.includes("window was closed")) {
    return "Окно входа SoundCloud было закрыто до завершения авторизации.";
  }
  if (
    lower.includes("not configured") ||
    lower.includes("credentials are invalid")
  ) {
    return "Локальная настройка приложения SoundCloud не найдена. Укажите параметры приложения через локальную конфигурацию (без JSON и frontend).";
  }
  if (lower.includes("timed out")) {
    return "Время ожидания авторизации SoundCloud истекло. Попробуйте снова.";
  }
  if (lower.includes("cancelled") || lower.includes("access_denied")) {
    return "Авторизация SoundCloud отменена.";
  }
  if (lower.includes("state")) {
    return "Проверка безопасности авторизации SoundCloud не пройдена. Повторите подключение.";
  }
  if (lower.includes("invalid_client")) {
    return "SoundCloud отклонил параметры приложения. Проверьте локальную настройку.";
  }
  if (
    lower.includes("invalid_grant") ||
    lower.includes("session expired") ||
    lower.includes("reauthor")
  ) {
    return "Сессия SoundCloud больше недействительна. Подключите аккаунт заново.";
  }
  if (lower.includes("rate limit")) {
    return "Лимит запросов SoundCloud достигнут. Повторите позже.";
  }
  return "Ошибка подключения SoundCloud. Попробуйте ещё раз.";
}
