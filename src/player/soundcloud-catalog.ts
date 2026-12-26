// SC-03: SoundCloud catalog DTOs and pure display/state helpers.
// No stream URLs, tokens or playback/queue actions live here; the SoundCloud
// source is kept separate from VK and local library lists.

export type SoundCloudSearchKind = "tracks" | "users" | "playlists" | "albums";
export type SoundCloudBackendKind = "official" | "unofficial";

export interface SoundCloudTrackStatsDto {
  playback_count: number | null;
  likes_count: number | null;
  reposts_count: number | null;
  comment_count: number | null;
}

export interface SoundCloudTrackDto {
  id: string;
  urn: string;
  title: string;
  artist: string | null;
  uploader_name: string | null;
  uploader_id: string | null;
  album: string | null;
  duration_ms: number | null;
  playable_duration_ms: number | null;
  is_preview: boolean;
  streamable: boolean;
  policy: string | null;
  monetization_model: string | null;
  access: string | null;
  genre: string | null;
  description: string | null;
  tags: string[];
  release_date: string | null;
  release_year: number | null;
  created_at: string | null;
  artwork_url: string | null;
  permalink_url: string | null;
  isrc: string | null;
  explicit: boolean | null;
  stats: SoundCloudTrackStatsDto | null;
  can_resolve_stream: boolean;
  unavailable_reason: string | null;
}

export interface SoundCloudUserDto {
  id: string;
  urn: string;
  username: string;
  full_name: string | null;
  permalink_url: string | null;
  avatar_url: string | null;
  description: string | null;
  followers_count: number | null;
  track_count: number | null;
  playlist_count: number | null;
  city: string | null;
  country_code: string | null;
  verified: boolean | null;
}

export interface SoundCloudPlaylistTrackDto {
  position: number;
  track: SoundCloudTrackDto;
}

export interface SoundCloudPlaylistDto {
  id: string;
  urn: string;
  title: string;
  description: string | null;
  owner_name: string | null;
  owner_id: string | null;
  is_album: boolean;
  track_count: number | null;
  duration_ms: number | null;
  genre: string | null;
  release_date: string | null;
  artwork_url: string | null;
  permalink_url: string | null;
  tracks: SoundCloudPlaylistTrackDto[];
}

export type SoundCloudSearchItemDto =
  | { result_type: "track"; data: SoundCloudTrackDto }
  | { result_type: "user"; data: SoundCloudUserDto }
  | { result_type: "playlist"; data: SoundCloudPlaylistDto };

export interface SoundCloudSearchPageDto {
  kind: SoundCloudSearchKind;
  query: string;
  offset: number;
  limit: number;
  total: number | null;
  next_offset: number | null;
  has_more: boolean;
  source: SoundCloudBackendKind;
  items: SoundCloudSearchItemDto[];
  skipped: number;
}

export interface SoundCloudCapabilitiesDto {
  search_tracks: boolean;
  search_users: boolean;
  search_playlists: boolean;
  search_albums: boolean;
}

export interface SoundCloudProviderStatusDto {
  backend: SoundCloudBackendKind | null;
  official_configured: boolean;
  connected: boolean;
  unofficial_enabled: boolean;
  capabilities: SoundCloudCapabilitiesDto;
  blocking_reason: string | null;
  /** Dynamic auth fields added in SC-02B (older payloads may omit them). */
  account_id?: string | null;
  account_name?: string | null;
  session_expired?: boolean;
  reauth_required?: boolean;
  token_expires_in_sec?: number | null;
}

export const SOUNDCLOUD_SEARCH_KINDS: readonly SoundCloudSearchKind[] = [
  "tracks",
  "users",
  "playlists",
  "albums",
];

export function soundcloudSearchKindLabel(kind: SoundCloudSearchKind): string {
  switch (kind) {
    case "tracks":
      return "ТРЕКИ";
    case "users":
      return "ИСПОЛНИТЕЛИ";
    case "playlists":
      return "ПЛЕЙЛИСТЫ";
    case "albums":
      return "АЛЬБОМЫ";
  }
}

export function soundcloudKindCapability(
  status: SoundCloudProviderStatusDto | null,
  kind: SoundCloudSearchKind,
): boolean {
  if (!status) {
    return false;
  }
  switch (kind) {
    case "tracks":
      return status.capabilities.search_tracks;
    case "users":
      return status.capabilities.search_users;
    case "playlists":
      return status.capabilities.search_playlists;
    case "albums":
      return status.capabilities.search_albums;
  }
}

export function soundcloudCanSearch(
  status: SoundCloudProviderStatusDto | null,
  kind: SoundCloudSearchKind,
): boolean {
  if (!status || !soundcloudKindCapability(status, kind)) {
    return false;
  }
  if (status.backend === "official") {
    return status.official_configured && status.connected;
  }
  if (status.backend === "unofficial") {
    return status.unofficial_enabled;
  }
  return false;
}

export function soundcloudModeLabel(
  status: SoundCloudProviderStatusDto | null,
): string {
  if (!status || !status.backend) {
    return "НЕ НАСТРОЕН";
  }
  if (status.backend === "official") {
    if (status.connected) {
      return "ОФИЦИАЛЬНЫЙ";
    }
    return status.reauth_required
      ? "ОФИЦИАЛЬНЫЙ · ТРЕБУЕТ ПОВТОРНОГО ВХОДА"
      : "ОФИЦИАЛЬНЫЙ · ТРЕБУЕТ ПОДКЛЮЧЕНИЯ";
  }
  return status.unofficial_enabled
    ? "SOUNDCLOUD WEB"
    : "SOUNDCLOUD · ОТКЛЮЧЁН";
}

export function soundcloudBlockingNotice(
  status: SoundCloudProviderStatusDto | null,
): string | null {
  if (!status) {
    return null;
  }
  if (status.blocking_reason === "admissibility_unconfirmed") {
    return "Поиск SoundCloud ограничен: допустимость выбранного способа доступа не подтверждена.";
  }
  if (status.backend === "unofficial" && status.unofficial_enabled) {
    return null;
  }
  if (status.backend === "official" && !soundcloudCanSearch(status, "tracks")) {
    if (status.reauth_required) {
      return "Требуется повторная авторизация SoundCloud. Подключите аккаунт SoundCloud заново.";
    }
    if (status.session_expired) {
      return "Сессия SoundCloud истекла. Подключите аккаунт SoundCloud заново.";
    }
    return "Поиск SoundCloud недоступен: подключите аккаунт SoundCloud (официальная авторизация). Неофициальный web API не включён: использование client_id веб-плеера не подтверждено условиями SoundCloud.";
  }
  if (status.backend === "unofficial" && !status.unofficial_enabled) {
    return "Неофициальный web API SoundCloud отключён: способ доступа не подтверждён.";
  }
  return null;
}

export function soundcloudItemKey(item: SoundCloudSearchItemDto): string {
  switch (item.result_type) {
    case "track":
      return `sc:${item.data.id}`;
    case "user":
      return `soundcloud:user:${item.data.id}`;
    case "playlist":
      return `soundcloud:playlist:${item.data.id}`;
  }
}

export function soundcloudItemTitle(item: SoundCloudSearchItemDto): string {
  switch (item.result_type) {
    case "track":
      return item.data.title.trim();
    case "user":
      return item.data.username.trim();
    case "playlist":
      return item.data.title.trim();
  }
}

export function soundcloudItemSubtitle(
  item: SoundCloudSearchItemDto,
): string | null {
  switch (item.result_type) {
    case "track": {
      const artist = item.data.artist?.trim();
      if (artist) {
        return artist;
      }
      const uploader = item.data.uploader_name?.trim();
      return uploader || null;
    }
    case "user": {
      const fullName = item.data.full_name?.trim();
      return fullName || null;
    }
    case "playlist": {
      const owner = item.data.owner_name?.trim();
      return owner ? `by ${owner}` : null;
    }
  }
}

export function soundcloudItemArtworkUrl(
  item: SoundCloudSearchItemDto,
): string | null {
  switch (item.result_type) {
    case "track":
      return item.data.artwork_url;
    case "user":
      return item.data.avatar_url;
    case "playlist":
      return item.data.artwork_url;
  }
}

export function soundcloudItemDurationMs(
  item: SoundCloudSearchItemDto,
): number | null {
  switch (item.result_type) {
    case "track":
      return item.data.duration_ms ?? item.data.playable_duration_ms;
    case "user":
      return null;
    case "playlist":
      return item.data.duration_ms;
  }
}

export function soundcloudItemMetaParts(
  item: SoundCloudSearchItemDto,
): string[] {
  const parts: string[] = [];
  switch (item.result_type) {
    case "track": {
      const track = item.data;
      if (track.album?.trim()) {
        parts.push(track.album.trim());
      }
      if (track.genre?.trim()) {
        parts.push(track.genre.trim());
      }
      if (typeof track.release_year === "number") {
        parts.push(String(track.release_year));
      }
      if (track.is_preview) {
        const seconds =
          typeof track.playable_duration_ms === "number" &&
          track.playable_duration_ms > 0
            ? Math.round(track.playable_duration_ms / 1000)
            : 30;
        parts.push(`PREVIEW ${seconds} СЕК`);
      }
      if (track.unavailable_reason === "drm_protected") {
        parts.push("DRM · НЕДОСТУПЕН");
      } else if (!track.can_resolve_stream) {
        parts.push("НЕДОСТУПЕН");
      }
      if (track.explicit === true) {
        parts.push("EXPLICIT");
      }
      break;
    }
    case "user": {
      const user = item.data;
      if (typeof user.followers_count === "number") {
        parts.push(`${user.followers_count} подписчиков`);
      }
      if (typeof user.track_count === "number") {
        parts.push(`${user.track_count} треков`);
      }
      if (user.verified === true) {
        parts.push("ПОДТВЕРЖДЁН");
      }
      break;
    }
    case "playlist": {
      const playlist = item.data;
      if (playlist.is_album) {
        parts.push("АЛЬБОМ");
      }
      if (typeof playlist.track_count === "number") {
        parts.push(`${playlist.track_count} треков`);
      }
      if (playlist.release_date) {
        const match = /^(\d{4})/.exec(playlist.release_date);
        if (match) {
          parts.push(match[1]);
        }
      }
      break;
    }
  }
  return parts;
}

export function mergeSoundCloudPage(
  current: SoundCloudSearchPageDto | null,
  next: SoundCloudSearchPageDto,
): SoundCloudSearchPageDto {
  if (!current || current.kind !== next.kind || current.query !== next.query) {
    return next;
  }
  const seen = new Set(current.items.map(soundcloudItemKey));
  const items = [...current.items];
  for (const item of next.items) {
    const key = soundcloudItemKey(item);
    if (!seen.has(key)) {
      seen.add(key);
      items.push(item);
    }
  }
  return {
    ...next,
    offset: next.offset,
    items,
    skipped: current.skipped + next.skipped,
  };
}

export function soundcloudErrorText(cause: unknown): string {
  const raw = cause instanceof Error ? cause.message : String(cause ?? "");
  const text = raw.trim();
  if (!text) {
    return "Не удалось выполнить запрос к SoundCloud.";
  }
  const lower = text.toLowerCase();
  if (lower.includes("empty query") || lower.includes("query is empty")) {
    return "Введите поисковый запрос.";
  }
  if (lower.includes("not configured") || lower.includes("not connected")) {
    return "SoundCloud не подключён. Подключите аккаунт SoundCloud.";
  }
  if (lower.includes("rate limit")) {
    return "Лимит запросов SoundCloud достигнут. Повторите попытку позже.";
  }
  if (lower.includes("not found")) {
    return "Объект не найден или удалён.";
  }
  if (lower.includes("unsupported") || lower.includes("not supported")) {
    return "Этот раздел недоступен в выбранном API SoundCloud.";
  }
  return "Ошибка SoundCloud. Попробуйте ещё раз.";
}
