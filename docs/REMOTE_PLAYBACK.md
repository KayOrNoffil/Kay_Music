# RemoteUri и воспроизведение VK через Player Core (VK-WEB-04)

Статус: реализовано; Player Core остаётся единственным аудиодвижком.

## 1. Источник воспроизведения

`src-tauri/src/playback_source.rs`:

```
PlaybackSource::LocalFile(PathBuf)       — существующий локальный файл
PlaybackSource::RemoteUri(RemoteUriSource {
    uri,            // ephemeral подписанный HTTPS URL (redacted в Debug)
    provider_id,    // "vk"
    track_id,       // "owner_id:audio_id"
    display_path,   // "vk:owner_id:audio_id" — стабильный trackPath
})
```

- URL потока **не является идентификатором трека** и не хранится в модели очереди/библиотеки;
  он живёт только в `RemoteUriSource` на время загрузки/повтора.
- `PlaybackSource::gstreamer_uri()` для локального файла сохраняет прежнюю логику `file://`
  (включая `canonicalize` относительного пути), для `RemoteUri` требует `https://`.
- `Debug` для `RemoteUriSource` печатает `uri: "[redacted]"`.
- `redact_urls()` вырезает `http(s)://…` из диагностических строк (`BusEvent`, ошибки фабрики,
  `PlaybackStatus.error`).

## 2. Жизненный цикл VK-загрузки

1. UI (Library → VK Музыка) вызывает `vk_provider_search` (read-only `audio.search`).
2. Пользователь нажимает «Играть»/«+ В очередь» → в существующую очередь попадает
   `TrackSnapshot` с `path = "vk:owner_id:audio_id"` и метаданными (title/artist/album/duration/
   artwork/provider); отдельная очередь не создаётся.
3. `App.loadFile(path)` видит префикс `vk:` и вызывает Tauri-команду `load_vk_track` с этим
   стабильным путём.
4. Команда **синхронно** резервирует `load_id`, затем на blocking-пуле:
   - проверяет `PlaybackService::is_superseded(load_id)`;
   - парсит `VkTrackRef` и вызывает `VkProvider::resolve_stream` (read-only `audio.getById` +
     HTTPS/домен-валидация + Range-probe + MP3-классификация, с одним probe-retry при 403/404/410);
   - ещё раз проверяет superseded;
   - преобразует `ResolvedStream` → `RemoteUriSource` (`remote_uri_source_from_resolved`);
   - через `SourceGate` останавливает DEMO и вызывает
     `PlaybackService::load_remote_with_id(load_id, remote, Some(retry))`.
5. `PlaybackService` → `GstPipeline::new_with_source_identified` → тот же `uridecodebin` →
   `audioconvert` → `audioresample` → `capsfilter F32LE/48000/2` → `tee` →
   `volume` → `autoaudiosink` и `queue` → `appsink` (PCM tap).
6. `PlaybackStatus`/`AudioFrame` несут `loadId` и `trackPath = display_path` (`vk:owner:audio`).
   CDN URL не попадает ни в статусы, ни в кадры, ни во frontend.

## 3. Stale-guard и `load_id`

- `load_id` резервируется до любого HTTP-resolve (как в существующем `load_track`).
- Если пользователь запускает трек B, пока трек A ещё резолвит URL, `latest_load_id` уже равен B:
  - завершившийся позже resolve A отклоняется проверкой `is_superseded`;
  - `PlaybackService::load_source_with_id(A)` отклоняет `load_id < latest_load_id` без публикации
    статуса и без остановки B;
  - старые PCM-кадры остаются помечены своим `load_id`/`trackPath`, новые — своим.
- Ошибка VK-провайдера при resolve A не публикует статус в PlaybackService и не влияет на B
  (frontend `loadFile` проверяет `requestSeq` и активный путь).
- `Actor::handle`, `Pause/Resume/Seek/Stop` работают как для локальных файлов; закрытие окна VK
  (не main) не останавливает воспроизведение.

## 4. Повторное получение ссылки (устаревший URL)

- **На этапе resolve:** `VkProvider::resolve_stream` при probe-ответе 403/404/410 делает один
  повторный `audio.getById` (максимум 2 попытки).
- **На этапе воспроизведения:** `GstPipeline::poll_bus_events` парсит HTTP-статус из debug-строки
  `souphttpsrc` (`(403), URL: <url> …`) через `gstreamer_error_http_status`. Если статус
  403/404/410 и источник `RemoteUri`, PlaybackService:
  - не более одного раза (`retry_used`) запускает переданный провайдером retry-callback в
    отдельном потоке (не блокируя actor/UI);
  - при получении свежего `RemoteUriSource` пересоздаёт pipeline с **тем же `load_id`**;
  - при ошибке/повторе 403/404/410 публикует безопасную ошибку `stream retry failed: …`.
- Другие ошибки (418, 5xx, сеть, неподдерживаемый формат) не повторяются.
- Если GStreamer не даёт надёжный HTTP-статус, парсер возвращает `None` и повтора нет.

## 5. Seek, Pause, Resume, Position, EOS

- Управление идёт через существующие `PlaybackService`/`GstPipeline` методы без изменений
  семантики: `pause`, `resume`, `seek`, `set_volume`, `stop`, `finished_eos`.
- VK MP3 отдаёт `Accept-Ranges: bytes`; seek проверен live smoke-тестом (5 с).
- `PlaybackStatus.position_ms/duration_ms/ended/playback_sequence` формируются как раньше.
- При `stop`/`fail`/`eos` pipeline освобождается, retry-состояние очищается, PCM-кадры после
  остановки не публикуются.

## 6. PCM → KINETIC

- `RemoteUri` использует ту же PCM-ветку `tee → queue → appsink → GstTap → emitter`, что и
  локальный файл. Формат капсов прежний: `audio/x-raw, format=F32LE, channels=2, rate=48000`.
- Кадры `AudioFrame` получают `load_id` и `track_path` (стабильный `vk:owner:audio`), поэтому
  KINETIC/визуализатор не смешивают старый и новый источник; KINETIC не имеет отдельной
  реализации для VK.

## 7. Метаданные и UI

- `TrackSnapshot` расширен необязательными полями `album`, `durationMs`, `artworkUrl`,
  `providerId`, `providerTrackId`; локальные треки их не задают.
- Минимальная панель `VkSearchPanel` в Library: поиск, список с VK-бейджем, «Играть» (заменяет
  очередь результатами поиска) и «+ В очередь» (добавляет в текущую общую очередь).
- Активный трек: метаданные берутся из текущего queue-снимка/реестра remote-треков;
  Player/Lyrics показывают title/artist/album, в meta отображается `VK`, в Player — `VK STREAM`.
- Обложка VK сохраняется в метаданных (`artworkUrl`), но не грузится из frontend (CSP
  `img-src` не разрешает VK CDN). Безопасный путь на будущее — скачать обложку в Rust в
  существующий artwork-кэш и отдать локальный asset.

## 8. Известные ограничения

- Плейлисты/лайки/рекомендации/lyrics VK, синхронизация библиотеки и кэширование не реализованы.
- Поддержан только прямой MP3; HLS/AAC отклоняются `UnsupportedStreamFormat`.
- При playback-time retry (403/404/410) возможен короткий разрыв звука на время повторного
  resolve; UI продолжает держать тот же `load_id`.
- Парсер HTTP-статуса опирается на формат debug-строки `souphttpsrc` GStreamer 1.28.7; при смене
  формата retry просто не сработает (ошибка будет показана без URL).
- VK-методы неофициальные (`unofficial`, `fragile`, `tos-risk`); CSRF/DRM не обходятся.
