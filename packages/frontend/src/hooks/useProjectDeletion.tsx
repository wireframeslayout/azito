import { createContext, useCallback, useContext, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';
import type { ProjectLeftBehindView, UnclosedWindowView, UnendedConversationView } from '@azito/contract';
import { callApiWithStatusAt } from '../api/contractClient';
import Modal from '../components/Modal';
import DeletionRefused from '../components/projectDeletion/DeletionRefused';
import DeletionLeftBehind from '../components/projectDeletion/DeletionLeftBehind';
import { Button } from '../components/ui';
import { errorMessageOf } from '../lib/apiResult';
import { notifyProjectDeleted, notifyProjectsChanged } from '../lib/projectsChanged';
import { useConfirmWithAutomations } from './useConfirmWithAutomations';
import { useCrossProjectNavigation } from './useCrossProjectNavigation';
import { useToast } from './useToast';

/** What the dialog says of a deletion: why it was refused, or what it left. */
type Outcome =
  | { kind: 'refused'; projectId: number; code: string; reason: string; conversations: UnendedConversationView[]; windows: UnclosedWindowView[] }
  | { kind: 'left'; leftBehind: ProjectLeftBehindView };

interface ProjectDeletion {
  /** Asks the person, then deletes. */
  deleteProject(projectId: number): Promise<void>;
  /** The project a deletion is under way of, which may take a while. */
  deletingId: number | null;
  /** The deletion under way has been long enough to be said to be waiting. */
  waiting: boolean;
}

const ProjectDeletionContext = createContext<ProjectDeletion | null>(null);

/** Must be called under {@link ProjectDeletionProvider}. */
export function useProjectDeletion(): ProjectDeletion {
  const ctx = useContext(ProjectDeletionContext);
  if (!ctx) throw new Error('useProjectDeletion must be used within ProjectDeletionProvider');
  return ctx;
}

/** Mounted once (in Layout): the project's page is gone by the time the person reads what its deletion left. */
export function ProjectDeletionProvider({ children }: { children: ReactNode }) {
  const { t } = useTranslation(['projects', 'common']);
  const navigate = useNavigate();
  const confirmWithAutomations = useConfirmWithAutomations();
  const { openChat, openTerminal } = useCrossProjectNavigation();
  const { showToast } = useToast();
  const [deletingId, setDeletingId] = useState<number | null>(null);
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const [waiting, setWaiting] = useState(false);
  const underWay = useRef(false);

  const request = useCallback(async (projectId: number, evenIfUnreachable: boolean) => {
    underWay.current = true;
    setDeletingId(projectId);
    setOutcome(null);
    // What is at work is let end, which may take a while.
    const slow = setTimeout(() => setWaiting(true), 1000);
    const failed = (error: string) => showToast(t('common:errors.deleteFailed', { error }), { error: true });
    try {
      const { status, body } = await callApiWithStatusAt('DELETE /api/projects/:id', `/projects/${projectId}`, { body: { evenIfUnreachable } });
      if (status === 200 && 'ok' in body) {
        notifyProjectsChanged();
        notifyProjectDeleted(projectId);
        if (body.leftBehind) return setOutcome({ kind: 'left', leftBehind: body.leftBehind });
        showToast(t('settings.danger.deleted'));
        return navigate('/', { replace: true });
      }
      const reason = errorMessageOf(body) ?? String(status);
      if (status !== 409 || !('conversations' in body) || !body.conversations) return failed(reason);
      setOutcome({ kind: 'refused', projectId, code: body.code, reason, conversations: body.conversations, windows: body.windows ?? [] });
    } catch (err) {
      failed(err instanceof Error ? err.message : String(err));
    } finally {
      clearTimeout(slow);
      setWaiting(false);
      underWay.current = false;
      setDeletingId(null);
    }
  }, [navigate, showToast, t]);

  const deleteProject = useCallback(async (projectId: number) => {
    if (underWay.current) return;
    const ok = await confirmWithAutomations(
      { title: t('settings.danger.deleteConfirm'), message: t('settings.danger.deleteConfirmMessage'), danger: true },
      { effect: 'deleted', projectId },
    );
    if (ok && !underWay.current) await request(projectId, false);
  }, [confirmWithAutomations, request, t]);

  const close = useCallback(() => {
    if (outcome?.kind === 'left') navigate('/', { replace: true });
    setOutcome(null);
  }, [navigate, outcome]);

  return (
    <ProjectDeletionContext.Provider value={{ deleteProject, deletingId, waiting }}>
      {children}
      {outcome && <Modal
        title={t(outcome.kind === 'left' ? 'settings.danger.leftBehind.title' : 'settings.danger.refused.title')}
        open
        onClose={close}
        maxWidth={560}
        hideCancel
        actions={
          <>
            <Button variant={outcome.kind === 'left' ? 'primary' : 'default'} onClick={close}>{t('common:actions.close')}</Button>
            {outcome.kind === 'refused' && outcome.code === 'conversations_unreachable' && (
              <Button variant="danger" onClick={() => void request(outcome.projectId, true)}>{t('settings.danger.refused.deleteWithoutChecking')}</Button>
            )}
          </>
        }
      >
        {outcome.kind === 'refused' && (
          <DeletionRefused
            code={outcome.code}
            reason={outcome.reason}
            conversations={outcome.conversations}
            windows={outcome.windows}
            onOpenWindow={(w) => { setOutcome(null); openTerminal({ serverName: w.serverName, windowId: w.windowId!, target: '' }, outcome.projectId); }}
            onOpenChat={(c) => { setOutcome(null); openChat(outcome.projectId, c.sessionId, c.title); }}
            onOpenTerminal={(c) => { setOutcome(null); openTerminal({ serverName: c.serverName, windowId: c.windowId!, target: '' }, outcome.projectId); }}
          />
        )}
        {outcome.kind === 'left' && <DeletionLeftBehind leftBehind={outcome.leftBehind} />}
      </Modal>}
    </ProjectDeletionContext.Provider>
  );
}
