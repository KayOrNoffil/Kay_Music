import { useEffect, useState, type ReactNode } from "react";
import { Button } from "./components/Button";
import {
  ACCENT_PRESETS,
  normalizeAccentHex,
  resolveAccentColor,
  type AppearanceSettings,
  type DensityName,
  type ThemeName,
} from "./appearance";

export interface SettingsPanelProps {
  appearance: AppearanceSettings;
  onChange: (next: AppearanceSettings) => void;
  onClose: () => void;
  /** Optional source-management sections (VK/SoundCloud connection/import). */
  sources?: ReactNode;
}

const THEME_OPTIONS: { value: ThemeName; title: string; description: string }[] = [
  { value: "dark", title: "Тёмная", description: "Базовый вид KAY" },
  { value: "light", title: "Светлая", description: "Нейтральная светлая тема" },
];

const DENSITY_OPTIONS: { value: DensityName; title: string; description: string }[] = [
  {
    value: "comfortable",
    title: "Comfortable",
    description: "Больше воздуха, комфортные интервалы",
  },
  {
    value: "compact",
    title: "Compact",
    description: "Плотнее список библиотеки",
  },
];

export function SettingsPanel({
  appearance,
  onChange,
  onClose,
  sources,
}: SettingsPanelProps) {
  const activeAccentColor = resolveAccentColor(appearance);
  const [draftColor, setDraftColor] = useState(activeAccentColor);
  const [hexError, setHexError] = useState<string | null>(null);

  useEffect(() => {
    setDraftColor(
      appearance.accent.type === "custom"
        ? appearance.accent.color
        : resolveAccentColor(appearance),
    );
    setHexError(null);
  }, [appearance.accent]);

  const normalizedDraft = normalizeAccentHex(draftColor);
  const customActive = appearance.accent.type === "custom";
  const normalizedDraftLower = (normalizedDraft ?? activeAccentColor).toLowerCase();

  const applyCustomColor = () => {
    if (!normalizedDraft) {
      setHexError("Введите HEX-цвет в формате #RRGGBB");
      return;
    }
    setHexError(null);
    setDraftColor(normalizedDraft);
    onChange({
      ...appearance,
      accent: { type: "custom", color: normalizedDraft },
    });
  };

  const resetToDefaultAccent = () => {
    setHexError(null);
    onChange({
      ...appearance,
      accent: { type: "preset", preset: "kay-purple" },
    });
  };

  return (
    <div className="settings-inner">
      <div className="settings-head">
        <div>
          <p className="eyebrow">НАСТРОЙКИ</p>
          <h2 className="library-title">ВНЕШНИЙ ВИД</h2>
          <p className="settings-subtitle">
            Тема, акцентный цвет и плотность библиотеки. Изменения сохраняются
            автоматически.
          </p>
        </div>
        <Button variant="ghost" className="settings-close" onClick={onClose}>
          ЗАКРЫТЬ
        </Button>
      </div>

      <div className="settings-scroll">
        <section className="settings-group" aria-labelledby="settings-theme-title">
          <div className="settings-group-head">
            <h3 id="settings-theme-title" className="settings-group-title">
              Тема
            </h3>
            <p className="settings-group-copy">Оформление интерфейса KAY.</p>
          </div>
          <div className="settings-options" role="radiogroup" aria-labelledby="settings-theme-title">
            {THEME_OPTIONS.map((option) => {
              const selected = appearance.theme === option.value;
              return (
                <label
                  key={option.value}
                  className={selected ? "settings-option selected" : "settings-option"}
                >
                  <input
                    type="radio"
                    className="settings-radio-input"
                    name="kay-theme"
                    value={option.value}
                    checked={selected}
                    onChange={() =>
                      onChange({ ...appearance, theme: option.value })
                    }
                  />
                  <span className="settings-option-card">
                    <span
                      className={
                        option.value === "dark"
                          ? "settings-theme-preview dark"
                          : "settings-theme-preview light"
                      }
                      aria-hidden="true"
                    >
                      <i />
                      <i />
                    </span>
                    <span className="settings-option-copy">
                      <strong>{option.title}</strong>
                      <small>{option.description}</small>
                    </span>
                    <span className="settings-check" aria-hidden="true">
                      {selected ? "✓" : ""}
                    </span>
                  </span>
                </label>
              );
            })}
          </div>
        </section>

        <section className="settings-group" aria-labelledby="settings-accent-title">
          <div className="settings-group-head">
            <h3 id="settings-accent-title" className="settings-group-title">
              Акцентный цвет
            </h3>
            <p className="settings-group-copy">
              Применяется к кнопкам, выделению и элементам управления. Цвета
              статусов не меняются.
            </p>
          </div>
          <div
            className="settings-presets"
            role="radiogroup"
            aria-labelledby="settings-accent-title"
          >
            {ACCENT_PRESETS.map((preset) => {
              const selected =
                appearance.accent.type === "preset" &&
                appearance.accent.preset === preset.id;
              return (
                <label
                  key={preset.id}
                  className={
                    selected
                      ? "settings-preset-card selected"
                      : "settings-preset-card"
                  }
                >
                  <input
                    type="radio"
                    className="settings-radio-input"
                    name="kay-accent-preset"
                    value={preset.id}
                    checked={selected}
                    onChange={() =>
                      onChange({
                        ...appearance,
                        accent: { type: "preset", preset: preset.id },
                      })
                    }
                  />
                  <span className="settings-preset-inner">
                    <span
                      className="settings-swatch"
                      style={{ background: preset.color }}
                      aria-hidden="true"
                    />
                    <span className="settings-swatch-label">{preset.label}</span>
                    <span className="settings-check" aria-hidden="true">
                      {selected ? "✓" : ""}
                    </span>
                  </span>
                </label>
              );
            })}
          </div>

          <div
            className={
              customActive
                ? "settings-custom active"
                : "settings-custom"
            }
          >
            <div className="settings-custom-head">
              <span
                className="settings-swatch large"
                style={{ background: activeAccentColor }}
                aria-hidden="true"
              />
              <div>
                <strong className="settings-custom-title">Свой цвет</strong>
                <p className="settings-current">
                  Текущий акцент:{" "}
                  <code>{activeAccentColor.toUpperCase()}</code>
                  {customActive ? " · пользовательский" : " · пресет"}
                </p>
              </div>
            </div>

            <div className="settings-custom-controls">
              <label className="settings-color-picker">
                <span className="settings-field-label">Палитра</span>
                <input
                  type="color"
                  value={normalizedDraftLower}
                  aria-label="Выбрать акцентный цвет"
                  onChange={(event) => {
                    setDraftColor(event.target.value.toUpperCase());
                    setHexError(null);
                  }}
                />
              </label>
              <label className="settings-hex-field">
                <span className="settings-field-label">HEX</span>
                <input
                  type="text"
                  value={draftColor}
                  placeholder="#A78BFA"
                  maxLength={7}
                  spellCheck={false}
                  aria-invalid={hexError !== null}
                  aria-describedby={
                    hexError ? "settings-accent-error" : undefined
                  }
                  onChange={(event) => {
                    setDraftColor(event.target.value.toUpperCase());
                    setHexError(null);
                  }}
                  onKeyDown={(event) => {
                    if (event.key === "Enter") {
                      event.preventDefault();
                      applyCustomColor();
                    }
                  }}
                />
              </label>
              <Button
                className="settings-apply"
                onClick={applyCustomColor}
                disabled={normalizedDraft === null}
              >
                ПРИМЕНИТЬ
              </Button>
              <Button
                variant="ghost"
                className="settings-reset-accent"
                onClick={resetToDefaultAccent}
              >
                KAY PURPLE
              </Button>
            </div>
            {hexError && (
              <p
                id="settings-accent-error"
                className="settings-error"
                role="alert"
              >
                {hexError}
              </p>
            )}
          </div>
        </section>

        <section className="settings-group" aria-labelledby="settings-density-title">
          <div className="settings-group-head">
            <h3 id="settings-density-title" className="settings-group-title">
              Плотность библиотеки
            </h3>
            <p className="settings-group-copy">
              Влияет только на список библиотеки. Размер текста не меняется.
            </p>
          </div>
          <div
            className="settings-options"
            role="radiogroup"
            aria-labelledby="settings-density-title"
          >
            {DENSITY_OPTIONS.map((option) => {
              const selected = appearance.density === option.value;
              return (
                <label
                  key={option.value}
                  className={selected ? "settings-option selected" : "settings-option"}
                >
                  <input
                    type="radio"
                    className="settings-radio-input"
                    name="kay-density"
                    value={option.value}
                    checked={selected}
                    onChange={() =>
                      onChange({ ...appearance, density: option.value })
                    }
                  />
                  <span className="settings-option-card">
                    <span className="settings-option-copy">
                      <strong>{option.title}</strong>
                      <small>{option.description}</small>
                    </span>
                    <span className="settings-check" aria-hidden="true">
                      {selected ? "✓" : ""}
                    </span>
                  </span>
                </label>
              );
            })}
          </div>
        </section>

        {sources}
      </div>
    </div>
  );
}
