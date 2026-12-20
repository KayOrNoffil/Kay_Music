// D8 — Human-readable catalog for the existing KINETIC shot vocabulary.
// Every scene id stays exactly as authored in shot-types.ts; this module only
// adds labels and descriptions for the Creative workspace.

import { SHOT_IDS, type ShotId } from "./shot-types.ts";

export type ShotFamily = "dramatic" | "distributed" | "intimate";

export interface SceneCatalogEntry {
  id: ShotId;
  name: string;
  family: ShotFamily;
  description: string;
}

export const SCENE_CATALOG: readonly SceneCatalogEntry[] = [
  {
    id: "MONOLITH",
    name: "Monolith",
    family: "dramatic",
    description: "Крупная фокусная фраза и медленный долли-наезд камеры.",
  },
  {
    id: "LEDGER",
    name: "Ledger",
    family: "intimate",
    description: "Собранный текстовый блок с лёгким панорамированием.",
  },
  {
    id: "CONVEYOR",
    name: "Conveyor",
    family: "distributed",
    description: "Строка разворачивается по горизонтали, камера следует за фразой.",
  },
  {
    id: "SHAFT",
    name: "Shaft",
    family: "distributed",
    description: "Вертикальная композиция с движением камеры вверх.",
  },
  {
    id: "ORBIT",
    name: "Orbit",
    family: "intimate",
    description: "Компактная группа слов с плавным смещением по дуге.",
  },
  {
    id: "QUOTE",
    name: "Quote",
    family: "intimate",
    description: "Спокойная камерная цитата: камера почти неподвижна.",
  },
  {
    id: "WINDOW_CUT",
    name: "Window Cut",
    family: "dramatic",
    description: "Смещённый кадр с сильным акцентом и наездом камеры.",
  },
  {
    id: "STREAM",
    name: "Stream",
    family: "distributed",
    description: "Поток слов с выраженным направлением и движением камеры.",
  },
  {
    id: "TYPEWRITER",
    name: "Typewriter",
    family: "distributed",
    description: "Последовательная подача строки как печатный набор.",
  },
  {
    id: "ECHO",
    name: "Echo",
    family: "distributed",
    description: "Повторяющиеся слои текста с ощущением глубины.",
  },
  {
    id: "PILLARS",
    name: "Pillars",
    family: "distributed",
    description: "Вертикальные опоры композиции и подъём камеры.",
  },
  {
    id: "BANNERS",
    name: "Banners",
    family: "dramatic",
    description: "Широкие фразы-баннеры с раскрытием кадра.",
  },
  {
    id: "TILT",
    name: "Tilt",
    family: "dramatic",
    description: "Динамичный наклон и следование камеры за фокусом.",
  },
];

const BY_ID = new Map<ShotId, SceneCatalogEntry>(
  SCENE_CATALOG.map((entry) => [entry.id, entry]),
);

export function sceneCatalogEntry(id: ShotId): SceneCatalogEntry {
  return (
    BY_ID.get(id) ??
    SCENE_CATALOG.find((entry) => entry.id === SHOT_IDS[0])!
  );
}

export function sceneIdsCovered(): boolean {
  return SHOT_IDS.every((id) => BY_ID.has(id));
}
