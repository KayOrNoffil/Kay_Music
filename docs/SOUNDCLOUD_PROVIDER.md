# SoundCloud Provider — архитектура и контракты (SC-00)

Статус: **действующий документ этапов SC-00…SC-03** (2026-12-22).  
Область: изолированный SoundCloud-провайдер KAY Music. Реализация воспроизведения,
OAuth, лайков, библиотеки и плейлистов в SC-00…SC-03 не входит и описана только как
контракт/ограничения для следующих этапов.

Основание: `/home/kay/checks/kay-soundcloud-research-report.md`,
`/home/kay/checks/kay-soundcloud-integration-plan.md`, `docs/INTEGRATION_PHILOSOPHY.md`,
существующий VK-провайдер (`src-tauri/src/vk/`).

---

## 1. Архитектура SoundCloud Provider

### 1.1 Принципы

1. **Изолированный провайдер.** Код живёт в `src-tauri/src/soundcloud/` и не импортирует
   VK-модули, не трогает `library.json`/`playlists.json`, очередь, Player Core и MPRIS.
2. **Никаких обходов.** Не обходить DRM, платные ограничения, региональные ограничения
   и чужую авторизацию. Техническая доступность endpoint'а не означает допустимость его
   использования.
3. **Допустимость — отдельное условие.** Backend выбирается по политике допустимости.
   Если способ доступа не подтверждён (официальные Terms/API Terms или явное решение
   владельца), backend остаётся отключённым и не попадает в пользовательский сценарий.
4. **Наружу — только нормализованные модели.** Сырой JSON SoundCloud, URL API,
   `client_id`, токены и подписанные stream URL не возвращаются во frontend и не
   логируются.
5. **Секреты — только в Rust/Secret Service.** Никаких секретов в React, логах,
   ошибках, Git и обычных файлах. В SC-00…SC-03 OAuth-поток не реализуется.
6. **Player Core не переписывается.** Для будущего воспроизведения используется
   существующий `PlaybackSource::RemoteUri` и `PlaybackService` (SC-04+).

### 1.2 Компоненты

```
src-tauri/src/soundcloud/
  mod.rs          // константы, endpoints, сборка HTTP-клиента, экспорт
  error.rs        // SoundCloudError (безопасные Display/Debug)
  models.rs       // DTO/нормализованные модели и защитные парсеры
  http.rs         // async HTTP-транспорт, таймауты, rate limiter, Retry-After
  client_id.rs    // абстракция источника client_id (без автоматического scraping)
  session.rs      // абстракция сессии/Secret Service (OAuth будет в SC-02)
  api.rs          // trait SoundCloudApi (mockable) и общие типы страниц
  api_v2.rs       // неофициальный web-api backend (только за политикой допустимости)
  api_official.rs // официальный API backend (требует OAuth-токен; SC-02)
  provider.rs     // SoundCloudProvider: выбор backend'а, политика, поиск/каталог
```

В SC-03 добавляются:

```
src-tauri/src/soundcloud_artwork.rs   // безопасный кэш обложек (Rust, без CSP-исключений)
src-tauri/src/soundcloud/commands.rs  // Tauri-команды поиска/каталога/обложек
```

### 1.3 Границы ответственности

**SoundCloud-модуль отвечает за:**

- типизированные ошибки и безопасные диагностические сообщения;
- HTTP-запросы к разрешённому backend'у с таймаутами, rate limiting и backoff;
- парсинг и нормализацию ответов поиска/каталога;
- проверку URL (API base, `next_href`, CDN/обложки) по allowlist;
- абстракцию сессии и `client_id` без утечек секретов;
- кэш метаданных/обложек с ограничениями (без аудио).

**SoundCloud-модуль НЕ отвечает за:**

- воспроизведение и GStreamer (SC-04+ через существующий Player Core);
- очередь, `TrackSnapshot`-маршрутизацию, MPRIS, LRCLIB, KINETIC;
- локальную библиотеку и локальные плейлисты;
- VK-интеграцию;
- OAuth-поток, лайки, библиотеку, плейлисты (SC-02/SC-05/SC-06).

### 1.4 Контракт с остальными компонентами KAY

- **SC-01:** модуль только компилируется и тестируется; `lib.rs` получает
  `pub mod soundcloud;`, сетевых вызовов при старте нет, поведение KAY не меняется.
- **SC-03:** `lib.rs` управляет состоянием `SoundCloudProvider` и регистрирует
  команды `soundcloud_provider_search`, `soundcloud_provider_status`,
  `soundcloud_artwork_ensure`. React вызывает их через `invoke` и получает только
  безопасные DTO. Отдельная панель `SoundcloudSearchPanel` в Library — отдельный
  источник, не смешанный со списком VK.
- **SC-04+:** единственная точка воспроизведения — существующий
  `PlaybackSource::RemoteUri` (`display_path = "sc:<id>"`) и
  `PlaybackService::load_remote_with_id` с `RemoteRetryFn`; отдельный плеер не
  создаётся.
- **SC-05+:** личная библиотека и плейлисты получают собственные store-файлы
  (`sc_library.json`, `sc_playlists.json`); локальные `library.json`/`playlists.json`
  не изменяются.

---

## 2. Модели данных и ошибки (контракт)

### 2.1 Идентификаторы

- `provider_id = "soundcloud"`.
- Трек: числовой `id` строкой, `urn = "soundcloud:tracks:<id>"`.
- Будущий стабильный путь KAY: `sc:<id>` (в SC-03 не используется как путь очереди).
- Плейлист: `urn = "soundcloud:playlists:<id>"`; пользователь:
  `urn = "soundcloud:users:<id>"`.
- Никакой URL (тем более подписанный) не является идентификатором.

### 2.2 Нормализованные модели (SC-01/SC-03)

- `SoundCloudTrackRef { id }` с `parse`/`display` (принимает `sc:<id>`, `<id>`,
  `soundcloud:tracks:<id>`; отклоняет мусор/URL).
- `SoundCloudSearchKind`: `Tracks | Users | Playlists | Albums`.
- `SoundCloudTrack`: `id`, `urn`, `title`, `artist` (без выдумывания:
  `metadata_artist` → `publisher_metadata.artist` → `user.username`), `uploader_name`,
  `album` (только если реально присутствует/из контекста, иначе `None`),
  `duration_ms` (`full_duration`/`duration`), `playable_duration_ms`, `is_preview`,
  `streamable`, `policy`, `monetization_model`, `access`, `genre`, `description`,
  `tags`, `release_year`, `release_date`, `created_at`, `artwork_url`,
  `permalink_url`, `isrc`, `explicit`, `stats` (только если есть; учитывать
  `reveal_stats`), `can_resolve_stream`, `unavailable_reason`.
- `SoundCloudUser`: `id`, `urn`, `username`, `full_name`, `permalink_url`,
  `avatar_url`, `description`, `followers_count`, `track_count`, `playlist_count`,
  `city`, `country_code`, `verified`.
- `SoundCloudPlaylist`: `id`, `urn`, `title`, `description`, `owner_name`,
  `is_album`, `track_count`, `duration_ms`, `genre`, `release_date`, `artwork_url`,
  `permalink_url`, `tracks` (если есть; элементы — `SoundCloudPlaylistTrack`).
- `SoundCloudSearchPage`: `kind`, `query`, `offset`, `limit`, `total: Option<u64>`,
  `next_offset: Option<u32>`, `has_more`, `source` (`official|unofficial|none`),
  `items: Vec<SoundCloudSearchItem>`, `skipped: usize`.
- `SoundCloudSearchItem`: `Track(SoundCloudTrack) | User(SoundCloudUser) |
  Playlist(SoundCloudPlaylist)`.
- Отсутствующие поля остаются `None`/пустыми; невалидные элементы пропускаются со
  счётчиком `skipped`; пустой результат — корректный ответ.

### 2.3 Ошибки (`SoundCloudError`)

Варианты (без URL/секретов в `Display`/`Debug`):

- `NotConfigured` — backend/приложение/сессия не настроены;
- `NotConnected` / `SessionExpired` / `AuthorizationFailed` — нет/просрочена сессия;
- `ClientIdUnavailable` — не предоставлен допустимый `client_id` (автоматический
  scraping не используется);
- `AdmissibilityUnconfirmed` — backend отключён политикой допустимости;
- `RateLimited { retry_after_sec: Option<u64> }`;
- `HttpStatus { status: u16 }`, `Transport`, `UnexpectedResponse`, `InvalidResponse`;
- `EmptyQuery`, `InvalidTrackRef`, `InvalidUrl`, `Unsupported`;
- `NotFound`, `Unavailable { reason }`, `DrmProtected`, `PreviewOnly`;
- `KeyringUnavailable` (для будущего SC-02).

Маппинг: 401 → auth/refresh (в SC-02) или `NotConnected`; 403 → `AccessDenied`/безопасная
ошибка; 404 → `NotFound`; 429 → `RateLimited` с `Retry-After`, если передан; 5xx/сеть →
`HttpStatus`/`Transport`; 400/422 → `InvalidRequest`/`UnexpectedResponse`.

---

## 3. API-backend'ы и ограничения допустимости

### 3.1 Официальный API (`api.soundcloud.com`, OAuth 2.1)

- Требует зарегистрированное приложение (`client_id` + `client_secret`) и OAuth-токен
  (`Authorization: OAuth <token>`); по документации на 2026-12-22 регистрация
  приложения требует подписки **Artist Pro**; все клиенты считаются confidential.
- Даёт поиск (`/tracks?q=`, `/users?q=`, `/playlists?q=`), метаданные, resolve,
  related, system playlists, личную библиотеку, Likes, плейлисты, подписки, историю,
  `/streams`.
- **Ограничения:** Artist Pro не является автоматическим разрешением на любые сценарии.
  API Terms SoundCloud отдельно запрещают: агрегацию потоков SoundCloud с контентом
  других сервисов в одном playback-опыте, синхронизацию с визуальным контентом
  (KINETIC) без лицензий, постоянное кэширование/офлайн-хранение User Content
  (только session-based cache), scraping и использование чужого client ID.
- **В SC-00…SC-03:** OAuth-поток не реализуется, официальный backend существует как
  адаптер и возвращает `NotConfigured`/`NotConnected`, пока SC-02 не подключит сессию.
  Поиск альбомов официальным API отдельно не поддерживается (альбомы — подтип
  плейлиста).

### 3.2 Неофициальный web API v2 (`api-v2.soundcloud.com`)

- Технически даёт поиск треков/пользователей/плейлистов/альбомов, метаданные,
  resolve, related, чарты, двухшаговый resolve потоков.
- Требует `client_id` веб-плеера, который извлекается из JS-бандла и ротируется.
- **Допустимость не подтверждена:** API Terms прямо запрещают scraping и использование
  чужого client ID. Поэтому:
  - автоматическое извлечение/использование `client_id` **не реализуется и не
    включается**;
  - адаптер `api_v2.rs` существует только как изолированная реализация, требующая
    явно переданный `ClientIdProvider` (например, для будущего разрешённого источника
    или mock-тестов);
  - в SC-03 пользовательский UI **не вызывает** v2-backend и не делает сетевых
    запросов к `api-v2.soundcloud.com`.
- Публичные страницы/oEmbed дают только метаданные по URL, но не поиск; scraping
  страниц также не включается в пользовательский сценарий.

### 3.3 Итоговая матрица допустимости для SC-00…SC-03

| Возможность | Официальный API | v2 (web client_id) | Доступно в UI SC-03 |
|---|---|---|---|
| Поиск треков/пользователей/плейлистов | Да (нужен OAuth) | Технически да, допустимость не подтверждена | Нет (адаптер готов; UI показывает блокировку) |
| Поиск альбомов | Отдельного endpoint нет (подтип плейлиста) | `/search/albums` технически есть | Нет |
| Метаданные/каталог | Да (нужен OAuth) | Технически да | Нет |
| Обложки | Публичные URL CDN | Технически да | Команда кэша реализована, но без результатов поиска не вызывается |
| Воспроизведение | `/streams` (нужен OAuth) | HLS-транскодинги | Не реализуется (SC-04) |
| OAuth / Likes / библиотека / плейлисты | Да (Artist Pro + OAuth) | Нет без user token | Не реализуется (SC-02/05/06) |

**Решение SC-00:** считать допустимым только официальный путь после подключения
собственного зарегистрированного приложения и OAuth (SC-02). До этого SC-03
показывает SoundCloud как отдельный источник с честным состоянием «поиск недоступен:
требуется официальная авторизация/настройка приложения; неофициальный backend не
включён». Адаптер и UI-состояния покрываются mock-тестами; live-поиск станет доступен
после SC-02 без переделки архитектуры.

---

## 4. Авторизация и хранение секретов (требования на будущее, SC-02)

- OAuth 2.1 Authorization Code + PKCE (S256), `state`, single-use refresh token,
  access token ~1 ч; `Authorization: OAuth <token>`.
- Приложение регистрирует владелец; `client_id`/`client_secret` не встраиваются в
  бинарник и не коммитятся.
- Хранение — общий OS credential store (`credential_store.rs`) в namespace
  `service=kay-music provider=soundcloud`. На Linux это Secret Service через `secret-tool`,
  на Windows — Windows Credential Manager (Current User):
  - `item=access_token` — access token (отдельный item);
  - `item=refresh_token` — refresh token (отдельный item; может отсутствовать);
  - `item=session_meta` — только метаданные сессии (`expires_at`, `token_type`,
    `account_id`, `connected_at`), без токенов;
  - `item=client_secret` — client_secret приложения (отдельный item, никогда не JSON-конфиг);
  - `item=app_meta` — `{client_id, redirect_uri}` (без секрета).
  Client secret также может передаваться локально через env-переменные
  `KAY_SOUNDCLOUD_CLIENT_ID`/`KAY_SOUNDCLOUD_CLIENT_SECRET`/`KAY_SOUNDCLOUD_REDIRECT_URI`
  (не Git/frontend/JSON; читается только явно, не логируется). Реализация SC-02A —
  `src-tauri/src/soundcloud/session.rs`.
- Plaintext-fallback отсутствует; `Debug`/`Display` секретов — `[redacted]`.
- Single-flight refresh под мьютексом; новый refresh token сохраняется немедленно.
- `disconnect` отзывает токен (`POST /disconnect`) и очищает Secret Service/кэши.
- В SC-00…SC-03 токены не запрашиваются, не сохраняются и не используются.

---

## 5. Политика логирования и чувствительных данных

- Никогда не логировать: `Authorization`, `access_token`, `refresh_token`,
  `client_secret`, `client_id`, `track_authorization`, подписанные URL потоков,
  query-параметры с подписями/токенами, cookies.
- Модели `ResolvedStream` (будущее) и `SoundCloudTokens` (будущее) имеют
  redacted `Debug`.
- Ошибки транспорта/HTTP не включают URL и тело ответа; максимум — статус и
  категория ошибки.
- `next_href` и любые URL из ответов не возвращаются во frontend; проверяются по
  allowlist хостов (`api.soundcloud.com`, `api-v2.soundcloud.com` — только для
  соответствующего backend'а).
- Обложки: разрешены только HTTPS-хосты `i1.sndcdn.com`, `a1.sndcdn.com`;
  запрещены credentials, не-443 порты, SVG/HTML, размер > 5 МБ; скачивание только в
  Rust.
- Диагностика (`soundcloud_provider_status`) возвращает только безопасные поля
  (режим, наличие сессии/конфигурации, capability, категория последней ошибки).

---

## 6. Preview, DRM, срок жизни stream URL, доступность треков

(Контракт для SC-04; в SC-03 воспроизведение не реализуется.)

- **HLS** — основной формат SoundCloud (AAC 96/160 kbps, fMP4). Воспроизведение —
  через существующий `uridecodebin`/Player Core.
- **Progressive MP3** встречается практически только у 30-секундных preview.
- **Preview/SNIP** (`policy: SNIP`, `snipped: true`, `duration: 30000`): помечать
  `is_preview = true` и `playable_duration_ms = 30000`; не выдавать за полный трек.
- **DRM** (`cbc-encrypted-hls` / `ctr-encrypted-hls`): не воспроизводить, не обходить;
  классифицировать как `DrmProtected`.
- **Blocked/geo/private/deleted**: `policy: BLOCK`/`access: blocked` — метаданные без
  потока; приватные — только по явному `secret_token`; удалённые — `NotFound`.
- **Срок жизни signed URL:** TTL подписи ≈ длительность трека + ~120 с; после —
  CDN 403. Резолвить непосредственно перед воспроизведением, не кэшировать URL,
  повторять resolve один раз при 403/404/410 (существующий `RemoteRetryFn`).
- **`abr_sq`** в проверках возвращает 404; не выбирать его в приоритете.
- **Аудиокэш/офлайн-запись не допускаются** (API Terms и архитектура KAY).

---

## 7. Ограничения SoundCloud Terms of Use / API Terms

Ключевые ограничения (полный текст:
`https://developers.soundcloud.com/docs/api/terms-of-use`, редакция 2024-03-30):

1. Запрет scraping и использования данных вне официального API.
2. Запрет использования чужого `client_id`/Security Code.
3. Запрет агрегации потоков SoundCloud с контентом других сервисов в одном
   playback-опыте без лицензии.
4. Запрет синхронизации User Content с визуальным/аудиовизуальным контентом
   (включая KINETIC-визуализацию) без лицензий.
5. Запрет постоянного кэширования/офлайн-хранения User Content; допускается только
   session-based cache.
6. Обязательная атрибуция: указание Uploader, SoundCloud как источника и ссылки на
   `permalink_url`; нельзя использовать имя/логотип SoundCloud в названии приложения.

**Artist Pro даёт доступ к регистрации приложения, но не отменяет эти ограничения и не
является разрешением на любые сценарии использования.** Спорные сценарии (единая
очередь с локальными/VK треками, KINETIC, постоянный кэш) требуют отдельного решения
владельца и/или разрешения SoundCloud; в коде они отмечаются
`admissibility: restricted | tos-risk`.

---

## 8. Стратегия тестирования (SC-00…SC-03)

- **Rust unit:** парсеры и модели (фикстуры с полными/пустыми/битыми полями),
  `SoundCloudTrackRef`, `SoundCloudError` и redaction, проверка URL/хостов,
  `ClientIdProvider` (только явный/`None`, без scraping), rate limiter и обработка
  `Retry-After` (на mock-транспорте), HTTP-клиент (таймауты/ошибки на mock).
- **Rust mock provider:** поиск/пагинация/пустые результаты/удалённые объекты/
  401/403/404/429/5xx, разделение official/v2, `AdmissibilityUnconfirmed`/
  `NotConfigured`, отсутствие сетевых вызовов у production-провайдера без настроенной
  сессии, безопасные DTO.
- **Rust integration mock HTTP:** локальный mock-транспорт/сервер для проверки
  заголовков/query (без реальных обращений к SoundCloud в обычных тестах).
- **Frontend `node:test`:** маппинг DTO → UI-модели, состояния поиска
  (idle/loading/blocked/error/empty/results), пагинация, отсутствие фиктивных данных,
  отсутствие смешивания с VK, контракт команд (`invoke`), отсутствие секретов/URL.
- **Live read-only:** только `#[ignore]` и только если появится подтверждённый
  допустимый backend и credentials; в SC-00…SC-03 live-поиск не выполняется.
  Мутации аккаунта запрещены всегда.
- **Общие проверки после каждого этапа:** `cargo test`, `npm run test:frontend`,
  `npm run build`, `git diff`, проверка отсутствия изменений пользовательских данных.

---

## 9. Открытые вопросы для SC-02+

1. Получение владельцем Artist Pro и собственного API-приложения.
2. Проверка `redirect_uri` (loopback/custom scheme) на реальном приложении.
3. Решение по допустимости неофициального v2 (сейчас — не включён).
4. Решение по KINETIC/единой очереди/постоянному кэшу для официального режима.
5. Формат `PUT /playlists` (`id` vs `urn`) и формат официального `/streams`.
