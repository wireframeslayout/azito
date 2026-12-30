import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useLocation, useNavigate } from 'react-router-dom';
import { useProjectRail } from '../../hooks/useProjectRail';
import { useToast } from '../../hooks/useToast';
import { useWorkspaceCatalog } from '../../hooks/useWorkspaceCatalog';
import { isGlobalPagePath, paths } from '../../paths';
import AfterEarlierSend, { type EarlierSendWording } from '../chat/AfterEarlierSend';
import { createThread, type Created, type MadeConversation, type NewSession } from '../chat/createSession';
import { loadDraftChoices, saveDraftChoices } from '../chat/draftChoices';
import NewChatForm from '../chat/NewChatForm';
import { sendWithoutView } from '../chat/sendWithoutView';
import type { SessionRefusal } from '../chat/sessionErrors';
import { useOpenThread } from '../frame/next/useOpenThread';
import { loadDraft } from '../transcript/transcriptDrafts';
import { revealUnusual } from '../../lib/unusualCharacters';
import { Button, LoadingState, Notice } from '../ui';
import { initialChoice, loadNewThreadChoice, saveNewThreadChoice, type NewThreadChoice } from './newThreadChoice';
import ProjectChoice from './ProjectChoice';
import '../chat/chat.css';
import './newThread.css';

/** `projectId` null: the one the text was written for is gone, and another is asked for. */
type Choice = Omit<NewThreadChoice, 'projectId'> & { projectId: number | null };

interface NewThreadProps {
  requestNonce?: number;
  clearIssueReference?: boolean;
  /** A project the form was asked for from, and a folder of one of its servers: chosen once, then `onPlaceTaken`. */
  projectId?: number;
  serverName?: string;
  cwd?: string;
  issueReference?: { provider?: 'github' | 'gitlab'; ref?: string; url?: string; title: string };
  isVisible: boolean;
  onPlaceTaken: () => void;
  onReferenceTaken?: () => void;
  onReferenceRemoved?: () => void;
  /** The thread and its conversation are made; not called once the form is gone. */
  onMade: (thread: { threadId: number; sessionId: number }, title: string | null) => void;
  onCancel: () => void;
}

/** The key of what is written in the form. */
const DRAFT_KEY = 'new-thread';
const boundedTitle = (value: string) => {
  let result = '';
  for (const character of revealUnusual(value.trim())) {
    if (result.length + character.length > 200) break;
    result += character;
  }
  return result || 'Issue';
};

/**
 * What is chosen to begin with. A text keeps the project it was written for: when that one is gone, none is chosen
 * (`projectId` null). Null altogether while there are no projects.
 */
function firstChoice(recentIds: readonly number[], projectIds: readonly number[]): Choice | null {
  const saved = loadNewThreadChoice();
  const kept = loadDraft(DRAFT_KEY) === '' ? undefined : loadDraftChoices(DRAFT_KEY)?.projectId ?? saved?.projectId;
  if (kept === undefined || projectIds.length === 0) return initialChoice(saved, recentIds, projectIds);
  return { projectId: projectIds.includes(kept) ? kept : null, cross: saved?.cross ?? false };
}

/** Starts a thread from what one says to it: the thread and its first conversation are made in one request. */
export default function NewThread(props: NewThreadProps) {
  const { t } = useTranslation('workspace');
  const wording = { sending: t('newThread.sending'), hint: t('newThread.sendingHint'), failed: (reason: string) => t('newThread.failed', { reason }) };
  return (
    <AfterEarlierSend draftKey={DRAFT_KEY} wording={wording} onCancel={props.onCancel} className="new-thread">
      {(failed) => <NewThreadForm {...props} wording={wording} initialRefusal={failed} />}
    </AfterEarlierSend>
  );
}

function NewThreadForm({ requestNonce, clearIssueReference, projectId, serverName, cwd, issueReference: requestedReference, isVisible, onPlaceTaken, onReferenceTaken, onReferenceRemoved, onMade, onCancel, wording, initialRefusal }: NewThreadProps & { wording: EarlierSendWording; initialRefusal: SessionRefusal | null }) {
  const { t } = useTranslation(['workspace', 'chat', 'common']);
  const { allProjects, projectsLoaded, error, refresh } = useWorkspaceCatalog();
  const { recentIds } = useProjectRail();
  const { t: tChat } = useTranslation('chat');
  const { showToast } = useToast();
  const openThread = useOpenThread();
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const [choice, setChoice] = useState<Choice | null>(null);
  const savedDraft = loadDraftChoices(DRAFT_KEY);
  const savedIssue = savedDraft?.issueReference;
  const [issueReference, setIssueReference] = useState(clearIssueReference ? undefined : requestedReference ?? savedIssue);
  const [threadTitle, setThreadTitle] = useState(clearIssueReference ? undefined : requestedReference?.title ?? savedDraft?.title ?? savedIssue?.title);
  const lastReference = useRef(requestedReference);
  const lastRequestNonce = useRef(requestNonce);
  const initialReferencePersisted = useRef(false);
  useEffect(() => {
    const newRequest = requestNonce !== undefined && requestNonce !== lastRequestNonce.current;
    const changedReference = requestedReference !== undefined && requestedReference !== lastReference.current;
    const explicitInitialClear = clearIssueReference && !initialReferencePersisted.current;
    if (!newRequest && !changedReference && !explicitInitialClear && (!requestedReference || initialReferencePersisted.current)) return;
    initialReferencePersisted.current = true;
    lastRequestNonce.current = requestNonce;
    lastReference.current = requestedReference;
    setIssueReference(requestedReference);
    setThreadTitle(requestedReference?.title);
    const kept = loadDraftChoices(DRAFT_KEY);
    saveDraftChoices(DRAFT_KEY, { projectId: kept?.projectId ?? projectId ?? 1, serverName: kept?.serverName ?? '', cwd: kept?.cwd ?? '',
      settings: kept?.settings, message: kept?.message ?? loadDraft(DRAFT_KEY), issueReference: requestedReference, title: requestedReference?.title });
    if (requestedReference) onReferenceTaken?.();
  }, [requestNonce, clearIssueReference, requestedReference, onReferenceTaken, projectId]);
  useEffect(() => {
    if (!issueReference || !choice?.projectId) return;
    const kept = loadDraftChoices(DRAFT_KEY);
    saveDraftChoices(DRAFT_KEY, { projectId: choice.projectId, serverName: kept?.serverName ?? '', cwd: kept?.cwd ?? '', settings: kept?.settings,
      message: kept?.message ?? loadDraft(DRAFT_KEY), issueReference, title: threadTitle });
  }, [issueReference, threadTitle, choice?.projectId]);
  // Kept as soon as it is chosen: a form opened anew for what was written must not go to another project.
  const choose = (next: NewThreadChoice) => {
    setChoice(next);
    saveNewThreadChoice(next);
    // Also with what is written: the form keeps it there only once that project's folders are read.
    if (loadDraft(DRAFT_KEY) === '') return;
    const kept = loadDraftChoices(DRAFT_KEY);
    // The server and the folder are that project's: they stay where only the kind of thread changed.
    if (kept?.projectId === next.projectId) return;
    saveDraftChoices(DRAFT_KEY, { ...kept, projectId: next.projectId, serverName: '', cwd: '', settings: kept?.settings,
      message: kept?.message ?? loadDraft(DRAFT_KEY) });
  };
  // Decided once: a project that goes away is not silently replaced by another.
  if (!choice && projectsLoaded) {
    const first = firstChoice(recentIds, allProjects.map((project) => project.id));
    if (first) setChoice(first);
  }
  /** The folder last asked for; `nth` makes the form anew, so that it takes it. */
  const [asked, setAsked] = useState<{ nth: number; place?: { serverName: string; cwd?: string } }>({ nth: 0 });
  useEffect(() => {
    if (projectId === undefined || !projectsLoaded) return;
    setChoice({ projectId, cross: false });
    if (serverName !== undefined) {
      // Only the place changes: what is written and chosen for the agent stays.
      const kept = loadDraftChoices(DRAFT_KEY);
      saveDraftChoices(DRAFT_KEY, { ...kept, projectId, serverName, cwd: cwd ?? '', settings: kept?.settings,
        message: kept?.message ?? loadDraft(DRAFT_KEY) });
      setAsked((previous) => ({ nth: previous.nth + 1, place: { serverName, cwd } }));
    }
    onPlaceTaken();
  }, [projectId, serverName, cwd, projectsLoaded]);

  // Read when the answer comes, which may be long after the send.
  const shown = useRef(isVisible);
  shown.current = isVisible && !isGlobalPagePath(pathname);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  if (!choice) {
    if (!projectsLoaded && error) {
      return (
        <div className="new-thread">
          <Notice tone="danger" role="alert" action={<Button type="button" size="sm" onClick={() => void refresh()}>{t('chat:retry')}</Button>}>
            {t('thread.projectsFailed')}
          </Notice>
        </div>
      );
    }
    if (!projectsLoaded || allProjects.length > 0) return <LoadingState />;
    return (
      <div className="new-thread">
        <div className="chat-new">
          <h2 className="chat-new-title">{t('chat:newHeading')}</h2>
          <Notice tone="warning" action={<Button type="button" size="sm" onClick={() => navigate(paths.projectNew())}>{t('newThread.createProject')}</Button>}>
            {t('newThread.noProjects')}
          </Notice>
        </div>
      </div>
    );
  }

  if (choice.projectId === null) {
    return (
      <div className="new-thread">
        <div className="chat-new">
          <h2 className="chat-new-title">{t('chat:newHeading')}</h2>
          <p className="chat-hint">{t('newThread.chooseAgain')}</p>
          <div className="chat-new-settings">
            <ProjectChoice variant="chip" value={null} onChange={(chosen) => choose({ projectId: chosen, cross: choice.cross })} />
            <Button size="sm" onClick={onCancel}>{t('common:actions.cancel')}</Button>
          </div>
        </div>
      </div>
    );
  }
  const current = { projectId: choice.projectId, cross: choice.cross };

  const create = async (input: NewSession): Promise<Created> => {
    try {
      return await createThread(current.cross ? null : input.projectId, input, {
        ...(threadTitle ? { title: boundedTitle(threadTitle) } : {}),
        ...(issueReference ? { issueReference: { ...issueReference, title: boundedTitle(issueReference.title) } } : {}),
      });
    } catch {
      return { refusal: { error: t('newThread.unknown') } };
    }
  };

  const created = async (session: MadeConversation, title: string | null) => {
    // Not over the choice of what has been written for the next one since.
    if (loadDraft(DRAFT_KEY) === '') saveNewThreadChoice(current);
    // A conversation made with its thread is in it.
    const thread = { threadId: session.taskId!, sessionId: session.id };
    const away = !mounted.current || !shown.current;
    if (mounted.current) onMade(thread, title);
    if (!away) return;
    // No view of the conversation is drawn to send its first message.
    const sent = await sendWithoutView(session.id, tChat);
    showToast(t(sent ? 'newThread.made' : 'newThread.notSent'), {
      error: !sent,
      action: { label: t('newThread.open'), onClick: () => openThread({ ...thread, title, focus: true }) },
    });
  };

  const place = (
    <>
      <ProjectChoice
        variant="chip"
        value={current.projectId}
        cross={{ selected: current.cross, onSelect: () => choose({ ...current, cross: true }) }}
        onChange={(chosen) => choose({ projectId: chosen, cross: false })}
      />
      {current.cross && (
        <span className="new-thread-run">
          <span>{t('newThread.runProject')}</span>
          <ProjectChoice variant="chip" label={t('newThread.runProject')} value={current.projectId} onChange={(chosen) => choose({ projectId: chosen, cross: true })} />
        </span>
      )}
    </>
  );

  return (
    <div className="new-thread">
      <NewChatForm
        key={asked.nth}
        askedPlace={asked.place}
        projectId={current.projectId}
        draftKey={DRAFT_KEY}
        create={create}
        createScope={`${current.cross ? 'cross' : 'project'}:${threadTitle ?? 'no-title'}:${issueReference ? (issueReference.url ?? `${issueReference.provider}:${issueReference.ref}`) : 'no-issue'}`}
        place={(
          <>
            {issueReference && (
              <div className="new-thread-run" aria-label={t('newThread.issueReference')}>
                <span>{t('newThread.issueReference')}: {issueReference.ref ?? issueReference.url} · {issueReference.title}</span>
                <Button type="button" size="sm" onClick={() => {
                  setIssueReference(undefined); setThreadTitle(undefined);
                  const kept = loadDraftChoices(DRAFT_KEY);
                  if (kept) saveDraftChoices(DRAFT_KEY, { ...kept, issueReference: undefined, title: undefined });
                  onReferenceRemoved?.();
                }}>{t('common:actions.remove')}</Button>
              </div>
            )}
            {place}
          </>
        )}
        earlierSend={wording}
        initialRefusal={initialRefusal}
        onCreated={(session, title) => void created(session, title)}
        onCancel={onCancel}
      />
    </div>
  );
}
