import { createContext, useContext, useState, useCallback, useEffect, useRef } from 'react';
import { callApi, callApiWithStatus } from '../api/contractClient';
import { setHubUpdating } from '../api/hubVersion';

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

export interface UpdateStartResult { started: boolean; error?: string; code?: string; activeWork?: UpdateWorkDetail[] }

const STATUS_POLL_INTERVAL_MS = 3600000;
const PROGRESS_POLL_INTERVAL_MS = 2000;
const UPDATE_DISCONNECT_MS = 5 * 60 * 1000;
const UPDATE_STALL_MS = 11 * 60 * 1000;
const RELOAD_DELAY_MS = 1500;
/** The result this browser has shown: it is not brought up again. */
const SEEN_RESULT_KEY = 'azito-update-dismissed';
/** Only a browser that followed this run may announce its persisted terminal state after a reload. */
const WATCHED_RESULT_KEY = 'azito-update-watched';

const resultKey = (state: UpdateState) => `${state.toVersion}:${state.startedAt}`;

interface SystemUpdateContextValue {
  status: UpdateStatusResponse | null;
  progress: UpdateProgressResponse | null;
  loading: boolean;
  checking: boolean;
  showOverlay: boolean;
  verificationTimedOut: boolean;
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
  showOverlay: false,
  verificationTimedOut: false,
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

function shouldShowOverlayForStatus(status: SystemUpdateStatus | undefined): boolean {
  return status === 'running' || status === 'restarting' || status === 'success' || status === 'failed' || status === 'check-failed';
}

export function SystemUpdateProvider({ children }: { children: React.ReactNode }) {
  const [status, setStatus] = useState<UpdateStatusResponse | null>(null);
  const [progress, setProgress] = useState<UpdateProgressResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [checking, setChecking] = useState(false);
  const [dismissedOverlayKey, setDismissedOverlayKey] = useState<string | null>(null);
  const [versions, setVersions] = useState<VersionEntry[]>([]);
  const [loadingVersions, setLoadingVersions] = useState(false);
  const [versionsError, setVersionsError] = useState<UpdateStatusResponse['checkError'] | null>(null);
  const [restarting, setRestarting] = useState(false);
  const [reloadScheduled, setReloadScheduled] = useState(false);
  const [runningVersion, setRunningVersion] = useState<string | null>(null);
  const [watchedResult, setWatchedResult] = useState<string | null>(null);
  const [verificationTimedOut, setVerificationTimedOut] = useState(false);
  const lastProgressRef = useRef<{ key: string; step: UpdateStep; at: number; fromVersion: string; toVersion: string; startedAt: string } | null>(null);
  const lastProgressReadAtRef = useRef<number | null>(null);
  const followedRunRef = useRef(false);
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

  const pollProgress = useCallback(() => {
    clearProgressPoll();
    setVerificationTimedOut(false);
    lastProgressReadAtRef.current = Date.now();
    progressPollRef.current = setInterval(async () => {
      try {
        const result = await fetchProgress();
        lastProgressReadAtRef.current = Date.now();
        if (!result.state) {
          clearProgressPoll();
          setRestarting(false);
          const last = lastProgressRef.current;
          if (last?.step === 'restart') {
            try {
              const health = await callApi('GET /api/health');
              setRunningVersion(health.version);
              if (health.version === last.toVersion) {
                const completed: UpdateState = {
                  status: 'success', step: 'health-check', fromVersion: last.fromVersion,
                  toVersion: last.toVersion, startedAt: last.startedAt, completedAt: new Date().toISOString(), steps: [],
                };
                setProgress({ ...result, state: completed });
                setVerificationTimedOut(false);
                setDismissedOverlayKey(null);
                if (followedRunRef.current) setReloadScheduled(true);
              } else {
                setProgress(result);
                setVerificationTimedOut(true);
              }
            } catch {
              setProgress(result);
              setVerificationTimedOut(true);
            }
          } else {
            setProgress(result);
            setVerificationTimedOut(false);
          }
          return;
        }
        const key = resultKey(result.state);
        const last = lastProgressRef.current;
        if (!last || last.key !== key || last.step !== result.state.step) {
          lastProgressRef.current = {
            key, step: result.state.step, at: Date.now(), fromVersion: result.state.fromVersion,
            toVersion: result.state.toVersion, startedAt: result.state.startedAt,
          };
          setVerificationTimedOut(false);
          setDismissedOverlayKey((dismissed) => dismissed?.startsWith('check-failed:') ? null : dismissed);
        }
        setRestarting(result.state.step === 'restart' && result.state.status === 'running');
        if (result.state.status === 'success' || result.state.status === 'failed') {
          clearProgressPoll();
          setRestarting(false);
          setVerificationTimedOut(false);
          setDismissedOverlayKey(null);
        } else if (Date.now() - (lastProgressRef.current?.at ?? Date.now()) >= UPDATE_STALL_MS) {
          setVerificationTimedOut(true);
        } else {
          setVerificationTimedOut(false);
        }
      } catch {
        // サーバー再起動の直前は一時的に到達不能になるため、エラーは無視して次回ポーリングに委ねる
        if (Date.now() - (lastProgressReadAtRef.current ?? Date.now()) >= UPDATE_DISCONNECT_MS
          || Date.now() - (lastProgressRef.current?.at ?? Date.now()) >= UPDATE_STALL_MS) {
          setVerificationTimedOut(true);
        }
      }
    }, PROGRESS_POLL_INTERVAL_MS);
  }, [clearProgressPoll, fetchProgress]);

  const checkNow = useCallback(() => {
    void fetchStatus();
  }, [fetchStatus]);

  const startUpdate = useCallback(async (): Promise<UpdateStartResult> => {
    const res = await callApiWithStatus('POST /api/system/update');
    if (res.status === 202) {
      setDismissedOverlayKey(null);
      followedRunRef.current = true;
      const result = await fetchProgress();
      if (result.state) {
        const key = resultKey(result.state);
        setWatchedResult(key);
        lastProgressRef.current = { key, step: result.state.step, at: Date.now(), fromVersion: result.state.fromVersion, toVersion: result.state.toVersion, startedAt: result.state.startedAt };
        try { localStorage.setItem(WATCHED_RESULT_KEY, key); } catch { /* localStorage unavailable */ }
      }
      pollProgress();
      return { started: true };
    }
    return res.status === 409
      ? { started: false, error: res.body.error, code: res.body.code, activeWork: res.body.activeWork }
      : { started: false, error: res.body.error };
  }, [fetchProgress, pollProgress]);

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
      setDismissedOverlayKey(null);
      followedRunRef.current = true;
      const result = await fetchProgress();
      if (result.state) {
        const key = resultKey(result.state);
        setWatchedResult(key);
        lastProgressRef.current = { key, step: result.state.step, at: Date.now(), fromVersion: result.state.fromVersion, toVersion: result.state.toVersion, startedAt: result.state.startedAt };
        try { localStorage.setItem(WATCHED_RESULT_KEY, key); } catch { /* localStorage unavailable */ }
      }
      pollProgress();
      return { started: true };
    }
    return res.status === 409
      ? { started: false, error: res.body.error, code: res.body.code, activeWork: res.body.activeWork }
      : { started: false, error: res.body.error };
  }, [fetchProgress, pollProgress]);

  const dismissOverlay = useCallback((key: string | null) => {
    if (key !== null) setDismissedOverlayKey(key);
  }, []);

  // Initial mount: fetch status, and check progress in case the page was reloaded mid-update
  // (overlay recovery — the update was already running before this session started).
  useEffect(() => {
    void fetchStatus();
    void (async () => {
      // Nothing to recover when it cannot be asked (hub unreachable, or a read-only device).
      const result = await fetchProgress().catch(() => null);
      if (!result) return;
      if (result.state?.status === 'running') {
        setDismissedOverlayKey(null);
        followedRunRef.current = true;
        const key = resultKey(result.state);
        setWatchedResult(key);
        lastProgressRef.current = { key, step: result.state.step, at: Date.now(), fromVersion: result.state.fromVersion, toVersion: result.state.toVersion, startedAt: result.state.startedAt };
        lastProgressReadAtRef.current = Date.now();
        try { localStorage.setItem(WATCHED_RESULT_KEY, key); } catch { /* localStorage unavailable */ }
        setRestarting(result.state.step === 'restart');
        pollProgress();
      } else if (result.state && (result.state.status === 'success' || result.state.status === 'failed')) {
        try {
          const key = resultKey(result.state);
          if (localStorage.getItem(WATCHED_RESULT_KEY) === key) setWatchedResult(key);
          if (localStorage.getItem(SEEN_RESULT_KEY) === `${result.state.status}:${key}`
            || (result.state.status === 'success' && localStorage.getItem(WATCHED_RESULT_KEY) !== key)) {
            setDismissedOverlayKey(`${result.state.status}:${key}`);
          }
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

  useEffect(() => {
    if (!reloadScheduled) return;
    const timer = setTimeout(() => window.location.reload(), RELOAD_DELAY_MS);
    return () => clearTimeout(timer);
  }, [reloadScheduled]);

  // While an update is followed, the page is loaded again by itself: no notice about the version in between.
  const updating = restarting || reloadScheduled || progress?.state?.status === 'running';
  useEffect(() => { setHubUpdating(updating); }, [updating]);

  const effectiveState: SystemUpdateStatus | undefined = verificationTimedOut ? 'check-failed' : restarting ? 'restarting' : progress?.state?.status;
  const finished = effectiveState === 'success' || effectiveState === 'failed' ? progress!.state! : null;

  const succeeded = effectiveState === 'success' ? resultKey(finished!) : null;
  useEffect(() => {
    if (succeeded === null) return;
    // A hub that cannot be asked leaves the version unknown: nothing is shown, and the next load asks again.
    void callApi('GET /api/health').then((health) => {
      setRunningVersion(health.version);
      if (health.version === finished!.toVersion && watchedResult === succeeded && followedRunRef.current) setReloadScheduled(true);
    }, () => {});
  }, [succeeded, finished, watchedResult]);

  // A success is told only while the hub runs the version it went to (it may have been put back since).
  const overlayKey = finished
    ? `${effectiveState}:${resultKey(finished)}`
    : verificationTimedOut ? `check-failed:${lastProgressRef.current?.key ?? 'unknown'}`
      : effectiveState ? `${effectiveState}:${lastProgressRef.current?.key ?? 'unknown'}` : null;
  const showOverlay = overlayKey !== null && dismissedOverlayKey !== overlayKey && shouldShowOverlayForStatus(effectiveState)
    && (effectiveState !== 'success' || (runningVersion === finished!.toVersion && watchedResult === resultKey(finished!)));

  const shownResult = showOverlay && finished ? resultKey(finished) : null;
  useEffect(() => {
    if (shownResult === null) return;
    const remember = () => {
      if (document.visibilityState !== 'visible') return;
      try { localStorage.setItem(SEEN_RESULT_KEY, `${finished!.status}:${shownResult}`); } catch { /* localStorage unavailable */ }
    };
    remember();
    document.addEventListener('visibilitychange', remember);
    return () => document.removeEventListener('visibilitychange', remember);
  }, [shownResult, finished]);

  const canStart = status?.status === 'update-available' && status.runningTasks === 0;
  const channel = status?.channel ?? null;

  const value: SystemUpdateContextValue = {
    status,
    progress,
    loading,
    checking,
    showOverlay,
    verificationTimedOut,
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
    dismissOverlay: () => dismissOverlay(overlayKey),
  };

  return (
    <SystemUpdateContext.Provider value={value}>
      {children}
    </SystemUpdateContext.Provider>
  );
}
