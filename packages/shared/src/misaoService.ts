/** State of the `azito-misao` service (systemd user unit / launchd agent / Task Scheduler task) as its manager reports it. */
export type MisaoServiceState = 'active' | 'inactive' | 'failed' | 'unknown';

/** Why this hub cannot install or update misao itself. */
export type MisaoUnmanagedReason =
  /** A source checkout (`npm run dev`): it connects to MISAO_SOCKET / the default socket and never installs a service. */
  | 'source_install'
  /** A release without a bundled misao. */
  | 'no_bundled_misao'
  /** A host without systemd, launchd or the Task Scheduler. */
  | 'unsupported_platform'
  /** The install prefix cannot host the daemon's socket (the path is too long for a unix socket). */
  | 'invalid_prefix';

/** How the hub's `.env` points MISAO_SOCKET relative to the managed socket. */
export type MisaoSocketSetting = 'unset' | 'managed' | 'custom';

/** The daemon as the hub (or the CLI) sees it right now. */
export interface MisaoDaemonInfo {
  reachable: boolean;
  /** The daemon's release version (`server.info` `version`); absent from a daemon that predates the field. */
  version?: string;
  protocolVersion?: string;
  /** Why it is not usable: `daemon_unreachable`, `protocol_incompatible`, or an error message. */
  detail?: string;
}

/** What `GET /api/system/misao` reports: the managed misao service, the bundled release and the running daemon. */
export interface MisaoServiceStatus {
  /** True when this hub can install and update the service (a release with a bundled misao on systemd / launchd / the Task Scheduler). */
  managed: boolean;
  unmanagedReason?: MisaoUnmanagedReason;
  /** The concrete error behind `unmanagedReason` when there is one (`invalid_prefix`). */
  unmanagedDetail?: string;
  serviceManager?: 'systemd' | 'launchd' | 'taskscheduler';
  /** The unit / plist exists (Windows: the task belongs to this hub). */
  serviceInstalled: boolean;
  /** Windows task ownership; absent on other platforms. */
  windowsTaskOwner?: 'none' | 'hub' | 'other' | 'unknown';
  /** Whether another installation's Windows task is currently running. */
  windowsTaskRunning?: boolean;
  /**
   * systemd / launchd: the registered unit / plist is not this install's, so it is left alone. `registered`: the folder it
   * points at; absent when that cannot be read from it.
   */
  otherInstall?: { registered?: string; own: string };
  serviceState?: MisaoServiceState;
  /**
   * launchd only: the domain the job is loaded into. `gui` = the logged-in screen session, `user` = the background
   * domain a Mac uses when nobody is logged in on the screen (installed over SSH). Absent when the job is not loaded.
   */
  serviceDomain?: 'gui' | 'user';
  /** launchd only: the job is loaded into BOTH domains (two copies). start / restart / update refuse until one is booted out. */
  serviceDuplicateLoad?: boolean;
  /** The misao release bundled with this hub. */
  bundledVersion?: string;
  /** The version `misao/current` points at (Windows: the version in the `current` file); absent when nothing is installed. */
  installedVersion?: string;
  daemon: MisaoDaemonInfo;
  /** The socket the managed service listens on. */
  socketPath?: string;
  socketSetting: MisaoSocketSetting;
  /** The managed service is installed and the hub's `.env` names its socket, but this hub process still uses another one. */
  needsHubRestart: boolean;
  /** The running daemon is not the bundled release (older, newer or incompatible): an explicit update would switch it. */
  updateAvailable: boolean;
}
