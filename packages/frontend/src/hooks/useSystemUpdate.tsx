import { createContext, useContext, useState, useCallback, useEffect, useRef } from 'react';
import { callApi, callApiWithStatus } from '../api/contractClient';
import { setHubUpdating } from '../api/hubVersion';
import { decideUpdateView, resultKey, trackRun, type TrackedRun, type UpdateView } from '../lib/updateView';

export type SystemUpdateStatus = 'up-to-date' | 'checking' | 'update-available' | 'check-failed'
  | 'confirming' | 'running' | 'restarting' | 'success' | 'failed'
  | 'disabled' | 'blocked' | 'no-asset';

export type DeployMode = 'systemd' | 'launchd' | 'taskscheduler' | 'source';

export interface UpdateCommit {
  sha: string;
  message: string;
}

export interface UpdateStatusResponse {
  status: SystemUpdateStatus;
  currentVersion: string | null;
  currentCommit: string | null;
  latestVersion: string | null;
  latestCommit: string | null;
  latestDate: string | null;
  commits: UpdateCommit[];
  commitsBehind: number;
  repo: string | null;
  deployMode: DeployMode;
  runningTasks: number;
  disabledReason: string | null;
  channel: 'stable' | 'rc';
  /** `no-asset` のとき、最新の版にあるべきなのに無かったこの OS 向けの配布物の名前（それ以外は null）。 */
  missingAsset: string | null;
  /** 稼働検知診断の導線（Settings の診断節・ステータスバーのアイテム）を出してよいか。 */
  diagnosticsEnabled: boolean;
  checkError?: { code: 'github_rate_limited'; retryAt: string | null };
}

export interface VersionEntry {
  version: string;
  publishedAt: string;
  prerelease: boolean;
  relation: 'newer' | 'same' | 'older';
}

export type UpdateStep = 'download' | 'verify' | 'extract' | 'smoke-test' | 'switch' | 'restart' | 'health-check';
export type UpdateRunStatus = 'running' | 'success' | 'failed';

export interface UpdateStepEntry {
  step: UpdateStep;
  status: 'running' | 'ok' | 'error';
  message: string;
}

export interface UpdateState {
  status: UpdateRunStatus;
  step: UpdateStep;
  fromVersion: string;
  toVersion: string;
  startedAt: string;
  completedAt?: string;
  error?: string;
  steps: UpdateStepEntry[];
}

export interface UpdateProgressResponse {
  state: UpdateState | null;
  log: string[];
  logPath: string;
}

export interface UpdateWorkDetail {
  kind: 'thread' | 'workflow' | 'batch';
  threadId: number;
  title: string;
  status: 'running' | 'in_progress' | 'phase_review' | 'waiting_input';
  parentThreadId?: number;
  subThreadIds: number[];
}

export interface UpdateStartResult { started: boolean; error?: string; code?: string; retryAt?: string | null; activeWork?: UpdateWorkDetail[] }

const STATUS_POLL_INTERVAL_MS = 3600000;
const PROGRESS_POLL_INTERVAL_MS = 2000;
const RELOAD_DELAY_MS = 1500;
/** The hub may not answer right after it came back: its version is asked this often before the result is called unconfirmed. */
const HEALTH_ATTEMPTS = 15;
/** The result this browser has shown: it is not brought up again. */
const SEEN_RESULT_KEY = 'azito-update-dismissed';
/** Only a browser that followed this run may announce its persisted terminal state after a reload. */
const WATCHED_RESULT_KEY = 'azito-update-watched';

interface SystemUpdateContextValue {
  status: UpdateStatusResponse | null;
  progress: UpdateProgressResponse | null;
  loading: boolean;
  checking: boolean;
  /** What the update overlay shows; null: nothing. */
  view: UpdateView | null;
  /** The page is about to be loaded again by itself. */
  reloading: boolean;
  /**
   * Whether an update can be started right now. Kept here rather than
   * recomputed per screen so the status bar dropdown and the settings page
   * cannot drift apart on when the action is offered.
   */
  canStart: boolean;
  channel: 'stable' | 'rc' | null;
  versions: VersionEntry[];
  loadingVersions: boolean;
  /** Why the version list could not be had, when GitHub limited the request. */
  versionsError: UpdateStatusResponse['checkError'] | null;
  checkNow: () => void;
  startUpdate: () => Promise<UpdateStartResult>;
  startUpdateToVersion: (version: string) => Promise<UpdateStartResult>;
  setChannel: (kind: 'stable' | 'rc') => Promise<void>;
  fetchVersions: () => Promise<void>;
  dismissOverlay: () => void;
}

const noop = () => {};

export const SystemUpdateContext = createContext<SystemUpdateContextValue>({
  status: null,
  progress: null,
  loading: false,
  checking: false,
  view: null,
  reloading: false,
  canStart: false,
  channel: null,
  versions: [],
  loadingVersions: false,
  versionsError: null,
  checkNow: noop,
  startUpdate: async () => ({ started: false, error: 'not initialized' }),
  startUpdateToVersion: async () => ({ started: false, error: 'not initialized' }),
  setChannel: async () => {},
  fetchVersions: async () => {},
  dismissOverlay: noop,
});

export function useSystemUpdate(): SystemUpdateContextValue {
  return useContext(SystemUpdateContext);
}

/** The version the hub answers with, asked again until it is `expected`; the last answer (null: none) after that. */
async function askRunningVersion(expected: string, cancelled: () => boolean): Promise<string | null> {
  let version: string | null = null;
  for (let attempt = 0; attempt < HEALTH_ATTEMPTS && !cancelled(); attempt++) {
    if (attempt > 0) await new Promise((resolve) => setTimeout(resolve, PROGRESS_POLL_INTERVAL_MS));
    const health = await callApi('GET /api/health').catch(() => null);
    version = health?.version ?? version;
    if (version === expected) break;
  }
  return version;
}

export function SystemUpdateProvider({ children }: { children: React.ReactNode }) {
  const [status, setStatus] = useState<UpdateStatusResponse | null>(null);
  const [progress, setProgress] = useState<UpdateProgressResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [checking, setChecking] = useState(false);
  const [dismissed, setDismissed] = useState<string | null>(null);
  const [versions, setVersions] = useState<VersionEntry[]>([]);
  const [loadingVersions, setLoadingVersions] = useState(false);
  const [versionsError, setVersionsError] = useState<UpdateStatusResponse['checkError'] | null>(null);
  const [tracked, setTracked] = useState<TrackedRun | null>(null);
  const [recordGone, setRecordGone] = useState(false);
  const [runningVersion, setRunningVersion] = useState<string | null>(null);
  const [versionSettled, setVersionSettled] = useState(false);
  const [followed, setFollowed] = useState<string | null>(null);
  const [watched, setWatched] = useState<string | null>(null);
  const [reloadScheduled, setReloadScheduled] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const progressPollRef = useRef<ReturnType<typeof setInterval> | null>(null);

  const fetchStatus = useCallback(async () => {
    setChecking(true);
    try {
      const result = await callApi('GET /api/system/update/status');
      setStatus(result);
    } catch {
      // ネットワークエラーやサーバー未応答時は前回の値を維持する
    } finally {
      setChecking(false);
      setLoading(false);
    }
  }, []);

  const fetchProgress = useCallback(async () => {
    const result = await callApi('GET /api/system/update/progress');
    setProgress(result);
    return result;
  }, []);

  const clearProgressPoll = useCallback(() => {
    if (progressPollRef.current) {
      clearInterval(progressPollRef.current);
      progressPollRef.current = null;
    }
  }, []);

  /** Takes what a read of the progress answered into the run that is followed. */
  const observe = useCallback((state: UpdateState | null) => {
    const at = Date.now();
    setNow(at);
    setTracked((previous) => trackRun(previous, state, at));
  }, []);

  const pollProgress = useCallback((toVersion: string) => {
    clearProgressPoll();
    progressPollRef.current = setInterval(async () => {
      try {
        const result = await fetchProgress();
        observe(result.state);
        if (result.state?.status === 'running') return;
        clearProgressPoll();
        if (result.state) return;
        // The record is gone (kept for ten minutes after the end: this page slept). The version that answers is all there is to go by.
        setRunningVersion(await askRunningVersion(toVersion, () => false));
        setRecordGone(true);
      } catch {
        // The hub does not answer while it restarts: the time goes on, and the next poll asks again.
        setNow(Date.now());
      }
    }, PROGRESS_POLL_INTERVAL_MS);
  }, [clearProgressPoll, fetchProgress, observe]);

  /** Follows a run that has not ended, and remembers that this browser did. */
  const follow = useCallback((state: UpdateState) => {
    const key = resultKey(state);
    setRecordGone(false);
    setVersionSettled(false);
    setRunningVersion(null);
    setFollowed(key);
    setWatched(key);
    observe(state);
    try { localStorage.setItem(WATCHED_RESULT_KEY, key); } catch { /* localStorage unavailable */ }
    pollProgress(state.toVersion);
  }, [observe, pollProgress]);

  const checkNow = useCallback(() => {
    void fetchStatus();
  }, [fetchStatus]);

  /** After a 202: follows the new run. A record that already says how it ended is shown as it is. */
  const followStarted = useCallback(async () => {
    const result = await fetchProgress();
    if (!result.state) return;
    follow(result.state);
  }, [fetchProgress, follow]);

  const startUpdate = useCallback(async (): Promise<UpdateStartResult> => {
    const res = await callApiWithStatus('POST /api/system/update');
    if (res.status === 202) {
      await followStarted();
      return { started: true };
    }
    return res.status === 409
      ? { started: false, error: res.body.error, code: res.body.code, retryAt: res.body.retryAt, activeWork: res.body.activeWork }
      : { started: false, error: res.body.error };
  }, [followStarted]);

  const fetchVersions = useCallback(async () => {
    setLoadingVersions(true);
    try {
      const result = await callApi('GET /api/system/update/versions');
      setVersionsError(result.checkError ?? null);
      // A refused request says nothing about what is released: the list already shown stays.
      if (!result.checkError) setVersions(result.versions);
    } catch {
      // Version listing is auxiliary to update status; keep the current list.
    } finally {
      setLoadingVersions(false);
    }
  }, []);

  const setChannel = useCallback(async (kind: 'stable' | 'rc') => {
    await callApi('PUT /api/system/update/channel', { body: { channel: kind } });
    await fetchStatus();
    if (kind === 'rc') {
      await fetchVersions();
    } else {
      setVersions([]);
      setVersionsError(null);
    }
  }, [fetchStatus, fetchVersions]);

  const startUpdateToVersion = useCallback(async (version: string): Promise<UpdateStartResult> => {
    const res = await callApiWithStatus('POST /api/system/update', { body: { version } });
    if (res.status === 202) {
      await followStarted();
      return { started: true };
    }
    return res.status === 409
      ? { started: false, error: res.body.error, code: res.body.code, retryAt: res.body.retryAt, activeWork: res.body.activeWork }
      : { started: false, error: res.body.error };
  }, [followStarted]);

  // Initial mount: fetch status, and check progress in case the page was reloaded mid-update
  // (overlay recovery — the update was already running before this session started).
  useEffect(() => {
    void fetchStatus();
    void (async () => {
      // Nothing to recover when it cannot be asked (hub unreachable, or a read-only device).
      const result = await fetchProgress().catch(() => null);
      if (!result) return;
      if (result.state?.status === 'running') {
        follow(result.state);
      } else if (result.state) {
        try {
          const key = resultKey(result.state);
          if (localStorage.getItem(WATCHED_RESULT_KEY) === key) setWatched(key);
          if (localStorage.getItem(SEEN_RESULT_KEY) === `${result.state.status}:${key}`) setDismissed(`${result.state.status}:${key}`);
        } catch { /* localStorage unavailable */ }
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const id = setInterval(fetchStatus, STATUS_POLL_INTERVAL_MS);
    return () => clearInterval(id);
  }, [fetchStatus]);

  useEffect(() => {
    if (status?.channel === 'rc') {
      void fetchVersions();
    }
  }, [status?.channel, fetchVersions]);

  useEffect(() => {
    return () => {
      clearProgressPoll();
    };
  }, [clearProgressPoll]);

  const ended = progress?.state && progress.state.status !== 'running' ? progress.state : null;
  const succeeded = ended?.status === 'success' ? resultKey(ended) : null;
  const succeededTo = ended?.status === 'success' ? ended.toVersion : null;
  useEffect(() => {
    if (succeeded === null || succeededTo === null) return;
    let stale = false;
    void askRunningVersion(succeededTo, () => stale).then((version) => {
      if (stale) return;
      setRunningVersion(version);
      setVersionSettled(true);
    });
    return () => { stale = true; };
  }, [succeeded, succeededTo]);

  const { view, reload } = decideUpdateView({ state: progress?.state ?? null, tracked, recordGone, runningVersion, versionSettled, followed, watched, dismissed, now });

  useEffect(() => { if (reload) setReloadScheduled(true); }, [reload]);
  useEffect(() => {
    if (!reloadScheduled) return;
    const timer = setTimeout(() => window.location.reload(), RELOAD_DELAY_MS);
    return () => clearTimeout(timer);
  }, [reloadScheduled]);

  // While an update is followed, the page is loaded again by itself: no notice about the version in between.
  const updating = reloadScheduled || progress?.state?.status === 'running';
  useEffect(() => { setHubUpdating(updating); }, [updating]);

  // A result that was seen is not brought up again by a later page.
  const shownResult = view?.kind === 'success' || view?.kind === 'failed' ? view.key : null;
  useEffect(() => {
    if (shownResult === null) return;
    const remember = () => {
      if (document.visibilityState !== 'visible') return;
      try { localStorage.setItem(SEEN_RESULT_KEY, shownResult); } catch { /* localStorage unavailable */ }
    };
    remember();
    document.addEventListener('visibilitychange', remember);
    return () => document.removeEventListener('visibilitychange', remember);
  }, [shownResult]);

  const canStart = status?.status === 'update-available' && status.runningTasks === 0;
  const channel = status?.channel ?? null;

  const value: SystemUpdateContextValue = {
    status,
    progress,
    loading,
    checking,
    view,
    reloading: reloadScheduled,
    canStart,
    channel,
    versions,
    loadingVersions,
    versionsError,
    checkNow,
    startUpdate,
    startUpdateToVersion,
    setChannel,
    fetchVersions,
    dismissOverlay: () => { if (view) setDismissed(view.key); },
  };

  return (
    <SystemUpdateContext.Provider value={value}>
      {children}
    </SystemUpdateContext.Provider>
  );
}
