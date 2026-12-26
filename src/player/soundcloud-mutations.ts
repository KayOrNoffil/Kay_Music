// SC-06: SoundCloud read/write command DTO helpers.
export interface SoundCloudMutationResultDto {
  ok: boolean;
  track_id: string | null;
  user_id: string | null;
  playlist_id: string | null;
  message: string | null;
}

export function soundcloudMutationErrorText(cause: unknown): string {
  const raw = cause instanceof Error ? cause.message : String(cause ?? "");
  const text = raw.trim();
  if (!text) return "Не удалось выполнить действие SoundCloud.";
  const lower = text.toLowerCase();
  if (lower.includes("not connected") || lower.includes("authorization")) {
    return "SoundCloud не подключён. Подключите аккаунт заново.";
  }
  if (lower.includes("rate limit")) {
    return "Лимит запросов SoundCloud достигнут. Повторите позже.";
  }
  if (lower.includes("access denied") || lower.includes("forbidden")) {
    return "SoundCloud запретил это действие.";
  }
  if (lower.includes("not found")) return "Объект SoundCloud не найден.";
  return "Ошибка SoundCloud. Попробуйте ещё раз.";
}
