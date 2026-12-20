import { IconButton } from "../components/IconButton";
import { QueueIcon, SettingsIcon } from "./icons";

export interface TopbarProps {
  title: string;
  subtitle?: string | null;
  queueOpen: boolean;
  settingsOpen: boolean;
  onToggleQueue: () => void;
  onToggleSettings: () => void;
}

export function Topbar({
  title,
  subtitle,
  queueOpen,
  settingsOpen,
  onToggleQueue,
  onToggleSettings,
}: TopbarProps) {
  return (
    <header className="shell-topbar">
      <div className="shell-topbar-heading">
        <p className="shell-topbar-eyebrow">KAY MUSIC</p>
        <div className="shell-topbar-titles">
          <h1>{title}</h1>
          {subtitle ? (
            <span className="shell-topbar-subtitle" title={subtitle}>
              {subtitle}
            </span>
          ) : null}
        </div>
      </div>
      <div className="shell-topbar-actions">
        <IconButton
          className={
            queueOpen ? "shell-icon-button active" : "shell-icon-button"
          }
          label={queueOpen ? "Закрыть очередь" : "Открыть очередь"}
          tooltip="ОЧЕРЕДЬ"
          aria-pressed={queueOpen}
          onClick={onToggleQueue}
        >
          <QueueIcon />
        </IconButton>
        <IconButton
          className={
            settingsOpen ? "shell-icon-button active" : "shell-icon-button"
          }
          label="Настройки"
          tooltip="НАСТРОЙКИ"
          aria-pressed={settingsOpen}
          onClick={onToggleSettings}
        >
          <SettingsIcon />
        </IconButton>
      </div>
    </header>
  );
}
