import { formatTrackDuration } from "../../player/library";
import { Button } from "./Button";
import { Dialog } from "./Dialog";

export interface LyricsCandidateView {
  id: string;
  lrclibId: string;
  trackName: string;
  artistName: string;
  albumName: string | null;
  durationSec: number | null;
  syncType: "word" | "line" | "plain" | "instrumental";
  hasWordSync: boolean;
  status: "recommended" | "valid" | "alternative" | "review" | "rejected";
  reason?: string;
  previewLines: string[];
  manualLyrics?: string;
  confidence?: "confident" | "probable" | "doubtful" | "none";
}

export interface LyricsCandidatesDialogProps {
  trackLabel: string;
  candidates: readonly LyricsCandidateView[];
  loading: boolean;
  error: string | null;
  activeId: string | null;
  pinnedId: string | null;
  onSelect: (candidateId: string) => void;
  onRetry: () => void;
  onClose: () => void;
  busyCandidateId?: string | null;
}

const STATUS_LABEL: Record<LyricsCandidateView["status"], string> = {
  recommended: "РЕКОМЕНДУЕМ",
  valid: "ПОДХОДИТ",
  alternative: "АЛЬТЕРНАТИВА",
  review: "ТРЕБУЕТ ПРОВЕРКИ",
  rejected: "НЕДОСТУПЕН",
};

const SYNC_LABEL: Record<LyricsCandidateView["syncType"], string> = {
  word: "WORD SYNC",
  line: "LINE SYNC",
  plain: "PLAIN TEXT",
  instrumental: "INSTRUMENTAL",
};

function rejectReasonLabel(reason?: string): string {
  if (!reason) return "Не прошёл проверку соответствия";
  if (reason === "artist-mismatch") return "Не совпадает исполнитель";
  if (reason === "title-mismatch" || reason === "title-missing") {
    return "Не совпадает название";
  }
  if (reason === "artist-missing") return "Не указан исполнитель";
  if (reason === "version-mismatch") return "Другая версия или ремикс";
  if (reason === "duration-mismatch") return "Не совпадает длительность";
  if (reason.startsWith("invalid-sync")) return "Некорректная синхронизация текста";
  return reason;
}

export function LyricsCandidatesDialog({
  trackLabel,
  candidates,
  loading,
  error,
  activeId,
  pinnedId,
  onSelect,
  onRetry,
  onClose,
  busyCandidateId = null,
}: LyricsCandidatesDialogProps) {
  const selectable = candidates.filter(
    (candidate) => candidate.status !== "rejected",
  );
  return (
    <Dialog
      labelledBy="lyrics-candidates-title"
      onRequestClose={onClose}
      className="modal-card lyrics-candidates-card"
    >
      <p id="lyrics-candidates-title" className="eyebrow modal-kicker">
        ВАРИАНТЫ ТЕКСТА <span>/</span> {trackLabel}
      </p>
      <div className="lyrics-candidates-body" role="list">
        {loading && (
          <div className="lyrics-candidates-state" role="status">
            <span className="library-spinner" aria-hidden="true" />
            <span>Ищем варианты текста в LRCLIB…</span>
          </div>
        )}
        {!loading && error && (
          <div className="lyrics-candidates-state error" role="alert">
            <p>{error}</p>
            <Button variant="ghost" size="sm" onClick={onRetry}>
              ПОВТОРИТЬ
            </Button>
          </div>
        )}
        {!loading && !error && candidates.length === 0 && (
          <div className="lyrics-candidates-state">
            <p>Подходящих вариантов текста не найдено.</p>
          </div>
        )}
        {!loading &&
          !error &&
          candidates.map((candidate) => {
            const rejected = candidate.status === "rejected";
            const review = candidate.status === "review";
            const manualOnly = rejected || review;
            const busy = busyCandidateId === candidate.id;
            const isActive =
              (candidate.lrclibId && candidate.lrclibId === activeId) ||
              candidate.id === activeId;
            const isPinned =
              (candidate.lrclibId && candidate.lrclibId === pinnedId) ||
              candidate.id === pinnedId;
            return (
              <div
                key={candidate.id}
                className={`lyrics-candidate-row status-${candidate.status}${
                  isActive ? " is-active" : ""
                }`}
                role="listitem"
              >
                <div className="lyrics-candidate-head">
                  <div className="lyrics-candidate-titles">
                    <span className="lyrics-candidate-name">
                      {candidate.trackName || "Без названия"}
                    </span>
                    <span className="lyrics-candidate-meta">
                      {candidate.artistName || "Неизвестный исполнитель"}
                      {candidate.albumName ? ` · ${candidate.albumName}` : ""}
                      {candidate.durationSec
                        ? ` · ${formatTrackDuration(candidate.durationSec * 1000)}`
                        : ""}
                    </span>
                  </div>
                  <div className="lyrics-candidate-badges">
                    <span className={`lyrics-candidate-status ${candidate.status}`}>
                      {STATUS_LABEL[candidate.status]}
                    </span>
                    <span className="lyrics-candidate-sync">
                      {SYNC_LABEL[candidate.syncType]}
                    </span>
                    {isPinned && <span className="lyrics-candidate-pin">ЗАКРЕПЛЁН</span>}
                    {isActive && <span className="lyrics-candidate-active">АКТИВЕН</span>}
                  </div>
                </div>
                {candidate.previewLines.length > 0 && (
                  <p className="lyrics-candidate-preview">
                    {candidate.previewLines.slice(0, 2).map((line, index) => (
                      <span key={`${candidate.id}-preview-${index}`}>{line}</span>
                    ))}
                  </p>
                )}
                {(rejected || review) && candidate.reason && (
                  <p className="lyrics-candidate-reason">
                    {review
                      ? `Требует проверки: ${rejectReasonLabel(candidate.reason)}`
                      : `Причина отклонения: ${rejectReasonLabel(candidate.reason)}`}
                  </p>
                )}
                {manualOnly && candidate.manualLyrics && (
                  <details className="lyrics-candidate-manual">
                    <summary>ПРОСМОТРЕТЬ ТЕКСТ ВРУЧНУЮ</summary>
                    <pre>{candidate.manualLyrics}</pre>
                  </details>
                )}
                <div className="lyrics-candidate-actions">
                  <Button
                    variant={
                      candidate.status === "recommended"
                        ? "primary"
                        : manualOnly
                          ? "ghost"
                          : "secondary"
                    }
                    size="sm"
                    disabled={busy}
                    onClick={() => onSelect(candidate.id)}
                  >
                    {busy
                      ? "ЗАГРУЗКА…"
                      : isActive
                        ? "ИСПОЛЬЗУЕТСЯ"
                        : manualOnly
                          ? "ВЫБРАТЬ ВРУЧНУЮ"
                          : "ВЫБРАТЬ ВАРИАНТ"}
                  </Button>
                </div>
              </div>
            );
          })}
      </div>
      <div className="modal-actions lyrics-candidates-actions">
        <span className="lyrics-candidates-summary">
          {!loading && !error
            ? `Подходящих: ${selectable.length} из ${candidates.length}`
            : ""}
        </span>
        <Button variant="ghost" onClick={onClose}>
          ЗАКРЫТЬ
        </Button>
      </div>
    </Dialog>
  );
}
