import { BrowserSession, type BrowserSessionOptions } from './BrowserSession';
import { isErrorPageUrl, type BrowserPage } from './BrowserPage';
import type { SqliteBrowserSnapshotRepository, BrowserTabSnapshot } from './SqliteBrowserSnapshotRepository';
import type { SqliteBrowserGroupRepository } from './SqliteBrowserGroupRepository';

const IDLE_TIMEOUT_MS = 15 * 60 * 1000;
const IDLE_RECHECK_MS = 60 * 1000;
const MAX_RESTORE_NAVIGATIONS = 3;

export type { BrowserTabSnapshot };

type RestoreTabState = 'pending' | 'navigating' | 'done' | 'failed';
type RestoreFailureKind = 'creation' | 'navigation';

interface RestoreTab {
  url: string | null;
  state: RestoreTabState;
  failure?: RestoreFailureKind;
  /** page.navigationCount when the restore's goto started. */
  navigationBase?: number;
}

interface RestorePlan {
  key: string;
  serverName: string;
  groupId: string;
  tabs: Map<string, RestoreTab>;
  tabCreations: Map<string, Promise<void>>;
  pendingCreations: Set<string>;
  creating: boolean;
  creationDone: Promise<void>;
  cancelled: boolean;
}

export interface BrowserGroupTab {
  tabId: string;
  url: string | null;
  loading: boolean;
  title: string | null;
}

interface GroupRestoreHandle {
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
  private sessionUnsubscribers = new Map<string, () => void>();
  private suppressedRestoreTabs = new Map<string, Set<string>>();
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
    // A session whose browser closed on its own is still held, with all that goes with it.
    if (this.sessions.has(serverName)) await this.stop(serverName);
    const profileDir = `${this.defaultProfileBaseDir}/${serverName}`;
    const session = new BrowserSession({
      profileDir,
      headful: process.env.HEADFUL === '1',
      hubOrigin: opts?.hubOrigin,
      cdpPort: opts?.cdpPort,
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
    const unsubscribe = session.onGroupTabsChanged((groupId) => {
      this.refreshGroupSnapshot(session, serverName, groupId);
    });
    this.sessionUnsubscribers.set(serverName, unsubscribe);

    return session;
  }

  listGroupTabs(session: BrowserSession, serverName: string, groupId: string): BrowserGroupTab[] {
    const key = snapshotKey(serverName, groupId);
    const suppressed = this.suppressedRestoreTabs.get(key);
    const live = session.listGroupTabs(groupId).filter((tab) => !suppressed?.has(tab.tabId));
    const liveById = new Map(live.map((tab) => [tab.tabId, tab]));
    const plan = this.restores.get(key);
    const planCurrent = plan !== undefined && this.isPlanCurrent(plan);
    const result: BrowserGroupTab[] = [];
    const seen = new Set<string>();
    if (planCurrent) {
      for (const [tabId, entry] of plan.tabs) {
        const liveTab = liveById.get(tabId);
        if (liveTab) {
          result.push({ ...liveTab });
          seen.add(tabId);
        } else if (entry.state !== 'done') {
          result.push({ tabId, url: entry.url, loading: false, title: null });
          seen.add(tabId);
        }
      }
    } else {
      const saved = this.snapshots.get(key);
      if (saved) {
        for (const { tabId } of saved) {
          const liveTab = liveById.get(tabId);
          if (liveTab && !seen.has(tabId)) {
            result.push({ ...liveTab });
            seen.add(tabId);
          }
        }
      }
    }
    for (const liveTab of live) {
      if (seen.has(liveTab.tabId)) continue;
      result.push({ ...liveTab });
      seen.add(liveTab.tabId);
    }
    return result;
  }

  private refreshGroupSnapshot(session: BrowserSession, serverName: string, groupId: string): void {
    const key = snapshotKey(serverName, groupId);
    const plan = this.restores.get(key);
    // While a restore is still creating its tabs, live tabs are only part of the saved list.
    if (plan?.creating) return;
    const ordered = this.listGroupTabs(session, serverName, groupId);
    // Listed entries of failed creations are not tabs: only live pages count.
    if (session.listGroupTabs(groupId).length === 0) {
      if (plan && this.isPlanCurrent(plan) && this.isRestoreComplete(plan)) {
        this.restores.delete(key);
      }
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
    const saved = this.keepUrlsOverErrorPages(
      key,
      this.applyRestoreUrls(session, session.listGroupTabs(groupId), plan, ordered),
    );
    if (saved.length === 0) {
      this.browserGroupRepo?.remove(serverName, groupId);
      return;
    }
    this.snapshots.set(key, saved);
    this.snapshotRepo?.saveGroup(serverName, groupId, saved);
    if (plan && this.isPlanCurrent(plan) && this.isRestoreComplete(plan)) {
      this.restores.delete(key);
    }
  }

  // A tab showing Chromium's error page keeps the URL it was last saved with.
  private keepUrlsOverErrorPages(key: string, tabs: BrowserTabSnapshot[]): BrowserTabSnapshot[] {
    const previous = new Map((this.snapshots.get(key) ?? []).map((tab) => [tab.tabId, tab.url]));
    return tabs.map((tab) => (
      isErrorPageUrl(tab.url) ? { tabId: tab.tabId, url: previous.get(tab.tabId) ?? null } : tab
    ));
  }

  // Saved URLs follow the restore table state: a successful goto uses the
  // current URL; pending, navigating and failed tabs keep the table URL until
  // the page is seen at another one. Closed tabs are not written.
  private applyRestoreUrls(
    session: BrowserSession,
    liveTabs: { tabId: string; url: string | null; loading: boolean; title: string | null }[],
    plan: RestorePlan | null | undefined,
    orderedTabs: BrowserGroupTab[],
  ): BrowserTabSnapshot[] {
    const liveById = new Map(liveTabs.map((tab) => [tab.tabId, tab]));
    const planCurrent = plan != null && this.isPlanCurrent(plan);
    const result: BrowserTabSnapshot[] = [];
    for (const tab of orderedTabs) {
      const liveTab = liveById.get(tab.tabId);
      const entry = planCurrent ? plan.tabs.get(tab.tabId) : undefined;
      if (!entry) {
        if (liveTab) result.push({ tabId: tab.tabId, url: liveTab.url });
        continue;
      }
      if (entry.state === 'pending') {
        result.push({ tabId: tab.tabId, url: entry.url });
        continue;
      }
      if (entry.state === 'done') {
        if (liveTab) result.push({ tabId: tab.tabId, url: this.currentTabUrl(session, plan!.groupId, tab.tabId, liveTab.url) });
        continue;
      }
      if (!liveTab) {
        if (entry.state === 'navigating' || entry.failure === 'creation') result.push({ tabId: tab.tabId, url: entry.url });
        continue;
      }
      const currentUrl = this.currentTabUrl(session, plan!.groupId, tab.tabId, liveTab.url);
      if (this.hasTabMovedAway(session, plan!.groupId, tab.tabId, currentUrl, entry)) {
        this.markRestoreDone(entry);
        result.push({ tabId: tab.tabId, url: currentUrl });
      } else {
        result.push({ tabId: tab.tabId, url: entry.url });
      }
    }
    return result;
  }

  private currentTabUrl(
    session: BrowserSession,
    groupId: string,
    tabId: string,
    listedUrl: string | null,
  ): string | null {
    if (listedUrl != null) return listedUrl;
    return session.getPage(groupId, tabId)?.lastUrl ?? null;
  }

  // Whether a navigating or failed tab has since gone somewhere else than the URL being restored.
  private hasTabMovedAway(
    session: BrowserSession,
    groupId: string,
    tabId: string,
    currentUrl: string | null,
    entry: RestoreTab,
  ): boolean {
    if (isErrorPageUrl(currentUrl)) return false;
    // A failed creation never started a goto: any real page on the tab counts.
    if (entry.failure === 'creation') return !isBlankPageUrl(currentUrl);
    const page = session.getPage(groupId, tabId);
    return page !== undefined && entry.navigationBase !== undefined
      && page.navigationCount > entry.navigationBase && currentUrl !== entry.url;
  }

  private markRestoreDone(entry: RestoreTab): void {
    entry.state = 'done';
    entry.failure = undefined;
    entry.navigationBase = undefined;
  }

  private isRestoreComplete(plan: RestorePlan): boolean {
    if (plan.creating || plan.pendingCreations.size > 0) return false;
    if (plan.tabs.size === 0) return true;
    for (const entry of plan.tabs.values()) {
      if (entry.state !== 'done') return false;
    }
    return true;
  }

  private suppressRestoreTab(key: string, tabId: string): void {
    let tabs = this.suppressedRestoreTabs.get(key);
    if (!tabs) {
      tabs = new Set();
      this.suppressedRestoreTabs.set(key, tabs);
    }
    tabs.add(tabId);
  }

  private clearSuppressedRestoreTab(key: string, tabId: string): void {
    const tabs = this.suppressedRestoreTabs.get(key);
    if (!tabs) return;
    tabs.delete(tabId);
    if (tabs.size === 0) this.suppressedRestoreTabs.delete(key);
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
    const settledTabs: string[] = [];
    if (plan) {
      plan.cancelled = true;
      for (const tabId of plan.tabs.keys()) {
        this.suppressRestoreTab(key, tabId);
        if (!plan.pendingCreations.has(tabId)) settledTabs.push(tabId);
      }
    }
    this.restores.delete(key);
    this.snapshots.delete(key);
    this.snapshotRepo?.deleteGroup(serverName, groupId);
    const session = this.sessions.get(serverName);
    if (!session) {
      this.suppressedRestoreTabs.delete(key);
      return;
    }
    await session.closeGroup(groupId, { force: true });
    for (const tabId of settledTabs) this.clearSuppressedRestoreTab(key, tabId);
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
      tabs: new Map(snapshot.map(({ tabId, url }) => [tabId, { url, state: 'pending' as const }])),
      tabCreations: new Map(),
      pendingCreations: new Set(snapshot.map(({ tabId }) => tabId)),
      creating: true,
      creationDone: Promise.resolve(),
      cancelled: false,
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
    } catch (err) {
      this.recordCreationFailure(plan, tabId, err);
      return Promise.resolve();
    }
    return creation.then(async (page) => {
      if (!this.isPlanCurrent(plan) || !plan.tabs.has(tabId)) {
        // Closed before it appeared (or its group went away): never show it.
        if (session.getPage(plan.groupId, tabId) === page) {
          await session.closePage(plan.groupId, tabId).catch(() => {});
        }
        plan.pendingCreations.delete(tabId);
        this.clearSuppressedRestoreTab(plan.key, tabId);
        return;
      }
      plan.pendingCreations.delete(tabId);
      const entry = plan.tabs.get(tabId);
      if (!entry?.url) {
        if (entry) entry.state = 'done';
        this.refreshGroupSnapshot(session, plan.serverName, plan.groupId);
        return;
      }
      if (entry.state === 'done') return;
      void this.navigateRestoredTab(session, plan, tabId, page);
    }, (err) => {
      this.recordCreationFailure(plan, tabId, err);
    });
  }

  private recordCreationFailure(plan: RestorePlan, tabId: string, err: unknown): void {
    plan.pendingCreations.delete(tabId);
    const entry = plan.tabs.get(tabId);
    if (entry && entry.state !== 'done') {
      entry.state = 'failed';
      entry.failure = 'creation';
      entry.navigationBase = undefined;
    }
    if (!this.isPlanCurrent(plan)) {
      this.clearSuppressedRestoreTab(plan.key, tabId);
      return;
    }
    console.warn(`[browser] failed to restore tab ${tabId} in group ${plan.groupId} on ${plan.serverName}:`, err);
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
      entry.navigationBase = page.navigationCount;
      const ok = await page.navigate(entry.url).catch(() => false);
      const after = plan.tabs.get(tabId);
      if (!after || after.state !== 'navigating' || !this.isPlanCurrent(plan)) return;
      if (ok) {
        this.markRestoreDone(after);
      } else {
        after.state = 'failed';
        after.failure = 'navigation';
      }
      this.refreshGroupSnapshot(session, plan.serverName, plan.groupId);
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
    const key = snapshotKey(serverName, groupId);
    const plan = this.restores.get(key);
    const entry = plan?.tabs.get(tabId);
    if (!plan || !entry) return;
    this.markRestoreDone(entry);
    if (this.isPlanCurrent(plan) && this.isRestoreComplete(plan)) {
      const session = this.sessions.get(serverName);
      if (session) {
        this.refreshGroupSnapshot(session, serverName, groupId);
      }
      if (this.restores.get(key) === plan) this.restores.delete(key);
    }
  }

  /** A tab was closed: it leaves the restore table and the snapshot, and is never restored again. */
  noteTabClosed(serverName: string, groupId: string, tabId: string): void {
    const key = snapshotKey(serverName, groupId);
    const plan = this.restores.get(key);
    let leftTable = false;
    if (plan) {
      const pending = plan.pendingCreations.has(tabId);
      leftTable = plan.tabs.delete(tabId);
      if (pending) this.suppressRestoreTab(key, tabId);
      if (this.isPlanCurrent(plan) && this.isRestoreComplete(plan)) {
        this.restores.delete(key);
      }
    }
    this.removeTabFromSnapshot(serverName, groupId, tabId);
    // A listed tab without a page (not created, or creation failed) has no close event of its own.
    const session = this.sessions.get(serverName);
    if (leftTable && session && !session.getPage(groupId, tabId)) session.notifyGroupTabsChanged(groupId);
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
    const unsubscribe = this.sessionUnsubscribers.get(serverName);
    if (unsubscribe) {
      unsubscribe();
      this.sessionUnsubscribers.delete(serverName);
    }
    for (const [key, plan] of this.restores) {
      if (plan.serverName !== serverName) continue;
      plan.cancelled = true;
      this.restores.delete(key);
      this.suppressedRestoreTabs.delete(key);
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
    this.scheduleIdleStop(serverName, IDLE_TIMEOUT_MS);
  }

  // Nobody watching is not the same as unused: a group the sweeper still keeps (hold, keepalive,
  // CDP use) or an agent working in a tab of its own puts the stop off.
  private scheduleIdleStop(serverName: string, delayMs: number): void {
    this.idleTimers.set(serverName, setTimeout(() => {
      this.idleTimers.delete(serverName);
      const session = this.sessions.get(serverName);
      if (session && (session.pageCount > 0 || session.lastCdpActivityAt > Date.now() - IDLE_TIMEOUT_MS)) {
        this.scheduleIdleStop(serverName, IDLE_RECHECK_MS);
        return;
      }
      this.stop(serverName).catch(() => {});
    }, delayMs));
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
