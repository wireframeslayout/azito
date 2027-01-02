import { paths } from '../../paths';
import type { TFunction } from 'i18next';
import type { ServerStatus } from '../../hooks/useServerManagement';
import { hostFeatureSupport, type HostFeature, type HostPlatformInfo } from '@azito/shared';

export type { ServerStatus } from '../../hooks/useServerManagement';

export type ServerSectionId = 'overview' | 'setup' | 'windows' | 'danger';

export interface ServerSection {
  id: ServerSectionId;
  labelKey: string;
  icon: string;
  danger?: boolean;
}

export const SERVER_SECTIONS: ServerSection[] = [
  { id: 'overview', labelKey: 'servers:sections.overview', icon: '▦' },
  { id: 'setup', labelKey: 'servers:sections.setup', icon: '⚙' },
  { id: 'windows', labelKey: 'servers:sections.windows', icon: '❯_' },
  { id: 'danger', labelKey: 'servers:sections.danger', icon: '⚠', danger: true },
];

export const DEFAULT_SECTION: ServerSectionId = 'overview';

export function serverSectionPath(name: string, section: ServerSectionId): string {
  return paths.server(name, section);
}

export interface InstallStatusItem {
  installed: boolean;
  code?: 'installed' | 'missing' | 'check_failed';
  version?: string;
  detail?: string;
  /** The server does not need this component (e.g. tmux on a server whose default mux is misao). */
  optional?: boolean;
  /** misao only: the daemon's release version (`version` is its protocol version). */
  daemonVersion?: string;
  /** misao on an agent server only: this hub carries a misao it can install there. */
  installable?: boolean;
  /** misao on an agent server only: the release this hub would install. */
  bundledVersion?: string;
  /** The release the server's managed layout points at; set even when the daemon cannot be connected to. */
  installedVersion?: string;
  /** misao on an agent server only: the daemon runs another release than the bundled one (it is not switched on its own). */
  updateAvailable?: boolean;
}

export interface HarnessAutoUpdateInfo {
  status: string;
  message?: string;
  at?: string;
}

export interface InstallStatusResponse {
  /** Present for tmux servers; misao servers report `misao` instead. */
  tmux?: InstallStatusItem;
  misao?: InstallStatusItem;
  node: InstallStatusItem;
  aztHarness: InstallStatusItem & { outdated?: boolean; autoUpdate?: HarnessAutoUpdateInfo };
  tailscale?: InstallStatusItem;
  agent?: InstallStatusItem & { versionMatch?: boolean };
  chromium?: InstallStatusItem;
}

export type BrowserSupportState = 'supported' | 'unsupported' | 'unknown';

/** Mirrors the browser launch boundary: a usable host and an installed Chromium runtime are both required. */
export function browserSupportState(server: { type: string }, installStatus?: InstallStatusResponse | null): BrowserSupportState {
  if (server.type === 'ssh') return 'unsupported';
  if (server.type !== 'local' && server.type !== 'agent') return 'unknown';
  const chromium = installStatus?.chromium;
  if (!chromium) return 'unknown';
  if (chromium.code === 'installed') return 'supported';
  if (chromium.code === 'missing') return 'unsupported';
  return 'unknown';
}

const MISAO_DETAIL_KEYS: Record<string, string> = {
  daemon_unreachable: 'overview.misaoUnreachable',
  app_control_blocked: 'overview.misaoBlocked',
  protocol_incompatible: 'overview.misaoIncompatible',
  driver_not_registered: 'overview.misaoDriverNotRegistered',
  not_installed: 'overview.misaoNotInstalled',
};

/** Turns the server's machine-readable misao status into what StepRow prints (protocol label, readable detail). */
export function describeMisaoItem(item: InstallStatusItem, t: TFunction): InstallStatusItem {
  const detailKey = item.detail ? MISAO_DETAIL_KEYS[item.detail] : undefined;
  return {
    ...item,
    version: [item.daemonVersion, item.version ? t('setup.misaoProtocol', { version: item.version }) : undefined]
      .filter((part): part is string => part !== undefined)
      .join(' · ') || undefined,
    detail: detailKey ? t(detailKey) : item.detail,
  };
}

/**
 * The server's problem line. A default misao that is down is worded here from its machine reason (`mux.misao.detail`): the
 * hub's `message` is English, for clients that only print it.
 */
export function serverProblemText(
  server: { defaultMux?: string },
  status: { message?: string; mux?: { misao?: { available: boolean; detail?: string } } } | null | undefined,
  t: TFunction,
): string | undefined {
  const misao = server.defaultMux === 'misao' ? status?.mux?.misao : undefined;
  const key = misao && !misao.available && misao.detail ? MISAO_DETAIL_KEYS[misao.detail] : undefined;
  return key ? `misao: ${t(key)}` : status?.message;
}

export interface SectionSummary {
  text: string;
  textParams?: Record<string, string | number>;
  tone: 'green' | 'dim' | 'orange' | 'red';
}

export function getOverviewSummary(status: ServerStatus | null): SectionSummary {
  if (!status) return { text: 'servers:status.checking', tone: 'dim' };
  if (status.status === 'online') return { text: 'servers:status.online', tone: 'green' };
  if (status.status === 'offline') return { text: 'servers:status.offline', tone: 'dim' };
  return { text: 'servers:status.error', tone: 'orange' };
}

/** The install-status rows that depend on a host feature: they are closed (shown with the reason, no action, not counted) where the feature is. */
export type SetupRowKey = 'tmux' | 'chromium';

const SETUP_ROW_FEATURE: Record<SetupRowKey, HostFeature> = {
  tmux: 'tmux',
  chromium: 'browserRuntime',
};

/** Which Setup rows this host cannot use at all (a Windows agent: no tmux, no sh-script browser runtime). */
export function closedSetupRows(hostProfile: HostPlatformInfo | null | undefined): ReadonlySet<SetupRowKey> {
  const closed = (Object.keys(SETUP_ROW_FEATURE) as SetupRowKey[]).filter((key) => !hostFeatureSupport(hostProfile, SETUP_ROW_FEATURE[key]).available);
  return new Set(closed);
}

export function getSetupSummary(
  installStatus: InstallStatusResponse | null,
  installStatusError: 'offline' | 'failed' | null = null,
  hostProfile?: HostPlatformInfo | null,
): SectionSummary {
  if (!installStatus && installStatusError === 'offline') return { text: 'servers:setup.offline', tone: 'orange' };
  if (!installStatus && installStatusError === 'failed') return { text: 'servers:setup.checkFailed', tone: 'red' };
  if (!installStatus) return { text: 'servers:status.checking', tone: 'dim' };
  const closed = closedSetupRows(hostProfile);
  const items = [
    closed.has('tmux') ? undefined : installStatus.tmux,
    installStatus.misao,
    installStatus.node,
    installStatus.aztHarness,
    installStatus.tailscale,
    installStatus.agent,
    closed.has('chromium') ? undefined : installStatus.chromium,
  ].filter(Boolean);
  const missing = items.filter((i) => !i!.installed && !i!.optional).length;
  if (missing === 0) return { text: 'servers:setup.allInstalled', tone: 'green' };
  return { text: 'servers:setup.missingCount', textParams: { count: missing }, tone: 'orange' };
}

export function getWindowsSummary(sessionCount: number, windowCount: number): SectionSummary {
  return { text: 'servers:windows.windowCountSummary', textParams: { windowCount, sessionCount }, tone: 'dim' };
}
