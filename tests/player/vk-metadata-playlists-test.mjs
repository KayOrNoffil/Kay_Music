// VK Metadata & Playlists (Phase 2/3) frontend tests.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { vkTrackToSnapshot } from "../../src/player/remote-tracks.ts";
import { vkLibraryNeedsEnrichment } from "../../src/player/vk-library.ts";
import {
  vkLibraryTrackAddRef,
  vkPlaylistOriginLabel,
  vkPlaylistToSnapshots,
  vkPlaylistTrackToSnapshot,
  findVkPlaylist,
  sortVkPlaylists,
} from "../../src/player/vk-playlists.ts";
import { resolveVkArtworkKey } from "../../src/player/vk-artwork.ts";

const libTrack = {
  id: "vk:42:7",
  provider_id: "vk",
  track_ref: { owner_id: 42, audio_id: 7 },
  title: "Song",
  artist: "Artist",
  artists: [{ id: "1", name: "Artist", domain: "artist" }],
  album: { id: 10, owner_id: -5, title: "Album", artwork_url: null },
  duration_sec: 120,
  artwork_url: "https://sun9.vkuserphoto.ru/hi.jpg?sign=1",
  has_lyrics: true,
  explicit: false,
  file_id: "file-7",
  genre_id: 1001,
  genre: "Jazz & Blues",
  release_audio_id: "release-1",
  metadata_version: 2,
  can_resolve_stream: true,
  available: true,
  in_my_music: true,
  source_refs: [{ owner_id: 100, audio_id: 200 }],
  position: 0,
  added_at_ms: 1000,
  updated_at_ms: 1000,
  last_seen_at_ms: 1000,
  missing_since_ms: null,
};

const playlist = {
  id: "vk:42:5",
  provider_id: "vk",
  owner_id: 42,
  playlist_id: 5,
  title: "List",
  description: "Desc",
  kind: "ugc",
  cover_url: "https://sun9.vkuserphoto.ru/pl.jpg?sign=1",
  year: 2024,
  genres: ["Rock"],
  track_count: 2,
  followers: 1,
  plays: 2,
  created_at_sec: 100,
  updated_at_sec: 200,
  is_following: false,
  is_owned: true,
  original_owner_id: null,
  original_playlist_id: null,
  can_edit: true,
  can_delete: true,
  available: true,
  added_at_ms: 1000,
  synced_at_ms: 1000,
  tracks_synced_at_ms: 2000,
  tracks_complete: true,
  tracks: [
    {
      entry_id: "vk:42:5:0:100:1",
      track_ref: { owner_id: 100, audio_id: 1 },
      position: 0,
      title: "A",
      artist: "Artist A",
      artists: [],
      album: null,
      duration_sec: 60,
      artwork_url: "https://sun9.vkuserphoto.ru/a.jpg?sign=1",
      has_lyrics: null,
      explicit: false,
      file_id: "f1",
      genre_id: 2,
      genre: "Pop",
      release_audio_id: null,
      available: true,
    },
    {
      entry_id: "vk:42:5:1:100:2",
      track_ref: { owner_id: 100, audio_id: 2 },
      position: 1,
      title: "B",
      artist: null,
      artists: [{ id: null, name: "Artist B" }],
      album: { id: 1, owner_id: 2, title: "Album B", artwork_url: null },
      duration_sec: 120,
      artwork_url: null,
      has_lyrics: null,
      explicit: null,
      file_id: null,
      genre_id: null,
      genre: null,
      release_audio_id: null,
      available: false,
    },
  ],
};

test("metadata fields reach snapshots and artwork bridge", () => {
  const snapshot = vkTrackToSnapshot(libTrack);
  assert.equal(snapshot.genre, "Jazz & Blues");
  assert.equal(snapshot.artworkUrl, "https://sun9.vkuserphoto.ru/hi.jpg?sign=1");
  assert.equal(vkLibraryNeedsEnrichment({ tracks: [libTrack] }), false);
  assert.equal(
    vkLibraryNeedsEnrichment({ tracks: [{ ...libTrack, metadata_version: 0 }] }),
    true,
  );
  assert.equal(
    vkLibraryNeedsEnrichment({ tracks: [{ ...libTrack, in_my_music: false }] }),
    false,
  );
  assert.equal(vkLibraryTrackAddRef(libTrack), "100:200");
  assert.equal(
    vkLibraryTrackAddRef({ ...libTrack, source_refs: [] }),
    "42:7",
  );
});

test("VK playlist tracks map to existing snapshots preserving order", () => {
  const snapshots = vkPlaylistToSnapshots(playlist);
  assert.equal(snapshots.length, 2);
  assert.equal(snapshots[0].id, "vk:42:5:0:100:1");
  assert.equal(snapshots[0].path, "vk:100:1");
  assert.equal(snapshots[0].title, "A");
  assert.equal(snapshots[0].artist, "Artist A");
  assert.equal(snapshots[0].durationMs, 60000);
  assert.equal(snapshots[0].providerId, "vk");
  assert.equal(snapshots[0].genre, "Pop");
  assert.equal(snapshots[0].artworkUrl, "https://sun9.vkuserphoto.ru/a.jpg?sign=1");
  assert.equal(snapshots[1].path, "vk:100:2");
  assert.equal(snapshots[1].artist, "Artist B");
  assert.equal(snapshots[1].album, "Album B");
  assert.equal(snapshots[1].durationMs, 120000);
  const single = vkPlaylistTrackToSnapshot(playlist.tracks[0]);
  assert.equal(single.path, "vk:100:1");
});

test("playlist origin labels, lookup, sorting and empty artwork", async () => {
  assert.equal(vkPlaylistOriginLabel(playlist), "МОЙ ПЛЕЙЛИСТ");
  assert.equal(
    vkPlaylistOriginLabel({ ...playlist, is_owned: false, can_edit: false, can_delete: false }),
    "VK ПЛЕЙЛИСТ",
  );
  assert.equal(
    vkPlaylistOriginLabel({ ...playlist, is_owned: false, can_edit: false, kind: "album" }),
    "АЛЬБОМ VK",
  );
  const doc = { playlists: [playlist] };
  assert.equal(findVkPlaylist(doc, playlist.id)?.title, "List");
  assert.equal(findVkPlaylist(doc, "missing"), null);
  const sorted = sortVkPlaylists([
    { ...playlist, id: "b", title: "B", updated_at_sec: 1 },
    { ...playlist, id: "a", title: "A", updated_at_sec: 2 },
  ]);
  assert.equal(sorted[0].id, "a");
  assert.equal(await resolveVkArtworkKey(null), null);
  assert.equal(await resolveVkArtworkKey("  "), null);
});

test("UI/backend contracts cover metadata, artwork, playlists and confirmations", () => {
  const app = readFileSync(new URL("../../src/App.tsx", import.meta.url), "utf8");
  const thumb = readFileSync(
    new URL("../../src/ui/components/ArtworkThumb.tsx", import.meta.url),
    "utf8",
  );
  const detail = readFileSync(
    new URL("../../src/ui/VkPlaylistDetail.tsx", import.meta.url),
    "utf8",
  );
  const section = readFileSync(
    new URL("../../src/ui/VkPlaylistsSection.tsx", import.meta.url),
    "utf8",
  );
  const dialog = readFileSync(
    new URL("../../src/ui/VkPlaylistAddTracksDialog.tsx", import.meta.url),
    "utf8",
  );
  const libRs = readFileSync(
    new URL("../../src-tauri/src/lib.rs", import.meta.url),
    "utf8",
  );
  assert.match(thumb, /remoteArtworkUrl/);
  assert.match(thumb, /resolveRemoteArtworkKey/);
  assert.match(
    thumb,
    /remoteResolution\.url === remoteUrl/,
    "the previous remote artwork key must be rejected after a URL change",
  );
  assert.match(section, /VK ПЛЕЙЛИСТЫ/);
  assert.match(section, /СОЗДАТЬ ПЛЕЙЛИСТ VK/);
  assert.match(section, /ОБНОВИТЬ VK/);
  assert.match(detail, /УБРАТЬ ИЗ ПЛЕЙЛИСТА/);
  assert.match(detail, /ДОБАВИТЬ ТРЕКИ/);
  assert.match(detail, /ИЗМЕНИТЬ/);
  assert.match(detail, /УДАЛИТЬ/);
  assert.match(dialog, /В VK/);
  assert.match(app, /vk_library_enrich/);
  assert.match(app, /vk_playlists_sync/);
  assert.match(app, /vk_playlist_tracks_sync/);
  assert.match(app, /vk_playlist_create/);
  assert.match(app, /vk_playlist_update/);
  assert.match(app, /vk_playlist_delete/);
  assert.match(app, /vk_playlist_add_track/);
  assert.match(app, /vk_playlist_remove_track/);
  assert.match(app, /vk_playlist_reorder_track/);
  assert.match(app, /Трек останется в «Моей музыке» и в KAY/);
  assert.match(app, /Локальные плейлисты KAY, файлы и библиотека не изменятся/);
  assert.match(libRs, /vk_library_enrich/);
  assert.match(libRs, /vk_artwork_ensure/);
  assert.match(libRs, /vk_playlist_remove_track/);
});
