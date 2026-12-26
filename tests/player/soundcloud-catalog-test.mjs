// SC-03: SoundCloud catalog frontend helpers and contract checks.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import {
  mergeSoundCloudPage,
  soundcloudBlockingNotice,
  soundcloudCanSearch,
  soundcloudErrorText,
  soundcloudItemArtworkUrl,
  soundcloudItemDurationMs,
  soundcloudItemKey,
  soundcloudItemMetaParts,
  soundcloudItemSubtitle,
  soundcloudItemTitle,
  soundcloudKindCapability,
  soundcloudModeLabel,
  soundcloudSearchKindLabel,
} from "../../src/player/soundcloud-catalog.ts";

const track = {
  id: "2444399448",
  urn: "soundcloud:tracks:2444399448",
  title: "Test Track",
  artist: "Duy Manh",
  uploader_name: "uploader_one",
  uploader_id: "1",
  album: "Test Album",
  duration_ms: 268817,
  playable_duration_ms: 268863,
  is_preview: false,
  streamable: true,
  policy: "MONETIZE",
  monetization_model: "BLACKBOX",
  access: null,
  genre: "Lofi",
  description: "desc",
  tags: ["lofi"],
  release_date: "2024-05-01T00:00:00Z",
  release_year: 2024,
  created_at: "2026-11-25T07:52:29Z",
  artwork_url: "https://i1.sndcdn.com/artworks-test-large.jpg",
  permalink_url: "https://soundcloud.com/uploader_one/test-track",
  isrc: null,
  explicit: false,
  stats: null,
  can_resolve_stream: true,
  unavailable_reason: null,
};

const user = {
  id: "1",
  urn: "soundcloud:users:1",
  username: "artist_one",
  full_name: "Artist One",
  permalink_url: "https://soundcloud.com/artist_one",
  avatar_url: "https://i1.sndcdn.com/avatars-test-large.jpg",
  description: null,
  followers_count: 10,
  track_count: 3,
  playlist_count: 1,
  city: null,
  country_code: null,
  verified: true,
};

const playlist = {
  id: "77",
  urn: "soundcloud:playlists:77",
  title: "Album One",
  description: null,
  owner_name: "curator",
  owner_id: "1",
  is_album: true,
  track_count: 2,
  duration_ms: 300000,
  genre: null,
  release_date: "2023-01-01T00:00:00Z",
  artwork_url: "https://i1.sndcdn.com/artworks-list-large.jpg",
  permalink_url: "https://soundcloud.com/curator/sets/album-one",
  tracks: [],
};

const official = {
  backend: "official",
  official_configured: true,
  connected: true,
  unofficial_enabled: false,
  capabilities: {
    search_tracks: true,
    search_users: true,
    search_playlists: true,
    search_albums: false,
  },
  blocking_reason: null,
};

const officialBlocked = {
  ...official,
  official_configured: false,
  connected: false,
  blocking_reason: "official_oauth_required",
};

test("maps SoundCloud items without inventing missing metadata", () => {
  const item = { result_type: "track", data: track };
  assert.equal(soundcloudItemKey(item), "sc:2444399448");
  assert.equal(soundcloudItemTitle(item), "Test Track");
  assert.equal(soundcloudItemSubtitle(item), "Duy Manh");
  assert.equal(
    soundcloudItemArtworkUrl(item),
    "https://i1.sndcdn.com/artworks-test-large.jpg",
  );
  assert.equal(soundcloudItemDurationMs(item), 268817);
  assert.deepEqual(soundcloudItemMetaParts(item), [
    "Test Album",
    "Lofi",
    "2024",
  ]);

  const minimal = {
    result_type: "track",
    data: {
      ...track,
      title: "Minimal",
      artist: null,
      uploader_name: null,
      album: null,
      genre: null,
      release_year: null,
      release_date: null,
      explicit: null,
      is_preview: false,
      can_resolve_stream: true,
      unavailable_reason: null,
    },
  };
  assert.equal(soundcloudItemSubtitle(minimal), null);
  assert.deepEqual(soundcloudItemMetaParts(minimal), []);
  assert.equal(soundcloudItemDurationMs(minimal), 268817);
});

test("marks preview and unavailable tracks explicitly", () => {
  const preview = {
    result_type: "track",
    data: {
      ...track,
      id: "1590150383",
      duration_ms: 143618,
      playable_duration_ms: 30000,
      is_preview: true,
      policy: "SNIP",
      unavailable_reason: "preview_only",
      can_resolve_stream: true,
    },
  };
  assert.deepEqual(soundcloudItemMetaParts(preview), [
    "Test Album",
    "Lofi",
    "2024",
    "PREVIEW 30 СЕК",
  ]);

  const drm = {
    result_type: "track",
    data: {
      ...track,
      id: "7",
      unavailable_reason: "drm_protected",
      can_resolve_stream: false,
    },
  };
  assert.ok(soundcloudItemMetaParts(drm).includes("DRM · НЕДОСТУПЕН"));
});

test("maps users and playlists metadata", () => {
  const userItem = { result_type: "user", data: user };
  assert.equal(soundcloudItemKey(userItem), "soundcloud:user:1");
  assert.equal(soundcloudItemTitle(userItem), "artist_one");
  assert.equal(soundcloudItemSubtitle(userItem), "Artist One");
  assert.equal(soundcloudItemDurationMs(userItem), null);
  assert.deepEqual(soundcloudItemMetaParts(userItem), [
    "10 подписчиков",
    "3 треков",
    "ПОДТВЕРЖДЁН",
  ]);

  const playlistItem = { result_type: "playlist", data: playlist };
  assert.equal(soundcloudItemKey(playlistItem), "soundcloud:playlist:77");
  assert.equal(soundcloudItemSubtitle(playlistItem), "by curator");
  assert.deepEqual(soundcloudItemMetaParts(playlistItem), [
    "АЛЬБОМ",
    "2 треков",
    "2023",
  ]);
});

test("pagination merges pages, dedupes by stable key and keeps skipped count", () => {
  const first = {
    kind: "tracks",
    query: "lofi",
    offset: 0,
    limit: 2,
    total: 5,
    next_offset: 2,
    has_more: true,
    source: "official",
    skipped: 1,
    items: [{ result_type: "track", data: track }],
  };
  const second = {
    ...first,
    offset: 2,
    total: 5,
    next_offset: 3,
    has_more: true,
    skipped: 2,
    items: [
      { result_type: "track", data: track },
      {
        result_type: "track",
        data: { ...track, id: "2", title: "Second" },
      },
    ],
  };
  const merged = mergeSoundCloudPage(first, second);
  assert.equal(merged.items.length, 2);
  assert.equal(merged.items[1].data.title, "Second");
  assert.equal(merged.skipped, 3);
  assert.equal(merged.next_offset, 3);
});

test("backend status gates search and explains blocking honestly", () => {
  assert.equal(soundcloudCanSearch(official, "tracks"), true);
  assert.equal(soundcloudCanSearch(official, "albums"), false);
  assert.equal(soundcloudKindCapability(official, "albums"), false);
  assert.equal(soundcloudCanSearch(officialBlocked, "tracks"), false);
  assert.match(
    soundcloudBlockingNotice(officialBlocked) ?? "",
    /SC-02|Неофициальный web API не включён/,
  );
  assert.equal(soundcloudModeLabel(official), "ОФИЦИАЛЬНЫЙ");
  assert.match(soundcloudModeLabel(officialBlocked), /ТРЕБУЕТ ПОДКЛЮЧЕНИЯ/);
  const reauthRequired = {
    ...official,
    connected: false,
    blocking_reason: "oauth_reauth_required",
    reauth_required: true,
  };
  assert.match(soundcloudModeLabel(reauthRequired), /ПОВТОРНОГО ВХОДА/);
  assert.match(
    soundcloudBlockingNotice(reauthRequired) ?? "",
    /повторная авторизация/i,
  );
  assert.equal(soundcloudCanSearch(reauthRequired, "tracks"), false);
  assert.equal(soundcloudSearchKindLabel("tracks"), "ТРЕКИ");

  const unofficial = {
    backend: "unofficial",
    official_configured: false,
    connected: false,
    unofficial_enabled: true,
    capabilities: {
      search_tracks: true,
      search_users: true,
      search_playlists: true,
      search_albums: true,
    },
    blocking_reason: "admissibility_unconfirmed",
  };
  assert.equal(soundcloudCanSearch(unofficial, "albums"), true);
  assert.match(soundcloudBlockingNotice(unofficial) ?? "", /не подтверждена/);
});

test("maps safe backend errors to Russian user text", () => {
  assert.match(soundcloudErrorText("SoundCloud is not configured"), /не подключён/i);
  assert.match(soundcloudErrorText("SoundCloud API rate limit reached"), /Лимит/);
  assert.match(soundcloudErrorText("SoundCloud search query is empty"), /запрос/);
  assert.match(soundcloudErrorText("SoundCloud operation is not supported"), /недоступен/);
  assert.doesNotMatch(soundcloudErrorText("https://evil.example?token=secret"), /evil/);
});

test("SC-03 UI and backend contract: read-only catalog, no playback/queue/OAuth/likes", () => {
  const panel = readFileSync("src/ui/SoundcloudSearchPanel.tsx", "utf8");
  const catalog = readFileSync("src/player/soundcloud-catalog.ts", "utf8");
  const lib = readFileSync("src-tauri/src/lib.rs", "utf8");
  const commands = readFileSync("src-tauri/src/soundcloud/commands.rs", "utf8");
  const provider = readFileSync("src-tauri/src/soundcloud/provider.rs", "utf8");
  const clientId = readFileSync("src-tauri/src/soundcloud/client_id.rs", "utf8");
  const apiV2 = readFileSync("src-tauri/src/soundcloud/api_v2.rs", "utf8");
  const tauriConf = readFileSync("src-tauri/tauri.conf.json", "utf8");

  assert.match(panel, /soundcloud_provider_status/);
  assert.match(panel, /soundcloud_provider_search/);
  assert.match(panel, /aria-label="Поиск SoundCloud"/);
  assert.match(panel, /Отдельный источник/);
  assert.match(panel, /Не смешиваются|не смешиваются/);
  assert.match(panel, /soundcloud_auth_status/);
  assert.match(panel, /soundcloud_web_connect/);
  assert.match(panel, /soundcloud_disconnect/);
  assert.match(panel, /soundcloud-auth-changed/);
  assert.doesNotMatch(panel, /client_secret|access_token|refresh_token/);

  assert.doesNotMatch(catalog, /vkuseraudio|client_id\s*:\s*["'][A-Za-z0-9]{32}/);
  assert.match(commands, /soundcloud_library_page|soundcloud_playlist_get|soundcloud_track_like/);
  assert.match(commands, /soundcloud_provider_status/);
  assert.match(commands, /soundcloud_provider_search/);
  assert.match(commands, /soundcloud_auth_status/);
  assert.match(commands, /soundcloud_web_connect/);
  assert.match(commands, /soundcloud_disconnect/);

  assert.match(lib, /soundcloud::commands::soundcloud_provider_status/);
  assert.match(lib, /soundcloud::commands::soundcloud_provider_search/);
  assert.match(lib, /soundcloud::commands::soundcloud_auth_status/);
  assert.match(lib, /soundcloud::commands::soundcloud_web_connect/);
  assert.match(lib, /soundcloud::commands::soundcloud_disconnect/);
  assert.match(lib, /soundcloud_artwork::soundcloud_artwork_ensure/);
  assert.match(lib, /mod soundcloud_artwork/);

  // No automatic scraping/use of a foreign web client id.
  assert.doesNotMatch(clientId, /a-v2\.sndcdn\.com|reqwest|soundcloud\.com\/assets/);
  assert.doesNotMatch(clientId, /client_id\s*:\s*["'][A-Za-z0-9]{32}/);
  assert.doesNotMatch(apiV2, /a-v2\.sndcdn\.com|soundcloud\.com\/assets/);
  const fromRuntime = provider.slice(
    provider.indexOf("pub fn from_runtime"),
    provider.indexOf("pub fn web_v2"),
  );
  assert.match(fromRuntime, /SoundCloudSessionManager::from_secret_service/);
  assert.doesNotMatch(fromRuntime, /WebApiV2/);

  // Cover URLs are resolved only through the Rust cache; CSP is unchanged.
  assert.doesNotMatch(tauriConf, /sndcdn\.com/);
});

test("SoundCloud artwork URL detection is host-restricted", async () => {
  const { isSoundcloudArtworkUrl } = await import(
    "../../src/player/soundcloud-artwork.ts"
  );
  assert.equal(isSoundcloudArtworkUrl("https://i1.sndcdn.com/artworks-x.jpg"), true);
  assert.equal(isSoundcloudArtworkUrl("https://a1.sndcdn.com/avatars-x.jpg"), true);
  assert.equal(isSoundcloudArtworkUrl("https://evil.example/a.jpg"), false);
  assert.equal(isSoundcloudArtworkUrl("http://i1.sndcdn.com/a.jpg"), false);
  assert.equal(isSoundcloudArtworkUrl(null), false);
});
