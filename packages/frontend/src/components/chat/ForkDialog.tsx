import { useEffect, useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { callApiWithStatus } from '../../api/contractClient';
import { useIsMobile } from '../../hooks/useIsMobile';
import FormField from '../FormField';
import { Button, FormInput, FormSelect, Notice } from '../ui';
import { ResponsiveDialog } from '../ui/ResponsiveDialog';
import { sessionErrorText, type SessionRefusal } from './sessionErrors';
import type { ChatSession } from './sessionTypes';
import type { ForkOutcome } from './useFork';
import { folderName, useStartFolders } from './useStartFolders';

interface ForkDialogProps {
  session: ChatSession;
  sending: boolean;
  /** The name to propose; '' for the source's name with "(fork)". */
  name: string;
  /** Opens the conversation an earlier sending of this request made. */
  onOpenMade: (sessionId: number) => void;
  submit: (input: { title?: string; cwd?: string }) => Promise<ForkOutcome | null>;
  onForked: (session: ChatSession) => void;
  onClose: () => void;
}

const TITLE_MAX = 200;

/** Undefined while it is being counted; null when it could not be. */
function useUncommitted(sessionId: number): number | null | undefined {
  const [count, setCount] = useState<number | null | undefined>(undefined);
  useEffect(() => {
    let cancelled = false;
    callApiWithStatus('GET /api/sessions/:id/fork-preview', { params: { id: String(sessionId) } })
      .then(({ status, body }) => { if (!cancelled) setCount(status === 200 ? (body as { uncommitted: number | null }).uncommitted : null); })
      .catch(() => { if (!cancelled) setCount(null); });
    return () => { cancelled = true; };
  }, [sessionId]);
  return count;
}

/** The name and folder of the conversation that is about to be forked. */
export default function ForkDialog({ session, name, sending, submit, onForked, onOpenMade, onClose }: ForkDialogProps) {
  const { t } = useTranslation(['chat', 'common']);
  const isMobile = useIsMobile();
  const [proposed] = useState(() => name.replace(/\s+/g, ' ').trim() || t('fork.defaultName', { name: session.title ?? t('untitled', { number: session.number }) }));
  // Not cut in the middle of a character that takes two units.
  const [title, setTitle] = useState(() => proposed.slice(0, TITLE_MAX).replace(/[\uD800-\uDBFF]$/, ''));
  const [cwd, setCwd] = useState(session.cwd);
  const [error, setError] = useState<{ refusal: SessionRefusal } | { folderGone: true } | null>(null);
  const start = useStartFolders(session.projectId, session.serverName);
  const uncommitted = useUncommitted(session.id);
  const titleRef = useRef<HTMLInputElement>(null);
  const titleId = useId();
  const folderId = useId();
  const others = start.folders.filter((folder) => folder.cwd !== session.cwd);
  const elsewhere = cwd !== session.cwd;
  const loading = start.loading || start.foldersLoading;
  // An earlier sending of this dialog, whose answer was lost, made a conversation that asked for something else.
  const madeId = error && 'refusal' in error && error.refusal.code === 'id_reused' ? error.refusal.sessionId : undefined;
  const listError = start.refusal ? sessionErrorText(t, start.refusal) : start.error;

  const fork = async () => {
    setError(null);
    const outcome = await submit({ title: title.trim() || undefined, cwd: elsewhere ? cwd : undefined });
    if (!outcome) return;
    if ('session' in outcome) { onForked(outcome.session); return; }
    const { code } = outcome.refusal;
    if (elsewhere && (code === 'outside_project' || code === 'folder_unavailable')) {
      setCwd(session.cwd);
      setError({ folderGone: true });
      start.refresh();
      return;
    }
    setError({ refusal: outcome.refusal });
  };

  return (
    <ResponsiveDialog mobile={isMobile} title={t('fork.title')} onClose={onClose} initialFocusRef={titleRef} maxWidth={440}>
      <form className="fork-form" onSubmit={(e) => { e.preventDefault(); void fork(); }}>
        <FormField label={t('name')} htmlFor={titleId} hint={proposed.length > TITLE_MAX ? t('fork.nameCut', { max: TITLE_MAX }) : undefined}>
          <FormInput id={titleId} ref={titleRef} value={title} onChange={(e) => setTitle(e.target.value)} maxLength={TITLE_MAX} />
        </FormField>
        <FormField label={t('folder')} htmlFor={folderId}>
          <FormSelect id={folderId} value={cwd} title={cwd} onChange={(e) => setCwd(e.target.value)} aria-busy={loading}>
            <option value={session.cwd}>{t('fork.sameFolder', { folder: folderName(session.cwd, start.folders) })}</option>
            {others.map((folder) => (
              <option key={folder.cwd} value={folder.cwd} title={folder.cwd}>{folderName(folder.cwd, start.folders)}</option>
            ))}
          </FormSelect>
        </FormField>
        <div className="fork-notes" aria-live="polite">
          {loading && <p>{t('fork.loadingFolders')}</p>}
          {!loading && !listError && others.length === 0 && <p>{t('fork.noWorktrees')}</p>}
          <p>{t(elsewhere ? 'fork.mayDiffer' : 'fork.sharedFiles')}</p>
          {elsewhere && uncommitted === null && <p>{t('fork.uncommittedUnknown')}</p>}
          {elsewhere && typeof uncommitted === 'number' && uncommitted > 0 && <p>{t('fork.uncommitted', { count: uncommitted })}</p>}
        </div>
        {listError && (
          <Notice tone="warning" action={<Button type="button" size="sm" onClick={start.refresh}>{t('retry')}</Button>}>
            {t('fork.foldersFailed', { reason: listError })}
          </Notice>
        )}
        {madeId !== undefined && (
          <Notice tone="warning" role="alert" action={<Button type="button" size="sm" onClick={() => onOpenMade(madeId)}>{t('fork.openMade')}</Button>}>
            {t('fork.madeBefore')}
          </Notice>
        )}
        {error && madeId === undefined && (
          <Notice tone="danger" role="alert">
            {'folderGone' in error ? t('fork.folderGone') : sessionErrorText(t, error.refusal)}
          </Notice>
        )}
        <div className="fork-actions">
          <Button type="button" onClick={onClose}>{t('common:actions.cancel')}</Button>
          <Button type="submit" variant="primary" loading={sending}>{t('fork.submit')}</Button>
        </div>
      </form>
    </ResponsiveDialog>
  );
}
