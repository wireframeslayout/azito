import { BrowserSession, type BrowserSessionOptions } from './BrowserSession';
import type { BrowserPage } from './BrowserPage';
import type { SqliteBrowserSnapshotRepository, BrowserTabSnapshot } from './SqliteBrowserSnapshotRepository';
import type { SqliteBrowserGroupRepository } from './SqliteBrowserGroupRepository';

const IDLE_TIMEOUT_MS = 15 * 60 * 1000;
const MAX_RESTORE_NAVIGATIONS = 3;

export type { BrowserTabSnapshot };

export type RestoreTabState = 'pending' | 'navigating' | 'done';

interface RestoreTab {
  url: string | null;
  state: RestoreTabState;
  userNavigated: boolean;
}

interface RestorePlan {
  key: string;
  serverName: string;
  groupId: string;
  tabs: Map<string, RestoreTab>;
  tabCreations: Map<string, Promise<void>>;
  creating: boolean;
  creationDone: Promise<void>;
  cancelled: boolean;
  fromSnapshot: boolean;
}

/** What a connection asks of a group's restore (see BrowserSessionManager.restoreGroupIfEmpty). */
export interface GroupRestoreHandle {
  /** The group had saved tabs to restore. */
  readonly fromSnapshot: boolean;
  /** tabId is in the restore table (false once the tab was closed). */
  hasTab(tabId: string): boolean;
  /** Resolves once tabId's page is created (or its creation attempt ended); never waits for navigation. */
  waitForTab(tabId: string): Promise<void>;
  /** Resolves once every saved tab has had its creation attempt. */
  waitForCreation(): Promise<void>;
}

function snapshotKey(serverName: string, groupId: string): string {
  return `${serverName}/${groupId}`;
}

function isBlankPageUrl(url: string | null | undefined): boolean {
  return url == null || url === '' || url === 'about:blank';
}

export class BrowserSessionManager {
  private sessions = new Map<string, BrowserSession>();
  private pending = new Map<string, Promise<BrowserSession>>();
  private idleTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private snapshots = new Map<string, BrowserTabSnapshot[]>();
  private restores = new Map<string, RestorePlan>();
  private activeRestoreNavigations = 0;
  private restoreNavigationQueue: Array<() => void> = [];

  constructor(
    private defaultProfileBaseDir: string,
    private snapshotRepo?: SqliteBrowserSnapshotRepository,
    // Optional: the agent process (agent/main.ts) constructs this class
    // with no browser-group ownership concept at all — ownership tracking
    // is a hub-only concern (Issue #28 Phase E). Same optionality pattern
    // as `snapshotRepo` above.
    private browserGroupRepo?: SqliteBrowserGroupRepository,
  ) {}

  async getOrCreate(serverName: string, opts?: Partial<BrowserSessionOptions>): Promise<BrowserSession> {
    const existing = this.sessions.get(serverName);
    if (existing?.running) return existing;

    const inflight = this.pending.get(serverName);
    if (inflight) return inflight;

    const promise = this.launch(serverName, opts);
    this.pending.set(serverName, promise);

    try {
      return await promise;
    } finally {
      this.pending.delete(serverName);
    }
  }

  private async launch(serverName: string, opts?: Partial<BrowserSessionOptions>): Promise<BrowserSession> {
    const profileDir = `${this.defaultProfileBaseDir}/${serverName}`;
    const session = new BrowserSession({
      profileDir,
      headful: process.env.HEADFUL === '1',
      hubOrigin: opts?.hubOrigin,
    });

    await session.start();
    this.sessions.set(serverName, session);
    this.clearIdleTimer(serverName);

    // Keep the snapshot store in sync with the group's live tab list for as
    // long as it has tabs. Deliberately skipped when the list goes empty
    // (e.g. the sweeper just closed every tab in the group on TTL expiry) —
    // that would overwrite the very snapshot restoration is meant to read
    // back from. The snapshot is only cleared explicitly, by closeGroup()
    // below (an intentional close, not an expiry).
    session.onGroupTabsChanged((groupId) => {
      this.refreshGroupSnapshot(session, serverName, groupId);
    });

    return session;
  }

  private refreshGroupSnapshot(session: BrowserSession, serverName: string, groupId: string): void {
    const key = snapshotKey(serverName, groupId);
    const plan = this.restores.get(key);
    // While a restore is still creating its tabs, live tabs are only part of the saved list.
    if (plan?.creating) return;
    const tabs = session.listGroupTabs(groupId);
    if (tabs.length === 0) {
      // Issue #28 review fix 4: a group whose tabs just dropped to zero
      // through BrowserSession's OWN idle-TTL sweeper (sweepIdleGroups —
      // a non-forced close BrowserSessionManager.closeGroup() never sees,
      // so its own `browserGroupRepo.remove()` call never runs for this
      // path) still owes this hub's ownership row a cleanup — otherwise a
      // `browser_groups` row for a group nothing references anymore
      // lingers until the whole session eventually stops. Deliberately
      // does NOT touch `this.snapshots`/`snapshotRepo` here (see the
      // comment above this block) — snapshot retention and ownership
      // tracking are separate concerns; restoration must keep working
      // even after ownership is cleared.
      this.browserGroupRepo?.remove(serverName, groupId);
      return;
    }
    const saved = this.applyRestoreUrls(tabs, plan ?? null);
    this.snapshots.set(key, saved);
    this.snapshotRepo?.saveGroup(serverName, groupId, saved);
  }

  // Saved URLs stay in the snapshot while their restore is pending or navigating,
  // and when the restored navigation finished (a failed one keeps its URL to retry).
  private applyRestoreUrls(tabs: BrowserTabSnapshot[], plan: RestorePlan | null): BrowserTabSnapshot[] {
    return tabs.map(({ tabId, url }) => {
      const entry = plan?.tabs.get(tabId);
      if (entry && !entry.userNavigated && entry.url) return { tabId, url: entry.url };
      return { tabId, url };
    });
  }

  /** Records a keepalive receipt for the given groups of a running session (no-op if none). */
  keepalive(serverName: string, groups: string[]): void {
    const session = this.sessions.get(serverName);
    if (!session) return;
    for (const groupId of groups) session.keepaliveGroup(groupId);
  }

  /**
   * Explicit group close (e.g. a workspace browser tab was closed by the
   * user). Forced: the WS disconnect and this REST call race independently
   * from the frontend, so a positive clientCount here doesn't mean a live
   * reconnect — it must close every tab in the group regardless.
   */
  async closeGroup(serverName: string, groupId: string): Promise<void> {
    const key = snapshotKey(serverName, groupId);
    const plan = this.restores.get(key);
    if (plan) plan.cancelled = true;
    this.restores.delete(key);
    this.snapshots.delete(key);
    this.snapshotRepo?.deleteGroup(serverName, groupId);
    const session = this.sessions.get(serverName);
    if (!session) return;
    await session.closeGroup(groupId, { force: true });
    // The group just closed may have been the session's last one; re-check
    // whether the whole session is now idle.
    this.checkIdle(serverName);
  }

  getSnapshot(serverName: string, groupId: string): BrowserTabSnapshot[] | undefined {
    return this.snapshots.get(snapshotKey(serverName, groupId));
  }

  /**
   * Starts restoring a group's saved tabs when it has no live tabs (e.g. after
   * a hub restart or TTL expiry), or joins the restore already running.
   * Every saved tab is created at once (about:blank) in snapshot order; each
   * navigation runs on its own afterwards (at most MAX_RESTORE_NAVIGATIONS at
   * a time). Callers await only creation (GroupRestoreHandle), never navigation.
   */
  restoreGroupIfEmpty(session: BrowserSession, serverName: string, groupId: string): GroupRestoreHandle {
    const key = snapshotKey(serverName, groupId);
    const existing = this.restores.get(key);
    if (existing?.creating) return this.restoreHandle(existing);
    if (session.listGroupTabs(groupId).length > 0) return this.restoreHandle(existing ?? null);
    const snapshot = this.loadSnapshot(serverName, groupId);
    if (!snapshot) return this.restoreHandle(existing ?? null);
    return this.restoreHandle(this.startRestore(session, serverName, groupId, snapshot));
  }

  private restoreHandle(plan: RestorePlan | null): GroupRestoreHandle {
    const isCurrent = (): boolean => plan !== null && !plan.cancelled && this.restores.get(plan.key) === plan;
    return {
      get fromSnapshot(): boolean { return isCurrent(); },
      hasTab: (tabId: string): boolean => isCurrent() && plan!.tabs.has(tabId),
      waitForTab: (tabId: string): Promise<void> => (plan?.tabCreations.get(tabId) ?? Promise.resolve()),
      waitForCreation: (): Promise<void> => (plan?.creationDone ?? Promise.resolve()),
    };
  }

  private startRestore(
    session: BrowserSession,
    serverName: string,
    groupId: string,
    snapshot: BrowserTabSnapshot[],
  ): RestorePlan {
    const key = snapshotKey(serverName, groupId);
    const prior = this.restores.get(key);
    if (prior) prior.cancelled = true;
    const plan: RestorePlan = {
      key,
      serverName,
      groupId,
      tabs: new Map(snapshot.map(({ tabId, url }) => [tabId, { url, state: 'pending' as const, userNavigated: false }])),
      tabCreations: new Map(),
      creating: true,
      creationDone: Promise.resolve(),
      cancelled: false,
      fromSnapshot: true,
    };
    this.restores.set(key, plan);
    const creations: Promise<void>[] = [];
    for (const { tabId } of snapshot) {
      const creation = this.createRestoreTab(session, plan, tabId);
      plan.tabCreations.set(tabId, creation);
      creations.push(creation);
    }
    plan.creationDone = Promise.all(creations).then(() => {
      plan.creating = false;
      if (this.isPlanCurrent(plan)) this.refreshGroupSnapshot(session, serverName, groupId);
    });
    return plan;
  }

  private isPlanCurrent(plan: RestorePlan): boolean {
    return !plan.cancelled && this.restores.get(plan.key) === plan;
  }

  private createRestoreTab(session: BrowserSession, plan: RestorePlan, tabId: string): Promise<void> {
    let creation: Promise<BrowserPage>;
    try {
      creation = session.getOrCreatePage(plan.groupId, tabId);
    } catch {
      return Promise.resolve();
    }
    return creation.then(async (page) => {
      if (!this.isPlanCurrent(plan) || !plan.tabs.has(tabId)) {
        // Closed before it appeared (or its group went away): never show it.
        if (session.getPage(plan.groupId, tabId) === page) {
          await session.closePage(plan.groupId, tabId).catch(() => {});
        }
        return;
      }
      const entry = plan.tabs.get(tabId);
      if (!entry?.url) {
        if (entry) entry.state = 'done';
        return;
      }
      void this.navigateRestoredTab(session, plan, tabId, page);
    }, () => {});
  }

  private async navigateRestoredTab(
    session: BrowserSession,
    plan: RestorePlan,
    tabId: string,
    page: BrowserPage,
  ): Promise<void> {
    const initial = plan.tabs.get(tabId);
    if (!initial || initial.state !== 'pending' || !initial.url) return;
    await this.acquireRestoreNavigationSlot();
    try {
      const entry = plan.tabs.get(tabId);
      // Right before navigating: the tab is still pending (not navigated by the
      // user, not closed), still holds the page it was created with, and is blank.
      if (!this.isPlanCurrent(plan) || !entry || entry.state !== 'pending' || !entry.url) return;
      if (session.getPage(plan.groupId, tabId) !== page) return;
      if (!isBlankPageUrl(page.lastUrl)) {
        entry.state = 'done';
        return;
      }
      entry.state = 'navigating';
      await page.dispatchInput({ type: 'navigate', url: entry.url }).catch(() => {});
      const after = plan.tabs.get(tabId);
      if (after && after.state === 'navigating') after.state = 'done';
    } finally {
      this.releaseRestoreNavigationSlot();
    }
  }

  private acquireRestoreNavigationSlot(): Promise<void> {
    if (this.activeRestoreNavigations < MAX_RESTORE_NAVIGATIONS) {
      this.activeRestoreNavigations++;
      return Promise.resolve();
    }
    return new Promise((resolve) => {
      this.restoreNavigationQueue.push(() => {
        this.activeRestoreNavigations++;
        resolve();
      });
    });
  }

  private releaseRestoreNavigationSlot(): void {
    this.activeRestoreNavigations = Math.max(0, this.activeRestoreNavigations - 1);
    this.restoreNavigationQueue.shift()?.();
  }

  /** A user navigated the tab: pending or running restore navigation yields to it. */
  noteUserNavigation(serverName: string, groupId: string, tabId: string): void {
    const entry = this.restores.get(snapshotKey(serverName, groupId))?.tabs.get(tabId);
    if (!entry) return;
    entry.userNavigated = true;
    entry.state = 'done';
  }

  /** A tab was closed: it leaves the restore table and the snapshot, and is never restored again. */
  noteTabClosed(serverName: string, groupId: string, tabId: string): void {
    const key = snapshotKey(serverName, groupId);
    this.restores.get(key)?.tabs.delete(tabId);
    this.removeTabFromSnapshot(serverName, groupId, tabId);
  }

  private removeTabFromSnapshot(serverName: string, groupId: string, tabId: string): void {
    const key = snapshotKey(serverName, groupId);
    let snapshot = this.snapshots.get(key);
    if (!snapshot) {
      const fromDb = this.snapshotRepo?.loadGroup(serverName, groupId);
      if (!fromDb || fromDb.length === 0) return;
      snapshot = fromDb;
    }
    const remaining = snapshot.filter((tab) => tab.tabId !== tabId);
    if (remaining.length === snapshot.length) return;
    if (remaining.length > 0) {
      this.snapshots.set(key, remaining);
      this.snapshotRepo?.saveGroup(serverName, groupId, remaining);
    } else {
      this.snapshots.delete(key);
      this.snapshotRepo?.deleteGroup(serverName, groupId);
    }
  }

  private loadSnapshot(serverName: string, groupId: string): BrowserTabSnapshot[] | null {
    const key = snapshotKey(serverName, groupId);
    const stored = this.snapshots.get(key);
    if (stored && stored.length > 0) return stored;
    const fromDb = this.snapshotRepo?.loadGroup(serverName, groupId);
    if (fromDb && fromDb.length > 0) {
      this.snapshots.set(key, fromDb);
      return fromDb;
    }
    return null;
  }

  async stop(serverName: string): Promise<void> {
    this.clearIdleTimer(serverName);
    for (const [key, plan] of this.restores) {
      if (plan.serverName !== serverName) continue;
      plan.cancelled = true;
      this.restores.delete(key);
    }
    const session = this.sessions.get(serverName);
    if (session) {
      await session.stop();
      this.sessions.delete(serverName);
    }
    // Issue #28 review fix 4: a whole-session stop (explicit `POST
    // /api/browser/stop` or the idle session timeout below) destroys every
    // group that session held, so every `browser_groups` ownership row
    // scoped to this server is stale the instant this completes. Always
    // run — not just when `session` was found above — so a `stop()` call
    // that races after the session already tore itself down still clears
    // any row a slower-to-land `open` left behind.
    this.browserGroupRepo?.removeAllForServer(serverName);
  }

  getStatus(serverName: string): { running: boolean; clientCount: number; pages: { id: string; group: string; clientCount: number; url: string | null }[] } {
    const session = this.sessions.get(serverName);
    return {
      running: session?.running ?? false,
      clientCount: session?.totalClientCount ?? 0,
      pages: session?.pages() ?? [],
    };
  }

  checkIdle(serverName: string): void {
    const session = this.sessions.get(serverName);
    if (!session || session.totalClientCount > 0) {
      this.clearIdleTimer(serverName);
      return;
    }
    if (this.idleTimers.has(serverName)) return;
    this.idleTimers.set(serverName, setTimeout(() => {
      this.stop(serverName).catch(() => {});
    }, IDLE_TIMEOUT_MS));
  }

  private clearIdleTimer(serverName: string): void {
    const timer = this.idleTimers.get(serverName);
    if (timer) {
      clearTimeout(timer);
      this.idleTimers.delete(serverName);
    }
  }

  async stopAll(): Promise<void> {
    for (const [name] of this.sessions) {
      await this.stop(name).catch(() => {});
    }
  }
}
