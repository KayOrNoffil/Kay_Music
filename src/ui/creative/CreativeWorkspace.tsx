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
import {
  KINETIC_V2_CAMERAS,
  KINETIC_V2_LAYOUTS,
  KINETIC_V2_TRANSITIONS,
  createDefaultKineticV2Settings,
  type KineticV2Settings,
} from "../../kinetic-v2/kinetic-v2-options.ts";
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

/** Engine names stay recognizable; only ambiguous values need translation. */
const KINETIC_V2_OPTION_LABELS: Record<string, string> = {
  mixed: "Микс · все 22 перехода",
  auto: "Авто",
  classic: "Classic · классическая",
  follow: "Follow · слежение за словами",
  stream: "Stream · потоковый проход",
  tiktok: "TikTok · короткие удары",
  subtle: "Subtle · мягкие движения",
  off: "Выключена",
};

function kineticV2OptionLabel(value: string): string {
  return (
    KINETIC_V2_OPTION_LABELS[value] ?? value.charAt(0).toUpperCase() + value.slice(1)
  );
}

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

  const updateKineticV2 = (patch: Partial<KineticV2Settings>): void => {
    update({ kineticV2: { ...settings.kineticV2, ...patch } });
  };

  const v2Defaults = useMemo(createDefaultKineticV2Settings, []);
  const v2IsDefault =
    settings.kineticV2.transition === v2Defaults.transition &&
    settings.kineticV2.layout === v2Defaults.layout &&
    settings.kineticV2.camera === v2Defaults.camera &&
    Math.abs(settings.kineticV2.chaos - v2Defaults.chaos) < 0.001 &&
    Math.abs(settings.kineticV2.react - v2Defaults.react) < 0.001 &&
    settings.kineticV2.carry === v2Defaults.carry &&
    settings.kineticV2.reduceMotion === v2Defaults.reduceMotion &&
    settings.kineticV2.winterEnabled === v2Defaults.winterEnabled &&
    Math.abs(settings.kineticV2.winterSnowfall - v2Defaults.winterSnowfall) <
      0.001 &&
    Math.abs(
      settings.kineticV2.winterAccumulation - v2Defaults.winterAccumulation,
    ) < 0.001 &&
    Math.abs(
      settings.kineticV2.winterCameraSensitivity -
        v2Defaults.winterCameraSensitivity,
    ) < 0.001 &&
    settings.kineticV2.winterTreeVisible ===
      v2Defaults.winterTreeVisible &&
    Math.abs(settings.kineticV2.winterLighting - v2Defaults.winterLighting) <
      0.001;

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
            <span className="creative-section-note">
              {settings.kineticEngine === "v2" ? "Акцент V2.0" : "Характер сцены"}
            </span>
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
                  title={
                    settings.kineticEngine === "v2"
                      ? `${item.label} — основной акцент для V2.0`
                      : item.description
                  }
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
          <p className="creative-section-copy">
            {settings.kineticEngine === "v2"
              ? "В V2.0 пресет задаёт основной акцент. Фон, композицию и камеры определяют настройки движка ниже."
              : preset.description}
          </p>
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
              ? "V2.0 — 38 композиций, 22 перехода и независимые камеры. Параметры движка ниже, плеер и текст остаются общими с KAY."
              : "V1 — исходный движок KAY. Параметры сцены и света ниже; переключение происходит без перезапуска."}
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
            {settings.kineticEngine === "v1" ? (
              <span
                className="creative-color-dot secondary"
                style={{ background: resolved.secondary }}
                aria-hidden="true"
              />
            ) : null}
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
              {settings.kineticEngine === "v2" ? (
                <small>V2.0 применяет основной цвет как акцент</small>
              ) : null}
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

        {settings.kineticEngine === "v2" ? (
          <section
            className="creative-section"
            aria-labelledby="creative-v2-title"
          >
            <div className="creative-section-head">
              <h3 id="creative-v2-title" className="creative-section-title">
                KINETIC V2.0
              </h3>
              <button
                type="button"
                className="creative-reset-button"
                onClick={() => updateKineticV2(v2Defaults)}
                disabled={v2IsDefault}
              >
                СБРОС
              </button>
            </div>

            <label className="creative-select-field">
              <span>Композиция</span>
              <select
                aria-label="Композиция V2.0"
                value={settings.kineticV2.layout}
                onChange={(event) =>
                  updateKineticV2({
                    layout: event.target.value as KineticV2Settings["layout"],
                  })
                }
              >
                {KINETIC_V2_LAYOUTS.map((value) => (
                  <option key={value} value={value}>
                    {kineticV2OptionLabel(value)}
                  </option>
                ))}
              </select>
            </label>

            <label className="creative-select-field">
              <span>Переход между строками</span>
              <select
                aria-label="Переход между строками V2.0"
                value={settings.kineticV2.transition}
                onChange={(event) =>
                  updateKineticV2({
                    transition:
                      event.target.value as KineticV2Settings["transition"],
                  })
                }
              >
                {KINETIC_V2_TRANSITIONS.map((value) => (
                  <option key={value} value={value}>
                    {kineticV2OptionLabel(value)}
                  </option>
                ))}
              </select>
            </label>

            <label className="creative-select-field">
              <span>Камера</span>
              <select
                aria-label="Камера V2.0"
                value={settings.kineticV2.camera}
                onChange={(event) =>
                  updateKineticV2({
                    camera: event.target.value as KineticV2Settings["camera"],
                  })
                }
              >
                {KINETIC_V2_CAMERAS.map((value) => (
                  <option key={value} value={value}>
                    {kineticV2OptionLabel(value)}
                  </option>
                ))}
              </select>
            </label>

            <label className="creative-slider" htmlFor="creative-v2-chaos">
              <span className="creative-slider-head">
                <span>Хаос композиции</span>
                <strong>{Math.round(settings.kineticV2.chaos * 100)}%</strong>
              </span>
              <input
                id="creative-v2-chaos"
                type="range"
                aria-label="Хаос композиции V2.0"
                min="0"
                max="1"
                step="0.05"
                value={settings.kineticV2.chaos}
                onChange={(event) =>
                  updateKineticV2({ chaos: Number(event.target.value) })
                }
              />
            </label>

            <label className="creative-slider" htmlFor="creative-v2-react">
              <span className="creative-slider-head">
                <span>Реакция на музыку</span>
                <strong>{Math.round(settings.kineticV2.react * 100)}%</strong>
              </span>
              <input
                id="creative-v2-react"
                type="range"
                aria-label="Реакция на музыку V2.0"
                min="0"
                max="2"
                step="0.05"
                value={settings.kineticV2.react}
                onChange={(event) =>
                  updateKineticV2({ react: Number(event.target.value) })
                }
              />
            </label>

            <label className="creative-toggle">
              <input
                type="checkbox"
                aria-label="Переносить слова между строками V2.0"
                checked={settings.kineticV2.carry}
                onChange={(event) =>
                  updateKineticV2({ carry: event.target.checked })
                }
              />
              <span>
                <strong>Переносить слова между строками</strong>
                <small>
                  Оставшееся на экране слово перелетает на новое место, а не
                  появляется заново
                </small>
              </span>
            </label>

            <label className="creative-toggle">
              <input
                type="checkbox"
                aria-label="Уменьшить движение V2.0"
                checked={settings.kineticV2.reduceMotion}
                onChange={(event) =>
                  updateKineticV2({ reduceMotion: event.target.checked })
                }
              />
              <span>
                <strong>Уменьшить движение V2.0</strong>
                <small>
                  {systemReducedMotion
                    ? "Системное reduced motion уже активно"
                    : "Отключает камеры и выбирает спокойные переходы fade/rise/wipe"}
                </small>
              </span>
            </label>

            <p className="creative-section-copy">
              V2.0 не использует сцены, атмосферу и свечение слов V1. Эти
              значения и настройки V1 сохраняются отдельно.
            </p>
          </section>
        ) : null}

        {settings.kineticEngine === "v2" ? (
          <section
            className="creative-section"
            aria-labelledby="creative-winter-title"
          >
            <div className="creative-section-head">
              <h3
                id="creative-winter-title"
                className="creative-section-title"
              >
                Winter Atmosphere
              </h3>
              <span className="creative-section-note">Сезонная сцена</span>
            </div>

            <label className="creative-toggle">
              <input
                type="checkbox"
                aria-label="Enable Winter Atmosphere"
                checked={settings.kineticV2.winterEnabled}
                onChange={(event) =>
                  updateKineticV2({ winterEnabled: event.target.checked })
                }
              />
              <span>
                <strong>Enable Winter Atmosphere</strong>
                <small>
                  Ёлка в глубине сцены, снегопад и снег на буквах. При
                  выключении зимний слой не рисуется вовсе
                </small>
              </span>
            </label>

            <label
              className="creative-slider"
              htmlFor="creative-winter-snowfall"
            >
              <span className="creative-slider-head">
                <span>Интенсивность снегопада</span>
                <strong>
                  {Math.round(settings.kineticV2.winterSnowfall * 100)}%
                </strong>
              </span>
              <input
                id="creative-winter-snowfall"
                type="range"
                aria-label="Snowfall intensity"
                min="0"
                max="1"
                step="0.05"
                value={settings.kineticV2.winterSnowfall}
                onChange={(event) =>
                  updateKineticV2({
                    winterSnowfall: Number(event.target.value),
                  })
                }
              />
            </label>

            <label
              className="creative-slider"
              htmlFor="creative-winter-accumulation"
            >
              <span className="creative-slider-head">
                <span>Накопление снега на буквах</span>
                <strong>
                  {Math.round(settings.kineticV2.winterAccumulation * 100)}%
                </strong>
              </span>
              <input
                id="creative-winter-accumulation"
                type="range"
                aria-label="Snow accumulation intensity"
                min="0"
                max="1"
                step="0.05"
                value={settings.kineticV2.winterAccumulation}
                onChange={(event) =>
                  updateKineticV2({
                    winterAccumulation: Number(event.target.value),
                  })
                }
              />
            </label>

            <label
              className="creative-slider"
              htmlFor="creative-winter-camera"
            >
              <span className="creative-slider-head">
                <span>Реакция снега на камеру</span>
                <strong>
                  {Math.round(
                    settings.kineticV2.winterCameraSensitivity * 100,
                  )}
                  %
                </strong>
              </span>
              <input
                id="creative-winter-camera"
                type="range"
                aria-label="Camera snow reaction sensitivity"
                min="0"
                max="1"
                step="0.05"
                value={settings.kineticV2.winterCameraSensitivity}
                onChange={(event) =>
                  updateKineticV2({
                    winterCameraSensitivity: Number(event.target.value),
                  })
                }
              />
            </label>

            <label className="creative-toggle">
              <input
                type="checkbox"
                aria-label="Christmas tree visibility"
                checked={settings.kineticV2.winterTreeVisible}
                onChange={(event) =>
                  updateKineticV2({ winterTreeVisible: event.target.checked })
                }
              />
              <span>
                <strong>Видимость ёлки</strong>
                <small>
                  Показывать небольшую стилизованную ёлку на заднем плане
                </small>
              </span>
            </label>

            <label
              className="creative-slider"
              htmlFor="creative-winter-lighting"
            >
              <span className="creative-slider-head">
                <span>Зимний свет</span>
                <strong>
                  {Math.round(settings.kineticV2.winterLighting * 100)}%
                </strong>
              </span>
              <input
                id="creative-winter-lighting"
                type="range"
                aria-label="Seasonal lighting intensity"
                min="0"
                max="1"
                step="0.05"
                value={settings.kineticV2.winterLighting}
                onChange={(event) =>
                  updateKineticV2({
                    winterLighting: Number(event.target.value),
                  })
                }
              />
            </label>

            <p className="creative-section-copy">
              Снег живёт в той же сцене, что и буквы: он ложится на их
              верхние края, а движение камеры стряхивает накопления.
            </p>
          </section>
        ) : null}

        {settings.kineticEngine === "v1" ? (
          <>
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
          </>
        ) : null}
      </div>
    </aside>
  );
}
