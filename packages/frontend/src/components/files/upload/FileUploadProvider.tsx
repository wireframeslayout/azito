import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { useToast } from '../../../hooks/useToast';
import type { StorageDropItem } from '../../storage/storageDrop';
import { useExclusive } from '../../storage/useExclusive';
import { runUploadBatch, type BatchScreen, type ConflictChoice, type ConflictItem, type PendingUpload } from './uploadBatch';
import { isInGit, originKey, type FileUploadFailure, type UploadOrigin, type UploadScope } from './uploadItems';

export interface ConflictQuestion {
  origin: UploadOrigin;
  items: ConflictItem[];
  answer: (choice: ConflictChoice | null) => void;
}

/** `total` is null while the hub is still being asked what is there. */
export interface FileUploadBatch { origin: UploadOrigin; completed: number; total: number | null; current: string | null }

/** What a tree on screen is told: folders of an upload have changed, or one should be opened. */
export type UploadTreeEvent = { origin: UploadOrigin } & ({ type: 'changed'; folders: Set<string> } | { type: 'open'; folder: string });
type TreeListener = (event: UploadTreeEvent) => Promise<void>;

/** How often a tree lists the changed folders again while files keep arriving. */
const LISTING_INTERVAL_MS = 1000;

interface RowsState { scope: UploadScope | null; pending: ReadonlyMap<string, PendingUpload>; sent: ReadonlySet<string> }
const NO_ROWS: RowsState = { scope: null, pending: new Map(), sent: new Set() };

/**
 * The uploads of the file explorer, above any panel: a panel that is closed, switched to search or to another worktree does
 * not take the upload, its failures or its question with it.
 */
function useUploadController() {
  const { t } = useTranslation('files');
  const { showToast } = useToast();
  const { runExclusive } = useExclusive();
  const [batch, setBatch] = useState<FileUploadBatch | null>(null);
  const [failures, setFailures] = useState<FileUploadFailure[]>([]);
  const [rows, setRows] = useState<RowsState>(NO_ROWS);
  const [question, setQuestion] = useState<ConflictQuestion | null>(null);
  const controller = useRef(new AbortController());
  const answerPending = useRef<((choice: ConflictChoice | null) => void) | null>(null);
  const listeners = useRef(new Set<TreeListener>());
  const views = useRef(0);
  // The batch outlives the render it was started in: it speaks through what is current.
  const speak = useRef({ t, showToast });
  speak.current = { t, showToast };
  const sayUnseen = (message: () => string) => { if (views.current === 0) speak.current.showToast(message()); };

  const emit = (event: UploadTreeEvent) => Promise.all([...listeners.current].map((listener) => listener(event)));

  function screenFor(origin: UploadOrigin, signal: AbortSignal, tally: { sent: number }): BatchScreen {
    const changedFolders = new Set<string>();
    let listedAt = 0;
    return {
      signal,
      ask: (items) => new Promise((resolve) => {
        const answer = (choice: ConflictChoice | null) => { answerPending.current = null; setQuestion(null); resolve(choice); };
        answerPending.current = answer;
        setQuestion({ origin, items, answer });
        sayUnseen(() => speak.current.t('upload.toast.question'));
      }),
      start: (total, pending) => {
        setRows((previous) => ({ ...previous, scope: origin, pending }));
        setBatch({ origin, completed: 0, total, current: null });
      },
      progress: (completed, current) => setBatch((previous) => previous && { ...previous, completed, current }),
      row: (path, upload) => setRows((previous) => {
        const pending = new Map(previous.pending);
        if (upload) pending.set(path, upload); else pending.delete(path);
        return { ...previous, pending };
      }),
      arrived: (path) => { tally.sent++; setRows((previous) => ({ ...previous, sent: new Set(previous.sent).add(path) })); },
      changed: async (folders, now = false) => {
        folders.forEach((folder) => changedFolders.add(folder));
        if (!now && Date.now() - listedAt < LISTING_INTERVAL_MS) return;
        const listing = new Set(changedFolders);
        changedFolders.clear();
        listedAt = Date.now();
        await emit({ type: 'changed', origin, folders: listing });
      },
      open: async (folder) => { await emit({ type: 'open', origin, folder }); },
    };
  }

  async function runOne(origin: UploadOrigin, items: StorageDropItem[], tally: { sent: number; failed: number }): Promise<void> {
    const kept = items.filter((item) => !isInGit(item.path));
    if (kept.length < items.length) speak.current.showToast(speak.current.t('upload.gitSkipped'));
    if (!kept.length) return;
    setBatch({ origin, completed: 0, total: null, current: null });
    const failed = await runUploadBatch(origin, kept, screenFor(origin, controller.current.signal, tally));
    if (failed === null) return;
    tally.failed += failed.length;
    const tried = new Set(kept.map((item) => originKey(origin) + item.path));
    setFailures((previous) => [...previous.filter((entry) => !tried.has(originKey(entry.origin) + entry.item.path)), ...failed]);
  }

  /** `collect` is called at once when nothing else is running: the files of a drop can only be read during its event. */
  async function run(collect: () => Promise<Array<{ origin: UploadOrigin; items: StorageDropItem[] }>>): Promise<void> {
    await runExclusive(async () => {
      controller.current = new AbortController();
      setRows(NO_ROWS);
      const tally = { sent: 0, failed: 0 };
      try {
        for (const { origin, items } of await collect()) {
          if (controller.current.signal.aborted) break;
          await runOne(origin, items, tally);
        }
      } catch (error) {
        speak.current.showToast(error instanceof Error ? error.message : speak.current.t('upload.reasons.failed'));
      } finally {
        setBatch(null);
        setRows((previous) => ({ ...previous, pending: new Map() }));
        if (tally.failed) sayUnseen(() => speak.current.t('upload.toast.failed', { count: tally.failed }));
        else if (tally.sent) sayUnseen(() => speak.current.t('upload.toast.done', { count: tally.sent }));
      }
    });
  }

  /** A tree that is on screen: it is told of changes, and while there is one nothing needs to be said in a toast. */
  const attach = useCallback((listener: TreeListener) => {
    listeners.current.add(listener);
    views.current++;
    return () => {
      listeners.current.delete(listener);
      views.current--;
      // Deferred: a panel that is only being mounted again has not gone.
      setTimeout(() => { if (answerPending.current) sayUnseen(() => speak.current.t('upload.toast.question')); });
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- everything it reads is a ref
  }, []);

  return {
    batch,
    failures,
    rows,
    question,
    attach,
    upload: (collect: () => Promise<StorageDropItem[]>, origin: UploadOrigin) => run(async () => [{ origin, items: await collect() }]),
    /** To where each was going, whatever is on screen now. */
    retry: (again: FileUploadFailure[]) => run(async () => [...new Map(again.map((entry) => [originKey(entry.origin), entry.origin]))]
      .map(([key, origin]) => ({ origin, items: again.filter((entry) => originKey(entry.origin) === key).map((entry) => entry.item) }))),
    /** Cuts the file being sent (the hub discards it) and leaves the rest unsent. */
    cancel: () => { controller.current.abort(); answerPending.current?.(null); },
    dismissFailures: () => setFailures([]),
  };
}

export type FileUploads = ReturnType<typeof useUploadController>;

const FileUploadContext = createContext<FileUploads | null>(null);

export function FileUploadProvider({ children }: { children: ReactNode }) {
  return <FileUploadContext.Provider value={useUploadController()}>{children}</FileUploadContext.Provider>;
}

interface TreeHandle {
  syncDirs: (paths: ReadonlySet<string>) => Promise<void>;
  expandDir: (path: string) => Promise<void>;
}

/** The uploads as one tree sees them: its rows are only those of an upload started in the same server and root. */
export function useFileUploadView({ serverName, rootPath }: UploadScope, tree: TreeHandle) {
  const uploads = useContext(FileUploadContext);
  if (!uploads) throw new Error('useFileUploadView must be used within FileUploadProvider');
  const current = useRef({ serverName, rootPath, tree });
  current.current = { serverName, rootPath, tree };
  const { attach, rows } = uploads;
  useEffect(() => attach(async (event) => {
    const view = current.current;
    if (event.origin.serverName !== view.serverName || event.origin.rootPath !== view.rootPath) return;
    if (event.type === 'open') await view.tree.expandDir(event.folder);
    else await view.tree.syncDirs(event.folders);
  }), [attach]);
  const isHere = rows.scope?.serverName === serverName && rows.scope.rootPath === rootPath;
  return { ...uploads, pending: isHere ? rows.pending : NO_ROWS.pending, sent: isHere ? rows.sent : NO_ROWS.sent };
}
