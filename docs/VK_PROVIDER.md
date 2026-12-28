# VK Provider (read-only) — VK-WEB-03.1

Статус: **read-only Rust-провайдер**, подключённый к существующему Player Core через
`RemoteUri` (VK-WEB-03.1 + VK-WEB-04). Минимальный поиск и воспроизведение доступны в
Library → VK Музыка; полноценный Provider Layer/Unified Model остаётся задачей следующих этапов.
Архитектура воспроизведения: [`docs/REMOTE_PLAYBACK.md`](REMOTE_PLAYBACK.md).

Расположение: `src-tauri/src/vk/` (`mod.rs`, `session.rs`, `api.rs`, `models.rs`, `provider.rs`, `error.rs`).

---

## 1. Сессия и секреты

- Источник сессии — **существующие записи VK-WEB-02 Connect Flow в общем OS credential store**:
  namespace `service=kay-music provider=vk item=p|remixsid`. На Linux это Secret Service
  (`secret-tool`), на Windows — Windows Credential Manager (Current User).
  Второй процесс логина и второй набор ключей не создаётся.
- `session` читает cookies через общий credential store (`credential_store.rs`).
  **Plaintext-fallback отсутствует**, значения cookies нигде не логируются;
  `Debug` для `SessionCookies`/`WebToken` печатает `[redacted]`.
- `web_token` запрашивается `POST https://login.vk.ru/?act=web_token` (`version=1`
  `app_id=6287487`) из Rust; токен живёт ~900 секунд, кэшируется в памяти и обновляется заранее
  (порог 60 секунд до `expires`).
- При ошибке авторизации VK API (код 5 / `SessionExpired`) провайдер один раз запрашивает
  принудительное обновление `web_token` и повторяет запрос; бесконечных повторов нет.
- Хранение вынесено в общий `CredentialStore`: Windows использует `keyring` crate с
  нативным Windows-бэкендом, Linux сохраняет существующий Secret Service через
  `secret-tool`. Автоматической миграции записей между платформами нет: Windows
  начинает с пустого хранилища, а Linux-записи не изменяются.

---

## 2. HTTP-клиент

- Добавлена зависимость `reqwest = { version = "0.13.5", default-features = false, features =
  ["blocking", "form", "rustls", "http2"] }` (`rustls`-TLS, без OpenSSL; сборка проверена).
- Клиент: HTTPS-only, редиректы отключены (токен в query не может утечь на другой хост), без
  cookie-jar: cookies VK никогда не отправляются на CDN `vkuseraudio.ru`.
- Ошибки транспорта/HTTP маппятся в `VkError` без URL, тела ответа, `error_msg` или токена.
  `VkError::from_vk_api_code` различает authorization (5), rate limit (6/9), captcha (14),
  остальные — `Api { code }`.

---

## 3. API-операции (только read-only)

Реализованы только:
- `audio.search` — поиск (`VkProvider::search(query, offset)`);
- `audio.getById` — получение свежих данных/ссылки по `ownerId_audioId`
  (`VkProvider::resolve_stream` / `resolve_stream_by_id`);
- `probe_stream` — `GET Range: bytes=0-255` по CDN-ссылке для проверки HTTP-статуса,
  `Content-Type` и первых байтов.

**Изменяющие методы VK отсутствуют в коде:** `audio.add`, `audio.delete`, плейлисты, лайки и
любые другие мутации не реализованы и не вызываются.

---

## 4. Нормализованные модели

`models.rs` преобразует сырой JSON VK в:
- `VkTrack`: `provider_id="vk"`, `id="owner_id:audio_id"`, `track_ref`, `title`,
  `artist: Option`, `artists: Vec<VkArtist>`, `album: Option<VkAlbum>`, `duration_sec: Option`,
  `artwork_url: Option`, `has_lyrics: Option<bool>`, `explicit: Option<bool>`,
  `can_resolve_stream`;
- `VkSearchPage { total: Option<u64>, offset, tracks }`;
- `ResolvedStream { provider_id, track_id, uri, format, content_type, track }` — `Debug`
  редактирует `uri` как `[redacted]`.

Необязательные поля остаются `None`, отсутствующие метаданные не выдумываются. Невалидные
элементы поиска пропускаются; пустой результат (`count: 0`) — корректный ответ.
`VkTrackRef::parse("owner:audio")` — единственный формат идентификатора трека; URL не является
идентификатором и не кэшируется.

---

## 5. `resolve_stream` и устаревшие ссылки

1. Разобрать `VkTrackRef` (`owner_id:audio_id`).
2. Вызвать read-only `audio.getById` (через `web_token`; при ошибке авторизации — одно
   обновление токена).
3. Проверить полученный URL: только `https`, порт 443, без credentials, хост `vkuseraudio.ru`
   или `*.vkuseraudio.ru`.
4. Выполнить probe (`Range: bytes=0-255`) без cookies/спец-заголовков.
5. Классифицировать поток: поддержан прямой **MP3** (`Content-Type: audio/mpeg`/`audio/mp3`,
   `ID3`/MPEG sync или `.mp3` при generic Content-Type). HLS (`.m3u8`/`mpegurl`), AAC/MP4 и
   неизвестные типы возвращают безопасную ошибку `UnsupportedStreamFormat` без падения.
6. Вернуть `ResolvedStream` с URI и метаданными.

**Устаревшая ссылка:** если probe отвечает HTTP **403/404/410** (`VkError::StreamExpired`),
провайдер один раз повторно вызывает `audio.getById` и probe. Всего не более **2 попыток**;
повторные ошибки возвращаются как `StreamExpired { status }`. Другие ошибки (5xx, неверный
формат, неверный домен) не повторяются. К Player Core это пока не подключено.

---

## 6. Ограничения

- В UI добавлена только минимальная панель поиска и запуск трека через существующую очередь;
  плейлисты/лайки/синхронизация/рекомендации и полноценный Unified Provider Layer отсутствуют.
- Поддержан только прямой MP3 (подтверждено VK-WEB-03); HLS/AAC намеренно отклоняются до
  отдельной проверки.
- Обложки VK сохраняются в метаданных, но не загружаются в UI из-за CSP; безопасный путь —
  скачивание в Rust в artwork-кэш (отдельный будущий шаг).
- Подтверждённые VK-методы неофициальные (`source: unofficial`, `stability: fragile`,
  `admissibility: tos-risk`); возможны изменения API и срока жизни ссылок.
- Тексты песен, плейлисты, избранное, синхронизация библиотеки и кэширование пока не входят в
  провайдер.
- Кэш токена — в памяти процесса; при перезапуске токен перевыпускается из сохранённых cookies.

---

## 7. Тесты

- Unit-тесты в `src-tauri/src/vk/` (парсинг `web_token`, ошибок API, моделей, URL, классификации
  потоков, редакция секретов в `Debug`).
- Интеграционные mocked-тесты `src-tauri/tests/vk_provider.rs` (маппинг, пустой поиск,
  отсутствующие поля, 403/404/410 + повторный resolve, ошибки авторизации, безопасные ошибки).
- Live read-only тест (по умолчанию `#[ignore]`):
  `cargo test --test vk_provider_live -- --ignored --nocapture` — реальный `audio.search` и
  `resolve_stream` через сохранённую сессию; URL не печатается.

---

## 8. Интеграция с Player Core (VK-WEB-04)

- `vk_provider_search` — Tauri-команда (threadpool), возвращает только нормализованные
  `VkSearchPage` без URL/секретов.
- `load_vk_track(track_ref)` — резервирует `load_id` синхронно, затем в blocking-задаче
  разбирает `vk:owner_id:audio_id`, вызывает `VkProvider::resolve_stream`, преобразует результат
  в `RemoteUriSource` (`remote_uri_source_from_resolved`) и передаёт в
  `PlaybackService::load_remote_with_id`. Ссылка на CDN в frontend не возвращается.
- `PlaybackSource` (`playback_source.rs`) расширен вариантом `RemoteUri`; `GstPipeline` использует
  тот же `uridecodebin`, аудиоветку и appsink PCM-ветку. `display_path` (`vk:owner:audio`) —
  стабильный `trackPath` для `PlaybackStatus`/`AudioFrame` и stale-guard; ephemeral URL
  редактируется в `Debug` и вырезается из ошибок (`redact_urls`).
- Устаревшие ссылки: `VkProvider::resolve_stream` уже проверяет CDN probe и повторяет resolve
  один раз при 403/404/410; при ошибке загрузки GStreamer с HTTP 403/404/410 PlaybackService
  делает один фоновый повторный resolve (max 1 retry) с тем же `load_id`, не блокируя команды.
  Остальные ошибки не повторяются. Подробнее — `docs/REMOTE_PLAYBACK.md`.
