import type { ReactNode } from "react";

export interface AppShellProps {
  sidebarCollapsed: boolean;
  sidebar: ReactNode;
  background: ReactNode;
  topbar?: ReactNode;
  player: ReactNode;
  queuePanel: ReactNode;
  overlays?: ReactNode;
  children: ReactNode;
}

/**
 * D5 layout shell. Pure composition: no playback, library or queue logic.
 */
export function AppShell({
  sidebarCollapsed,
  sidebar,
  background,
  topbar,
  player,
  queuePanel,
  overlays,
  children,
}: AppShellProps) {
  return (
    <div
      className="app-shell"
      data-sidebar={sidebarCollapsed ? "collapsed" : "expanded"}
    >
      {sidebar}
      <div className="shell-main">
        {background}
        {topbar}
        <main className="stage shell-content">{children}</main>
      </div>
      {player}
      {queuePanel}
      {overlays}
    </div>
  );
}
