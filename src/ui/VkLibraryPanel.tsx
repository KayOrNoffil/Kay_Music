// VK Library Import (Phase 1): import/sync panel in the shared Library screen.
// Metadata comes from Rust; no stream URLs or secrets are handled here.
import { Button } from "./components/Button";
import { pluralizeRu } from "../player/library";
import {
  formatVkSyncTimestamp,
  type VkImportProgressDto,
  type VkLibraryDocumentDto,
} from "../player/vk-library";

export interface VkLibraryPanelProps {
  document: VkLibraryDocumentDto | null;
  loaded: boolean;
  importing: boolean;
  enriching: boolean;
  enrichError: string | null;
  progress: VkImportProgressDto | null;
  error: string | null;
  connected?: boolean;
  onImport: () => void;
  onCancel: () => void;
}

export function VkLibraryPanel({
  document,
  loaded,
  importing,
  enriching,
  enrichError,
  progress,
  error,
  connected = true,
  onImport,
  onCancel,
}: VkLibraryPanelProps) {
  const tracks = document?.tracks ?? [];
  const sync = document?.sync ?? null;
  const importedCount = tracks.length;
  const totalReported = sync?.reported_total ?? null;
  const unavailableCount = tracks.filter(
    (track) => !track.available || !track.can_resolve_stream,
  ).length;
  const status = sync?.last_status ?? "never";
  const partial = Boolean(sync?.partial) || status === "partial";
  const showEmpty =
    loaded &&
    !importing &&
    importedCount === 0 &&
    !error &&
    status !== "error";
  const showPartial =
    !importing &&
    importedCount > 0 &&
    partial &&
    status !== "error" &&
    status !== "cancelled";
  const showCancelled = !importing && status === "cancelled";

  return (
    <section className="vk-library-panel" aria-label="VK Библиотека">
      <div className="vk-library-head">
        <div className="vk-library-copy">
          <p className="vk-library-eyebrow">VK БИБЛИОТЕКА</p>
          <p className="vk-library-subtitle">
            Личные аудиозаписи VK в общей библиотеке KAY. Воспроизведение и
            очередь — через основной плеер.
          </p>
        </div>
        <div className="vk-library-actions">
          {importing && (
            <Button variant="ghost" size="sm" onClick={onCancel}>
              ОТМЕНИТЬ
            </Button>
          )}
          <Button
            size="sm"
            onClick={onImport}
            disabled={importing || enriching || !loaded || !connected}
          >
            {importing
              ? "ИМПОРТ…"
              : importedCount > 0
                ? "СИНХРОНИЗИРОВАТЬ VK"
                : "ИМПОРТИРОВАТЬ VK"}
          </Button>
        </div>
      </div>

      <div className="vk-library-stats">
        <span className="vk-library-stat">
          <span className="vk-library-stat-label">В БИБЛИОТЕКЕ</span>{" "}
          {pluralizeRu(importedCount, "трек", "трека", "треков")}
          {totalReported !== null && totalReported > importedCount
            ? ` · в VK ${totalReported}`
            : ""}
        </span>
        <span className="vk-library-stat">
          <span className="vk-library-stat-label">ПОСЛЕДНЯЯ СИНХРОНИЗАЦИЯ</span>{" "}
          {formatVkSyncTimestamp(sync?.last_successful_import_ms ?? null)}
        </span>
        {unavailableCount > 0 && (
          <span className="vk-library-stat muted">
            {pluralizeRu(unavailableCount, "недоступен", "недоступны", "недоступны")}
          </span>
        )}
      </div>

      {!loaded && (
        <div className="vk-library-notice" role="status">
          <span className="library-spinner" aria-hidden="true" />
          <span>ЗАГРУЖАЕМ VK БИБЛИОТЕКУ…</span>
        </div>
      )}

      {importing && loaded && (
        <div className="vk-library-notice" role="status">
          <span className="library-spinner" aria-hidden="true" />
          <span>
            ИМПОРТ VK… {progress?.fetched ?? 0}
            {progress?.total ? ` ИЗ ${progress.total}` : ""}
          </span>
        </div>
      )}

      {enriching && loaded && (
        <div className="vk-library-notice" role="status">
          <span className="library-spinner" aria-hidden="true" />
          <span>ОБНОВЛЯЕМ МЕТАДАННЫЕ VK…</span>
        </div>
      )}

      {enrichError && (
        <div className="vk-library-notice error" role="alert">
          <span>Не удалось обновить метаданные VK: {enrichError}</span>
        </div>
      )}

      {error && (
        <div className="vk-library-notice error" role="alert">
          <span>{error}</span>
          {importedCount > 0 && (
            <span className="vk-library-notice-note">
              Сохранённые записи не удалены.
            </span>
          )}
        </div>
      )}

      {showPartial && (
        <div className="vk-library-notice warning" role="status">
          <span>
            ЧАСТИЧНЫЙ ИМПОРТ: {pluralizeRu(importedCount, "трек", "трека", "треков")}
            {totalReported !== null ? ` ИЗ ${totalReported}` : ""}. Источник вернул
            не все записи; недоступные сохранены с пометкой.
          </span>
        </div>
      )}

      {showCancelled && (
        <div className="vk-library-notice" role="status">
          <span>ИМПОРТ ОТМЕНЁН. Загруженные записи сохранены.</span>
        </div>
      )}

      {showEmpty && (
        <div className="vk-library-empty">
          <span className="vk-library-empty-title">VK БИБЛИОТЕКА ПУСТА</span>
          <span className="vk-library-empty-copy">
            Нажмите «Импортировать VK», чтобы загрузить личные аудиозаписи.
          </span>
        </div>
      )}
    </section>
  );
}
