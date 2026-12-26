import type { ReactNode } from "react";
import { Tooltip } from "../components/Tooltip";
import type { ExperienceMode } from "../creative/creative-settings.ts";
import {
  CollapseIcon,
  ExpandIcon,
  KineticIcon,
  LibraryIcon,
  LyricsIcon,
  PlayerIcon,
  PlaylistsIcon,
  SearchIcon,
} from "./icons";

export type ShellNavView =
  | "player"
  | "lyrics"
  | "library"
  | "search"
  | "playlists"
  | "kinetic";

export interface SidebarProps {
  activeView: ShellNavView | "settings";
  collapsed: boolean;
  experienceMode: ExperienceMode;
  onExperienceModeChange: (mode: ExperienceMode) => void;
  onNavigate: (view: ShellNavView) => void;
  onToggleCollapsed: () => void;
}

const NAV_ITEMS: {
  id: ShellNavView;
  label: string;
  icon: ReactNode;
}[] = [
  { id: "player", label: "Плеер", icon: <PlayerIcon /> },
  { id: "library", label: "Библиотека", icon: <LibraryIcon /> },
  { id: "search", label: "Поиск", icon: <SearchIcon /> },
  { id: "playlists", label: "Плейлисты", icon: <PlaylistsIcon /> },
  { id: "lyrics", label: "Текст", icon: <LyricsIcon /> },
  { id: "kinetic", label: "KINETIC", icon: <KineticIcon /> },
];

export function Sidebar({
  activeView,
  collapsed,
  experienceMode,
  onExperienceModeChange,
  onNavigate,
  onToggleCollapsed,
}: SidebarProps) {
  const toggleLabel = collapsed ? "Развернуть меню" : "Свернуть меню";
  const toggleButton = (
    <button
      type="button"
      className="sidebar-item sidebar-collapse"
      onClick={onToggleCollapsed}
      aria-label={toggleLabel}
      aria-expanded={!collapsed}
    >
      {collapsed ? <ExpandIcon /> : <CollapseIcon />}
      <span className="sidebar-label">{toggleLabel}</span>
    </button>
  );

  return (
    <aside className="shell-sidebar" aria-label="Основная навигация">
      <div className="brand sidebar-brand">
        <span className="brand-mark">KAY</span>
        <span className="brand-word">MUSIC</span>
      </div>

      <div
        className="experience-switch"
        role="group"
        aria-label="Режим работы"
      >
        <button
          type="button"
          className={
            experienceMode === "everyday"
              ? "experience-switch-button active"
              : "experience-switch-button"
          }
          aria-pressed={experienceMode === "everyday"}
          aria-label="Everyday — обычные экраны"
          title="EVERYDAY · Плеер, библиотека, плейлисты, текст"
          onClick={() => onExperienceModeChange("everyday")}
        >
          <span className="experience-switch-label">EVERYDAY</span>
          <span className="experience-switch-short" aria-hidden="true">E</span>
        </button>
        <button
          type="button"
          className={
            experienceMode === "creative"
              ? "experience-switch-button active"
              : "experience-switch-button"
          }
          aria-pressed={experienceMode === "creative"}
          aria-label="Creative — KINETIC"
          title="CREATIVE · KINETIC и творческая студия"
          onClick={() => onExperienceModeChange("creative")}
        >
          <span className="experience-switch-label">CREATIVE</span>
          <span className="experience-switch-short" aria-hidden="true">C</span>
        </button>
      </div>

      <nav className="sidebar-nav" aria-label="Разделы">
        {NAV_ITEMS.map((item) => {
          const active = activeView === item.id;
          const button = (
            <button
              key={item.id}
              type="button"
              className={active ? "sidebar-item active" : "sidebar-item"}
              onClick={() => onNavigate(item.id)}
              aria-label={item.label}
              aria-current={active ? "page" : undefined}
            >
              {item.icon}
              <span className="sidebar-label">{item.label}</span>
            </button>
          );
          return collapsed ? (
            <Tooltip key={item.id} content={item.label} side="right">
              {button}
            </Tooltip>
          ) : (
            button
          );
        })}
      </nav>

      <div className="sidebar-footer">
        {collapsed ? (
          <Tooltip content={toggleLabel} side="right">
            {toggleButton}
          </Tooltip>
        ) : (
          toggleButton
        )}
      </div>
    </aside>
  );
}
