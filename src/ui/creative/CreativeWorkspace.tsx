// D8 — Creative Studio: compact, collapsible workspace for KINETIC.
// Controls existing KINETIC / theme parameters only; no parallel visual engine.

import { useEffect, useMemo, useState } from "react";
import type { ShotId } from "../../kinetic/shot-types.ts";
import {
  SCENE_CATALOG,
  sceneCatalogEntry,
} from "../../kinetic/scene-catalog.ts";
import { normalizeAccentHex, type ThemeName } from "../appearance.ts";
import { CollapseIcon, StudioIcon } from "../shell/icons.tsx";
import type { AlbumPalette } from "./album-palette.ts";
import {
  CREATIVE_PRESETS,
  CREATIVE_PALETTE_MODES,
  getCreativePreset,
  resolveCreativeVisuals,
  sanitizeCreativeSettings,
  selectCreativePreset,
  type CreativePaletteSource,
  type CreativePaletteMode,
  type KineticEngineId,
  type CreativeSettings,
} from "./creative-settings.ts";

export interface CreativeWorkspaceProps {
  settings: CreativeSettings;
  theme: ThemeName;
  activeScene: ShotId | null;
  systemReducedMotion: boolean;
  albumPalette: AlbumPalette | null;
  onChange: (next: CreativeSettings) => void;
  onSelectScene: (scene: ShotId | null) => void;
  onNextScene: () => void;
  onToggleCollapsed: () => void;
}

const PALETTE_MODE_LABELS: Record<CreativePaletteMode, string> = {
  preset: "Пресет",
  album: "Альбом",
  manual: "Ручной",
};

const SOURCE_LABELS: Record<CreativePaletteSource, string> = {
  preset: "ПРЕСЕТ",
  manual: "РУЧНОЙ ЦВЕТ",
  album: "ЦВЕТ ОБЛОЖКИ",
  fallback: "FALLBACK ПАЛИТРЫ",
  pinned: "ЦВЕТ ЗАКРЕПЛЁН",
};

const KINETIC_ENGINE_LABELS: Record<KineticEngineId, string> = {
  v1: "V1 · CLASSIC",
  v2: "V2.0 · REFERENCE",
};

export function CreativeWorkspace({
  settings,
  theme,
  activeScene,
  systemReducedMotion,
  albumPalette,
  onChange,
  onSelectScene,
  onNextScene,
  onToggleCollapsed,
}: CreativeWorkspaceProps) {
  const [manualDraft, setManualDraft] = useState(settings.manualColor);
  const [hexError, setHexError] = useState<string | null>(null);

  useEffect(() => {
    setManualDraft(settings.manualColor);
    setHexError(null);
  }, [settings.manualColor]);

  const resolved = useMemo(
    () => resolveCreativeVisuals(settings, theme, albumPalette),
    [settings, theme, albumPalette],
  );
  const preset = getCreativePreset(settings.preset);
  const normalizedDraft = normalizeAccentHex(manualDraft);
  const effectiveScene = settings.scenePin ?? activeScene;
  const effectiveSceneEntry = effectiveScene
    ? sceneCatalogEntry(effectiveScene)
    : null;

  const update = (patch: Partial<CreativeSettings>): void => {
    onChange(sanitizeCreativeSettings({ ...settings, ...patch }));
  };

  const applyManualColor = (): void => {
    if (!normalizedDraft) {
      setHexError("Введите HEX-цвет в формате #RRGGBB");
      return;
    }
    setHexError(null);
    setManualDraft(normalizedDraft);
    update({
      palette: "manual",
      manualColor: normalizedDraft,
      pinnedColor: null,
    });
  };

  if (settings.workspaceCollapsed) {
    return (
      <aside className="creative-workspace collapsed" aria-label="Творческая студия">
        <button
          type="button"
          className="creative-workspace-rail"
          onClick={onToggleCollapsed}
          aria-label="Открыть творческую студию"
          aria-expanded={false}
          title="Открыть CREATIVE STUDIO"
        >
          <StudioIcon />
          <span>СТУДИЯ</span>
        </button>
      </aside>
    );
  }

  return (
    <aside className="creative-workspace" aria-label="Творческая студия">
      <header className="creative-workspace-head">
        <div>
          <p className="eyebrow">KINETIC · CREATIVE</p>
          <h2 className="creative-workspace-title">ТВОРЧЕСКАЯ СТУДИЯ</h2>
          <p className="creative-workspace-subtitle">
            {preset.label} · {SOURCE_LABELS[resolved.source].toLowerCase()}
          </p>
        </div>
        <button
          type="button"
          className="creative-workspace-collapse"
          onClick={onToggleCollapsed}
          aria-label="Свернуть творческую студию"
          aria-expanded={true}
          title="Свернуть студию"
        >
          <CollapseIcon />
        </button>
      </header>

      <div
        className="creative-workspace-scroll"
        tabIndex={0}
        aria-label="Параметры творческой студии"
      >
        <section
          className="creative-section"
          aria-labelledby="creative-presets-title"
        >
          <div className="creative-section-head">
            <h3 id="creative-presets-title" className="creative-section-title">
              Пресеты
            </h3>
            <span className="creative-section-note">Характер сцены</span>
          </div>
          <div className="creative-preset-grid" role="group" aria-label="Творческие пресеты">
            {CREATIVE_PRESETS.map((item) => {
              const selected = settings.preset === item.id;
              const swatch =
                theme === "light" && item.lightColor
                  ? item.lightColor
                  : item.color;
              return (
                <button
                  key={item.id}
                  type="button"
                  className={
                    selected
                      ? "creative-preset-card selected"
                      : "creative-preset-card"
                  }
                  aria-pressed={selected}
                  title={item.description}
                  onClick={() => onChange(selectCreativePreset(settings, item.id))}
                >
                  <span
                    className="creative-preset-swatch"
                    style={{
                      background:
                        item.id === "album-colors"
                          ? `linear-gradient(135deg, ${swatch}, ${resolved.primary})`
                          : swatch,
                    }}
                    aria-hidden="true"
                  />
                  <span className="creative-preset-name">{item.label}</span>
                </button>
              );
            })}
          </div>
          <p className="creative-section-copy">{preset.description}</p>
        </section>

        <section
          className="creative-section"
          aria-labelledby="creative-engine-title"
        >
          <div className="creative-section-head">
            <h3 id="creative-engine-title" className="creative-section-title">
              Движок
            </h3>
            <span className="creative-section-note">KINETIC</span>
          </div>

          <div
            className="creative-palette-modes"
            role="group"
            aria-label="Движок KINETIC"
          >
            {(["v1", "v2"] as const).map((engine) => {
              const selected = settings.kineticEngine === engine;
              return (
                <button
                  key={engine}
                  type="button"
                  className={
                    selected
                      ? "creative-palette-mode active"
                      : "creative-palette-mode"
                  }
                  aria-pressed={selected}
                  onClick={() => update({ kineticEngine: engine })}
                >
                  {KINETIC_ENGINE_LABELS[engine]}
                </button>
              );
            })}
          </div>

          <p className="creative-section-copy">
            {settings.kineticEngine === "v2"
              ? "V2.0 — 38 композиций, 22 перехода и независимые камеры из эталонного движка. Плеер и текст остаются общими с KAY."
              : "V1 — исходный движок KAY. Доступен без перезапуска и без изменения воспроизведения."}
          </p>
        </section>

        <section
          className="creative-section"
          aria-labelledby="creative-palette-title"
        >
          <div className="creative-section-head">
            <h3 id="creative-palette-title" className="creative-section-title">
              Палитра
            </h3>
            <span className="creative-source-badge">
              {SOURCE_LABELS[resolved.source]}
            </span>
          </div>

          <div className="creative-palette-modes" role="group" aria-label="Источник палитры">
            {CREATIVE_PALETTE_MODES.map((mode) => {
              const selected = settings.palette === mode;
              return (
                <button
                  key={mode}
                  type="button"
                  className={
                    selected
                      ? "creative-palette-mode active"
                      : "creative-palette-mode"
                  }
                  aria-pressed={selected}
                  onClick={() => update({ palette: mode })}
                >
                  {PALETTE_MODE_LABELS[mode]}
                </button>
              );
            })}
          </div>

          <div className="creative-color-readout">
            <span
              className="creative-color-dot"
              style={{ background: resolved.primary }}
              aria-hidden="true"
            />
            <span
              className="creative-color-dot secondary"
              style={{ background: resolved.secondary }}
              aria-hidden="true"
            />
            <div className="creative-color-values">
              <code>{resolved.primary.toUpperCase()}</code>
              <small>
                {settings.palette === "album" && !albumPalette
                  ? "Обложка недоступна — используется fallback"
                  : settings.palette === "album" &&
                      albumPalette?.source === "fallback"
                    ? "Цвет обложки недоступен — детерминированный fallback"
                    : settings.palette === "album"
                      ? "Цвета взяты из обложки текущего альбома"
                      : settings.pinnedColor
                        ? "Палитра закреплена и не следует за треком"
                        : "Палитра следует выбранному источнику"}
              </small>
            </div>
          </div>

          <div className="creative-manual-row">
            <label className="creative-color-picker" title="Выбрать цвет">
              <span className="kay-visually-hidden">Выбрать цвет палитры</span>
              <input
                type="color"
                aria-label="Выбрать цвет палитры"
                value={(normalizedDraft ?? resolved.primary).toLowerCase()}
                onChange={(event) => {
                  setManualDraft(event.target.value.toUpperCase());
                  setHexError(null);
                }}
              />
            </label>
            <label className="creative-hex-field">
              <span className="kay-visually-hidden">HEX цвет палитры</span>
              <input
                type="text"
                aria-label="HEX цвет палитры"
                value={manualDraft}
                placeholder="#A78BFA"
                maxLength={7}
                spellCheck={false}
                aria-invalid={hexError !== null}
                onChange={(event) => {
                  setManualDraft(event.target.value.toUpperCase());
                  setHexError(null);
                }}
                onKeyDown={(event) => {
                  if (event.key === "Enter") {
                    event.preventDefault();
                    applyManualColor();
                  }
                }}
              />
            </label>
            <button
              type="button"
              className="creative-action-button"
              onClick={applyManualColor}
              disabled={normalizedDraft === null}
            >
              ПРИМЕНИТЬ
            </button>
          </div>
          {hexError && (
            <p className="creative-error" role="alert">
              {hexError}
            </p>
          )}

          <button
            type="button"
            className={
              settings.pinnedColor
                ? "creative-pin-button active"
                : "creative-pin-button"
            }
            aria-pressed={settings.pinnedColor !== null}
            onClick={() =>
              update({
                pinnedColor: settings.pinnedColor ? null : resolved.primary,
              })
            }
          >
            {settings.pinnedColor
              ? `ОТКРЕПИТЬ ${settings.pinnedColor.toUpperCase()}`
              : "ЗАКРЕПИТЬ ТЕКУЩИЙ ЦВЕТ"}
          </button>
        </section>

        <section
          className="creative-section"
          aria-labelledby="creative-scenes-title"
        >
          <div className="creative-section-head">
            <h3 id="creative-scenes-title" className="creative-section-title">
              Сцена
            </h3>
            <div className="creative-scene-actions">
              <button
                type="button"
                className={
                  settings.scenePin === null
                    ? "creative-mini-button active"
                    : "creative-mini-button"
                }
                aria-pressed={settings.scenePin === null}
                onClick={() => onSelectScene(null)}
              >
                АВТО
              </button>
              <button
                type="button"
                className="creative-mini-button"
                onClick={onNextScene}
              >
                СЛЕДУЮЩАЯ
              </button>
            </div>
          </div>

          <div className="creative-scene-active" aria-live="polite">
            <div className="creative-scene-active-head">
              <strong>
                {effectiveSceneEntry
                  ? effectiveSceneEntry.name
                  : "Ожидание строки"}
              </strong>
              <span>
                {effectiveScene ? (settings.scenePin ? "ЗАКРЕПЛЕНА" : "АВТО") : "AUTO"}
              </span>
            </div>
            <p>
              {effectiveSceneEntry
                ? effectiveSceneEntry.description
                : "Сцена появится, когда в треке будет активная строка."}
            </p>
          </div>

          <div className="creative-scene-grid" role="group" aria-label="Сцены KINETIC">
            {SCENE_CATALOG.map((entry) => {
              const selected = effectiveScene === entry.id;
              return (
                <button
                  key={entry.id}
                  type="button"
                  className={
                    selected
                      ? "creative-scene-button selected"
                      : "creative-scene-button"
                  }
                  aria-pressed={selected}
                  title={entry.description}
                  onClick={() => onSelectScene(entry.id)}
                >
                  <span>{entry.name}</span>
                  <small>{entry.family}</small>
                </button>
              );
            })}
          </div>
        </section>

        <section
          className="creative-section"
          aria-labelledby="creative-atmosphere-title"
        >
          <div className="creative-section-head">
            <h3 id="creative-atmosphere-title" className="creative-section-title">
              Свет и атмосфера
            </h3>
            <button
              type="button"
              className="creative-reset-button"
              onClick={() => update({ atmosphere: 1, wordGlow: 1 })}
              disabled={
                Math.abs(settings.atmosphere - 1) < 0.001 &&
                Math.abs(settings.wordGlow - 1) < 0.001
              }
            >
              СБРОС
            </button>
          </div>

          <label className="creative-slider" htmlFor="creative-atmosphere">
            <span className="creative-slider-head">
              <span>Атмосфера и свет</span>
              <strong>{Math.round(settings.atmosphere * 100)}%</strong>
            </span>
            <input
              id="creative-atmosphere"
              type="range"
              aria-label="Атмосфера и свет"
              min="0.4"
              max="1.6"
              step="0.05"
              value={settings.atmosphere}
              onChange={(event) =>
                update({ atmosphere: Number(event.target.value) })
              }
            />
          </label>

          <label className="creative-slider" htmlFor="creative-word-glow">
            <span className="creative-slider-head">
              <span>Свечение активного слова</span>
              <strong>{Math.round(settings.wordGlow * 100)}%</strong>
            </span>
            <input
              id="creative-word-glow"
              type="range"
              aria-label="Свечение активного слова"
              min="0"
              max="2"
              step="0.05"
              value={settings.wordGlow}
              onChange={(event) =>
                update({ wordGlow: Number(event.target.value) })
              }
            />
          </label>

          <label className="creative-toggle">
            <input
              type="checkbox"
              aria-label="Уменьшить движение"
              checked={settings.reduceMotion}
              onChange={(event) =>
                update({ reduceMotion: event.target.checked })
              }
            />
            <span>
              <strong>Уменьшить движение</strong>
              <small>
                {systemReducedMotion
                  ? "Системное reduced motion уже активно"
                  : "Отключает дрейф камеры и переходы сцен"}
              </small>
            </span>
          </label>
        </section>
      </div>
    </aside>
  );
}
