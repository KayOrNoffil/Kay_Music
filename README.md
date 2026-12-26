# KAY Music

**KAY Music** — персональный desktop-плеер для Linux, в котором локальная музыка, тексты песен и
кинетическая визуализация **KINETIC** живут в одном приложении. В перспективе — единый музыкальный
центр, объединяющий локальную библиотеку и несколько внешних музыкальных сервисов в одном
интерфейсе (один Player, одна Queue, одна Library, один Lyrics Engine, один KINETIC).

> **Статус:** активная разработка. Ветка `stable` — стабильный baseline перед этапом подключения
> внешних музыкальных сервисов. Реализован изолированный read-only Rust VK Provider
> (VK-WEB-03.1); к Player Core и UI он ещё не подключён, внешние провайдеры в интерфейсе
> не отображаются.

---

## Идея

KAY — не массовый коммерческий продукт и не SaaS: это личный плеер для владельца проекта, которым
в будущем можно поделиться с близкими людьми. Поэтому во главе угла — реальная польза и удобство
для себя, а не формальные ограничения.

- **Локальная музыка — полноценный источник.** Библиотека, альбомы, исполнители, плейлисты,
  обложки, теги, длительности.
- **Тексты песен.** Синхронизированные LRC/Enhanced LRC, LRCLIB, кэш, кандидаты, ручной выбор.
- **KINETIC.** 13 сцен на Canvas2D: кинетическая типографика, камера, частицы, палитры по обложке,
  сцены и переходы, синхронизация с аудио и словами.
- **Everyday и Creative.** Простой повседневный режим и расширенное творческое пространство.
- **Единый опыт с внешними сервисами (план).** Общий поиск, общая очередь, общие избранное и
  плейлисты, KINETIC и тексты для музыки из разных источников, интеграция с MPRIS/KDE Plasma и
  медиа-клавишами.

### Философия интеграций (кратко)

Подробно — в [`docs/INTEGRATION_PHILOSOPHY.md`](docs/INTEGRATION_PHILOSOPHY.md).

- **Главный приоритет — максимально широкая поддержка музыкальных сервисов** любыми технически
  реализуемыми и допустимыми способами. Официальность API не является обязательным условием:
  рассматриваются официальные API/SDK, неофициальные API и библиотеки, открытые реализации и
  изученные внутренние интерфейсы веб-клиентов.
- **Стабильность не является абсолютным требованием.** Допустимо, что интеграция периодически
  ломается после обновлений сервиса и требует ручной починки, даже регулярно. Лучше работающая
  неофициальная интеграция, которую иногда приходится чинить, чем отсутствие поддержки сервиса.
- **Приоритеты:** количество сервисов → полноценное воспроизведение внутри KAY → поиск/библиотека/
  плейлисты/избранное → совместимость с KINETIC и текстами → быстрое восстановление интеграций.
- **Безопасность обязательна:** токены и сессии только в защищённом хранилище (OS keyring и т.п.),
  без паролей и секретов в открытом виде и в логах, изоляция провайдеров, корректное отключение и
  повторная авторизация. Запрещены обход DRM, взлом защиты аккаунтов и использование чужих
  учётных данных.
- **KAY — универсальный музыкальный плеер**, а не демонстрация возможностей официальных API.

---

## Что уже сделано

### Player Core
- Rust/GStreamer playback-пайплайн: `uridecodebin → audioconvert → audioresample → capsfilter →
  tee → (audiosink | appsink PCM)`; PCM-поток для анализа — 48 kHz / stereo / F32LE.
- `PlaybackService` — актор с командами load/pause/resume/seek/volume/stop, монотонным `load_id`,
  `playback_sequence`, `ended` и защитой от устаревших загрузок (stale requests).
- Корреляция событий по `source` + `loadId` + `path`: устаревшие статусы/кадры не могут попасть в
  UI, очередь, lyrics или KINETIC.
- Обработка EOS, ошибок, отмены загрузки; восстановление после ошибок; статусы и события
  `audio-frame` / `audio-status`.

### Library и плейлисты
- Сканирование выбранных папок, импорт, пересекан, удаление папки, повторное чтение тегов
  (lofty), обложки из файлов (content-hash кэш).
- Единая модель: `Tracks / Albums / Artists`, поиск, сортировка, категории; альбомы и исполнители
  без выдуманных «UNKNOWN ALBUM».
- Плейлисты: создание, переименование, удаление, добавление/удаление/перемещение записей,
  сортировка, восстановление после повреждённого файла (с резервной копией).
- Хранение: `library.json` и `playlists.json` в app-data (атомарная запись, мьютекс, защита от
  перезаписи повреждённых файлов).

### Queue
- Модель очереди: элементы `itemId` ≠ трек `trackId`, `order`, `cursor`, `history`, `shuffle`,
  `repeat off/all/one`.
- Queue Controller: подтверждение старта только по `loadId + trackPath`, EOS/ошибка обрабатываются
  один раз на `loadId`, пропуск недоступных треков с ограничением цепочки, понятные уведомления.
- Now Playing / Up Next, drag-and-drop reorder, перемещение/удаление, очистка, Play Next / Add to
  Queue.

### Lyrics
- LRCLIB-клиент: поиск и точный lookup, rate limit, повторы `429/5xx`, `Retry-After`, отмена,
  дедупликация запросов, кандидаты и ручной выбор, кэш в `localStorage` (`lyrics_cache_v2`).
- LRC/Enhanced LRC парсер, таймлайн, word/line синхронизация, синхронизация с KINETIC.

### KINETIC
- 13 сцен (`MONOLITH`, `LEDGER`, `CONVEYOR`, `SHAFT`, `ORBIT`, `QUOTE`, `WINDOW_CUT`, `STREAM`,
  `TYPEWRITER`, `ECHO`, `PILLARS`, `BANNERS`, `TILT`).
- Canvas2D-рендерер, `MotionClock`, `CameraDirector`, `SceneComposer`, `ShotDirector`,
  `WordLayoutEngine`, переходы, палитры по обложке и ручные палитры, адаптация под reduced motion.

### UI / Design System
- D1–D9: Everyday / Creative, тёмная и светлая темы, акцентные цвета, плотность интерфейса,
  Persistent Sidebar, Queue Panel, Settings, адаптивная вёрстка, reduced motion.
- Motion Polish Phase 1; дизайн-токены, компоненты (`Button`, `Dialog`, `Tooltip`, `EmptyState` и др.),
  доступность (focus, aria, клавиатура 1/2/3/Space).
- Настройки в `localStorage`: `kay_appearance_v1`, `kay_creative_v1`, `kay_shell_sidebar_v1`,
  `kay_library_view_v1`, `kay_lyrics_selection_v1`, `kay_player_modes_v1`, `lyrics_cache_v2`.

### Качество
- 628 frontend-тестов (`node --test`) — Player Core, очередь, плейлисты, библиотека, lyrics, KINETIC,
  UI-примитивы, доступность, персистентность.
- Rust unit/integration-тесты (GStreamer pipeline, библиотека, плейлисты, playback flow).

---

## Архитектура

| Слой | Технологии |
|---|---|
| Desktop shell | Tauri 2 (protocol-asset, dialog, opener) |
| Frontend | React 19, TypeScript, Vite 8 |
| Backend | Rust (edition 2024), GStreamer 0.25 (`v1_28`), lofty 0.26, serde |
| Визуализация | Canvas2D (KINETIC), WebGL2-утилиты |
| Lyrics | LRCLIB (fetch из WebView, CSP `connect-src` ограничен `lrclib.net`) |

```
src-tauri/src/        Rust backend: lib.rs (команды), playback_service.rs, gst_pipeline.rs,
                      audio_frame.rs, library_store.rs, library_scan.rs, metadata_reader.rs,
                      playlists_store.rs, demo_audio.rs, dsp/audio_ring/block_assembler…
src/                  React: App.tsx, player/ (library, queue, playlists, playback-identity),
                      lyrics/ (LRCLIB, парсеры, кэш, stage), kinetic/ (13 сцен, камера, шоты),
                      ui/ (shell, components, creative, settings), styles/
tests/                node:test тесты (player, lyrics, kinetic, UI)
docs/                 INTEGRATION_PHILOSOPHY.md, LRCLIB_INTEGRATION_PLAN.md, STAGE5_REAL_AUDIO_PLAN.md
checks/               исторические evidence-материалы этапов разработки
fixtures/             tone-10s.wav для тестов playback
```

**Поток данных:** React (`App.tsx`) → Tauri `invoke` → Rust (`PlaybackService` → GStreamer) →
события `audio-frame` / `audio-status` → React → Queue Controller, Lyrics, KINETIC.
Идентичность загрузки (`load_id`) назначается в Rust до начала любой асинхронной работы.

**Пользовательские данные** (вне репозитория): `~/.local/share/com.kaymusic.shell/` —
`library.json`, `playlists.json`, `artwork/`, `localstorage/` WebKit. В Git не попадают.

---

## План

### Интеграции с музыкальными сервисами (I0–I9)
1. **I0 — Provider Architecture Foundation:** traits, registry (пустой), capability-модель, единый
   тип ошибок, типы ответов.
2. **I1 — Provider Registry & Capabilities:** жизненный цикл провайдера, capability-карта,
   `LocalProvider`.
3. **I2 — Unified Music Model:** `EntityId`, `ProviderTrackRef`, `PlaybackSource`, безопасный
   matching (внешний ID/ISRC/ручное подтверждение, без слияния по названию).
4. **I3 — Secure Account / OAuth Infrastructure:** OAuth 2.0 Code+PKCE / device/QR-потоки,
   системный браузер, хранение токенов и сессий в OS keyring.
5. **I4 — First Provider Integration:** SoundCloud (metadata/search/library) — первый кандидат.
6. **I5 — Unified Search:** общий поиск по локальной библиотеке и подключённым источникам,
   частичные результаты, бейджи источников.
7. **I6 — Library & Playlist Synchronization:** импорт/синхронизация плейлистов, кэш, офлайн,
   конфликты.
8. **I7 — Additional Providers:** Spotify (официальные возможности), а также неофициальные
   кандидаты — VK Музыка, Яндекс Музыка, YouTube Music; изолированные провайдеры с метками
   `source/stability/admissibility`.
9. **I8 — Playback Integration:** HTTP/HLS-потоки в GStreamer и внешние движки (например Spotify
   Soloist); KINETIC `timelineOnly` для источников без PCM.
10. **I9 — UX Polish & Reliability:** раздел «Источники», недоступные треки, ошибки, доступность.

### Desktop и плеер (независимо от провайдеров)
- MPRIS (KDE Plasma), медиа-клавиши, tray, глобальные хоткеи.
- История прослушивания, сохранение очереди и продолжение с места остановки.
- Таймер сна, «тихий режим» (плавное приглушение).
- Фильтр в плейлистах/альбомах, виртуализация библиотеки.
- Эквалайзер и ReplayGain (для локальных файлов), gapless (исследование).

**Ближайший шаг:** развитие VK-интеграции (обложки в Rust-кэш, плейлисты/lyrics, Unified
Provider Layer I0–I2) и подключение следующих сервисов; Player Core уже принимает `RemoteUri`
через `docs/REMOTE_PLAYBACK.md`.

---

## Запуск и разработка

Требования: Linux (целевая среда — CachyOS/KDE Plasma), Node.js + npm, Rust toolchain, Tauri CLI
(`npm run tauri`), GStreamer с плагинами (`wavparse`, `mpg123`, `flacdec`, `vorbisdec`, `faad`,
`opusdec`; аудиовыход PipeWire/PulseAudio/ALSA) и системные зависимости Tauri.

```bash
npm install
npm run tauri dev      # запуск приложения (Vite + Tauri)
npm run dev            # только frontend (http://localhost:1420)
npm run build          # tsc + vite build
npm run test:frontend  # 628 frontend-тестов (node --test)
cd src-tauri && cargo test   # Rust-тесты (требует GStreamer dev-пакеты)
```

> Примечание: `cargo test` создаёт `src-tauri/target/` (игнорируется Git); `dist/` — результат
> сборки frontend (тоже игнорируется).

---

## Документация

- [`docs/INTEGRATION_PHILOSOPHY.md`](docs/INTEGRATION_PHILOSOPHY.md) — философия интеграций с
  музыкальными сервисами (редакция 2).
- [`docs/VK_PROVIDER.md`](docs/VK_PROVIDER.md) — архитектура read-only VK Provider (VK-WEB-03.1).
- [`docs/REMOTE_PLAYBACK.md`](docs/REMOTE_PLAYBACK.md) — `RemoteUri`, воспроизведение VK через
  Player Core, stale-guard и PCM/KINETIC (VK-WEB-04).
- [`docs/LRCLIB_INTEGRATION_PLAN.md`](docs/LRCLIB_INTEGRATION_PLAN.md) — план интеграции LRCLIB.
- [`docs/STAGE5_REAL_AUDIO_PLAN.md`](docs/STAGE5_REAL_AUDIO_PLAN.md) — план реального аудио-этапа.
- [`FINAL_RAPORT.md`](FINAL_RAPORT.md) — исторический отчёт этапа Stage 5.
- `checks/` — исторические evidence-материалы (логи исключены из Git через `.gitignore`).

---

## Ограничения текущего baseline

- Из внешних сервисов подключён только VK (неофициальный read-only источник, минимальный поиск в
  Library); другие провайдеры и Unified Provider Layer ещё не реализованы.
- Очередь не сохраняется между запусками (персистятся только `shuffle/repeat`); нет продолжения
  с места остановки.
- Нет MPRIS, системного трея, медиа-клавиш и глобальных хоткеев (есть только внутриоконные
  1/2/3/Space).
- Нет эквалайзера, ReplayGain/нормализации и гарантированного gapless.
- KINETIC работает на локальном PCM (`AudioFrame`); для внешних источников без PCM планируется
  режим `timelineOnly`.
- Репозиторий приватный; пользовательские данные и секреты в него не входят.
