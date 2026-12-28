// Source management (Settings -> Sources).
// Connection/import state for VK and SoundCloud lives here instead of big
// provider panels on the Library page. Existing provider components and
// commands are reused unchanged.
import { Button } from "./components/Button";
import { VkLibraryPanel } from "./VkLibraryPanel";
import { SoundcloudLibraryPanel } from "./SoundcloudLibraryPanel";
import type { VkImportProgressDto, VkLibraryDocumentDto } from "../player/vk-library";
import {
  vkAuthStateLabel,
  type VkAuthPhase,
} from "../player/vk-auth";
import {
  soundcloudAuthAccountName,
  soundcloudAuthStateLabel,
  type SoundCloudAuthStatusDto,
} from "../player/soundcloud-auth";
import type { SoundCloudProviderStatusDto } from "../player/soundcloud-catalog";
import type { TrackSnapshot } from "../player/queue";

export interface SourcesPanelProps {
  vkDocument: VkLibraryDocumentDto | null;
  vkLoaded: boolean;
  vkImporting: boolean;
  vkEnriching: boolean;
  vkEnrichError: string | null;
  vkProgress: VkImportProgressDto | null;
  vkError: string | null;
  onVkImport: () => void;
  onVkCancel: () => void;
  vkPlaylistsSyncing: boolean;
  vkPlaylistsError: string | null;
  vkAuthPhase: VkAuthPhase;
  vkAuthAccountName: string | null;
  vkAuthError: string | null;
  vkAuthBusy: boolean;
  onVkConnect: () => void;
  onVkCancelConnect: () => void;
  onVkDisconnect: () => void;
  onVkPlaylistsSync: () => void;
  onVkPlaylistsCreate: () => void;
  soundcloudAuth: SoundCloudAuthStatusDto | null;
  soundcloudStatus: SoundCloudProviderStatusDto | null;
  soundcloudAuthError: string | null;
  soundcloudAuthBusy: boolean;
  soundcloudLibraryError: string | null;
  soundcloudLibraryLoading: boolean;
  onSoundcloudConnect: () => void;
  onSoundcloudCancel: () => void;
  onSoundcloudDisconnect: () => void;
  onPlaySoundcloudSnapshots?: (
    snapshots: TrackSnapshot[],
    selectedId: string,
  ) => void;
  onEnqueueSoundcloudTrack?: (snapshot: TrackSnapshot) => void;
}

export function SourcesPanel(props: SourcesPanelProps) {
  const vkConnected = props.vkAuthPhase === "connected";
  const connected = Boolean(props.soundcloudAuth?.connected);
  const accountName = soundcloudAuthAccountName(props.soundcloudAuth);
  const authLabel = props.soundcloudAuth
    ? soundcloudAuthStateLabel(props.soundcloudAuth)
    : "СОСТОЯНИЕ НЕИЗВЕСТНО";

  return (
    <div className="sources-panel" aria-label="Источники музыки">
      <section className="settings-group" aria-labelledby="sources-vk-title">
        <div className="settings-group-head">
          <h3 id="sources-vk-title" className="settings-group-title">
            VK Музыка
          </h3>
          <p className="settings-group-copy">
            Подключение аккаунта VK и импорт личной библиотеки. Треки попадают в
            общую библиотеку KAY и остаются доступными в разделе «Библиотека».
          </p>
        </div>
        <div className="sources-status">
          <span className="sources-status-label">СОСТОЯНИЕ</span>
          <span className="sources-status-value">
            {vkAuthStateLabel(props.vkAuthPhase, props.vkAuthAccountName)}
          </span>
        </div>
        {props.vkAuthError && (
          <div className="library-notice error" role="alert">
            <span>{props.vkAuthError}</span>
          </div>
        )}
        <div className="sources-actions">
          {props.vkAuthPhase === "awaiting_auth" ? (
            <Button
              variant="ghost"
              size="sm"
              disabled={props.vkAuthBusy}
              onClick={props.onVkCancelConnect}
            >
              ОТМЕНА ПОДКЛЮЧЕНИЯ
            </Button>
          ) : props.vkAuthPhase === "connecting" ? (
            <Button variant="ghost" size="sm" disabled>
              {props.vkAuthBusy ? "ПОДКЛЮЧЕНИЕ…" : "ПРОВЕРЯЕМ СЕССИЮ…"}
            </Button>
          ) : vkConnected ? (
            <Button
              variant="ghost"
              size="sm"
              disabled={props.vkAuthBusy}
              onClick={props.onVkDisconnect}
            >
              ОТКЛЮЧИТЬ VK
            </Button>
          ) : (
            <Button
              size="sm"
              disabled={props.vkAuthBusy}
              onClick={props.onVkConnect}
            >
              ПОДКЛЮЧИТЬ VK
            </Button>
          )}
        </div>
        <VkLibraryPanel
          document={props.vkDocument}
          loaded={props.vkLoaded}
          importing={props.vkImporting}
          enriching={props.vkEnriching}
          enrichError={props.vkEnrichError}
          progress={props.vkProgress}
          error={props.vkError}
          connected={vkConnected}
          onImport={props.onVkImport}
          onCancel={props.onVkCancel}
        />
        <div className="sources-actions">
          <Button
            variant="secondary"
            size="sm"
            disabled={props.vkPlaylistsSyncing || !vkConnected}
            onClick={props.onVkPlaylistsSync}
          >
            {props.vkPlaylistsSyncing ? "СИНХРОНИЗАЦИЯ…" : "ОБНОВИТЬ ПЛЕЙЛИСТЫ VK"}
          </Button>
          <Button
            variant="ghost"
            size="sm"
            disabled={!vkConnected}
            onClick={props.onVkPlaylistsCreate}
          >
            СОЗДАТЬ ПЛЕЙЛИСТ VK
          </Button>
        </div>
        {props.vkPlaylistsError && (
          <div className="library-notice error" role="alert">
            <span>{props.vkPlaylistsError}</span>
          </div>
        )}
      </section>

      <section
        className="settings-group"
        aria-labelledby="sources-soundcloud-title"
      >
        <div className="settings-group-head">
          <h3 id="sources-soundcloud-title" className="settings-group-title">
            SoundCloud
          </h3>
          <p className="settings-group-copy">
            Личная библиотека и плейлисты SoundCloud отображаются в общей
            библиотеке и общей коллекции плейлистов KAY. Поиск по каталогу
            SoundCloud находится в разделе «Поиск».
          </p>
        </div>
        <div className="sources-status">
          <span className="sources-status-label">СОСТОЯНИЕ</span>
          <span className="sources-status-value">
            {authLabel}
            {connected && accountName ? ` · ${accountName}` : ""}
          </span>
        </div>
        {props.soundcloudAuthError && (
          <div className="library-notice error" role="alert">
            <span>{props.soundcloudAuthError}</span>
          </div>
        )}
        <div className="sources-actions">
          {props.soundcloudAuth?.pending || props.soundcloudAuthBusy ? (
            <Button
              variant="ghost"
              size="sm"
              onClick={props.onSoundcloudCancel}
            >
              ОТМЕНА ПОДКЛЮЧЕНИЯ
            </Button>
          ) : connected ? (
            <Button
              variant="ghost"
              size="sm"
              onClick={props.onSoundcloudDisconnect}
            >
              ОТКЛЮЧИТЬ SOUNDCLOUD
            </Button>
          ) : (
            <Button size="sm" onClick={props.onSoundcloudConnect}>
              ПОДКЛЮЧИТЬ SOUNDCLOUD
            </Button>
          )}
        </div>
        {props.soundcloudLibraryLoading && (
          <div className="library-notice" role="status">
            <span className="library-spinner" aria-hidden="true" />
            <span>ЗАГРУЖАЕМ БИБЛИОТЕКУ SOUNDCLOUD…</span>
          </div>
        )}
        {props.soundcloudLibraryError && (
          <div className="library-notice error" role="alert">
            <span>{props.soundcloudLibraryError}</span>
          </div>
        )}
        <SoundcloudLibraryPanel
          connected={connected}
          onPlayResults={props.onPlaySoundcloudSnapshots}
          onEnqueueTrack={props.onEnqueueSoundcloudTrack}
        />
      </section>
    </div>
  );
}
