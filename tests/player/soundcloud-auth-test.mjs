// SC-02B: SoundCloud OAuth frontend helpers and contract checks.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import {
  soundcloudAuthAccountName,
  soundcloudAuthErrorText,
  soundcloudAuthStateLabel,
} from "../../src/player/soundcloud-auth.ts";

const baseStatus = {
  app_configured: true,
  connected: false,
  account_id: null,
  account_name: null,
  expires_at: null,
  expires_in_sec: null,
  session_expired: false,
  pending: false,
  blocking_reason: "official_oauth_required",
  last_error: null,
};

test("auth state labels cover disconnected, pending, connected and expired", () => {
  assert.equal(soundcloudAuthStateLabel(null), "СОСТОЯНИЕ НЕИЗВЕСТНО");
  assert.equal(soundcloudAuthStateLabel(baseStatus), "НЕ ПОДКЛЮЧЕНО");
  assert.equal(
    soundcloudAuthStateLabel({ ...baseStatus, pending: true }),
    "ПОДКЛЮЧЕНИЕ…",
  );
  assert.equal(
    soundcloudAuthStateLabel({
      ...baseStatus,
      connected: true,
      account_name: "tester",
    }),
    "ПОДКЛЮЧЕНО: tester",
  );
  assert.equal(
    soundcloudAuthStateLabel({
      ...baseStatus,
      connected: true,
      account_id: "user-42",
    }),
    "ПОДКЛЮЧЕНО: user-42",
  );
  assert.equal(
    soundcloudAuthStateLabel({ ...baseStatus, session_expired: true }),
    "СЕССИЯ ИСТЕКЛА",
  );
  assert.equal(
    soundcloudAuthStateLabel({ ...baseStatus, reauth_required: true }),
    "ТРЕБУЕТСЯ ПОВТОРНАЯ АВТОРИЗАЦИЯ",
  );
  assert.equal(
    soundcloudAuthAccountName({ ...baseStatus, account_name: " tester " }),
    "tester",
  );
  assert.equal(soundcloudAuthAccountName(baseStatus), null);
});

test("auth error messages are safe and do not echo sensitive input", () => {
  assert.match(
    soundcloudAuthErrorText("SoundCloud is not configured"),
    /Локальная настройка/,
  );
  assert.match(
    soundcloudAuthErrorText("SoundCloud authorization was cancelled"),
    /отменена/,
  );
  assert.match(
    soundcloudAuthErrorText("SoundCloud authorization timed out"),
    /истекло/,
  );
  assert.match(soundcloudAuthErrorText("already in progress"), /уже выполняется/);
  assert.match(
    soundcloudAuthErrorText("invalid_grant from token endpoint"),
    /Сессия SoundCloud больше недействительна/,
  );
  assert.match(
    soundcloudAuthErrorText("SoundCloud session expired"),
    /Сессия SoundCloud больше недействительна/,
  );
  assert.doesNotMatch(
    soundcloudAuthErrorText("token=SECRET-VALUE https://evil.example"),
    /SECRET-VALUE|evil/,
  );
});

test("SC-02B UI/backend contract: connect/status/disconnect without secret exposure", () => {
  const panel = readFileSync("src/ui/SoundcloudSearchPanel.tsx", "utf8");
  const auth = readFileSync("src/player/soundcloud-auth.ts", "utf8");
  const commands = readFileSync("src-tauri/src/soundcloud/commands.rs", "utf8");
  const lib = readFileSync("src-tauri/src/lib.rs", "utf8");
  const oauth = readFileSync("src-tauri/src/soundcloud/oauth.rs", "utf8");
  const provider = readFileSync("src-tauri/src/soundcloud/provider.rs", "utf8");

  assert.match(panel, /ПОДКЛЮЧИТЬ SOUNDCLOUD/);
  assert.match(panel, /ОТКЛЮЧИТЬ SOUNDCLOUD/);
  assert.match(panel, /soundcloud_auth_status/);
  assert.match(panel, /soundcloud_web_connect/);
  assert.match(panel, /soundcloud_web_cancel/);
  assert.match(panel, /soundcloud_disconnect/);
  assert.match(panel, /soundcloud-auth-changed/);
  assert.match(panel, /soundcloudAuthStateLabel/);
  assert.match(panel, /role="alert"/);
  assert.doesNotMatch(panel, /client_secret|access_token|refresh_token/);
  assert.doesNotMatch(auth, /client_secret|access_token|refresh_token/);

  assert.match(commands, /soundcloud_auth_status/);
  assert.match(commands, /soundcloud_web_connect/);
  assert.match(commands, /soundcloud_web_cancel/);
  assert.match(commands, /soundcloud_disconnect/);
  assert.match(commands, /SOUNDCLOUD_AUTH_EVENT/);
  assert.match(commands, /soundcloud_library_page|soundcloud_web_connect/);

  assert.match(lib, /soundcloud::commands::soundcloud_auth_status/);
  assert.match(lib, /soundcloud::commands::soundcloud_web_connect/);
  assert.match(lib, /soundcloud::commands::soundcloud_disconnect/);
  assert.match(lib, /SoundCloudOAuthState/);

  assert.match(oauth, /code_challenge_method\", \"S256\"/);
  assert.match(oauth, /SOUNDCLOUD_TOKEN_URL/);
  assert.match(oauth, /SOUNDCLOUD_DISCONNECT_URL/);
  assert.match(oauth, /127\.0\.0\.1/);
  assert.match(oauth, /OAuthCodeAlreadyUsed/);
  assert.match(provider, /SoundCloudSessionManager::from_secret_service/);
});
