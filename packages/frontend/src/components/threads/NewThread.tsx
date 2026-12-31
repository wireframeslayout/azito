import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useLocation, useNavigate } from 'react-router-dom';
import { useProjectRail } from '../../hooks/useProjectRail';
import { useToast } from '../../hooks/useToast';
import { useWorkspaceCatalog } from '../../hooks/useWorkspaceCatalog';
import { isGlobalPagePath, paths } from '../../paths';
import NewKindToggle from '../automations/NewKindToggle';
import AfterEarlierSend, { type EarlierSendWording } from '../chat/AfterEarlierSend';
import { createThread, type Created, type MadeConversation, type NewSession } from '../chat/createSession';
import NewChatForm from '../chat/NewChatForm';
import { sendWithoutView } from '../chat/sendWithoutView';
import type { SessionRefusal } from '../chat/sessionErrors';
import { useOpenThread } from '../frame/next/useOpenThread';
import { loadDraft } from '../transcript/transcriptDrafts';
import { revealUnusual } from '../../lib/unusualCharacters';
import { Button, LoadingState, Notice, VisibleText } from '../ui';
import {
  dropSentIssueTarget, keepPlace, keepProject, keptProjectId, NEW_THREAD_DRAFT as DRAFT_KEY, noteTextRemovedElsewhere, removeIssueTarget, requestsReceived, useIssueTarget,
} from './newThreadDraft';
import { initialChoice, loadNewThreadChoice, saveNewThreadChoice, type NewThreadChoice } from './newThreadChoice';
import ProjectChoice from './ProjectChoice';
import '../chat/chat.css';
import './newThread.css';

/** `projectId` null: the one the text was written for is gone, and another is asked for. */
type Choice = Omit<NewThreadChoice, 'projectId'> & { projectId: number | null };

interface NewThreadProps {
  /** A project the form was asked for from, and a folder of one of its servers: chosen once, then `onPlaceTaken`. */
  projectId?: number;
  serverName?: string;
  cwd?: string;
  isVisible: boolean;
  onPlaceTaken: () => void;
  /** The thread and its conversation are made; not called once the form is gone. */
  onMade: (thread: { threadId: number; sessionId: number }, title: string | null) => void;
  onCancel: () => void;
  /** An automation is to be made instead, of the project chosen here. */
  onAutomation: (projectId: number | undefined) => void;
}

/** A title is one line, shows what cannot be seen, and is cut between characters at what the hub takes. */
function boundedTitle(value: string): string {
  let result = '';
  for (const character of revealUnusual(value.replace(/\s+/g, ' ').trim())) {
    if (result.length + character.length > 200) break;
    result += character;
  }
  return result || 'Issue';
}

/**
 * What is chosen to begin with. A text keeps the project it was written for: when that one is gone, none is chosen
 * (`projectId` null). Null altogether while there are no projects.
 */
function firstChoice(recentIds: readonly number[], projectIds: readonly number[]): Choice | null {
  const saved = loadNewThreadChoice();
  const kept = loadDraft(DRAFT_KEY) === '' ? undefined : keptProjectId() ?? saved?.projectId;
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

function NewThreadForm({ projectId, serverName, cwd, isVisible, onPlaceTaken, onMade, onCancel, onAutomation, wording, initialRefusal }: NewThreadProps & { wording: EarlierSendWording; initialRefusal: SessionRefusal | null }) {
  const { t } = useTranslation(['workspace', 'chat', 'common']);
  const { allProjects, projectsLoaded, error, refresh } = useWorkspaceCatalog();
  const { recentIds } = useProjectRail();
  const { t: tChat } = useTranslation('chat');
  const { showToast } = useToast();
  const openThread = useOpenThread();
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const [choice, setChoice] = useState<Choice | null>(null);
  const { target: issue, request: issueRequest } = useIssueTarget();
  const root = useRef<HTMLDivElement>(null);
  /** The request is on its way: what goes with it cannot be taken away. */
  const [sending, setSending] = useState(false);
  // Kept as soon as it is chosen: a form opened anew for what was written must not go to another project.
  const choose = (next: NewThreadChoice) => {
    setChoice(next);
    saveNewThreadChoice(next);
    // Also with what is written: the form keeps it there only once that project's folders are read.
    keepProject(next.projectId);
  };
  // Taking the form back gives up the issue with it; what is written stays.
  const cancel = () => {
    removeIssueTarget();
    onCancel();
  };
  // Decided once: a project that goes away is not silently replaced by another.
  if (!choice && projectsLoaded) {
    const first = firstChoice(recentIds, allProjects.map((project) => project.id));
    if (first) setChoice(first);
  }
  /** The folder last asked for; `nth` makes the form anew, so that it takes it. */
  const [asked, setAsked] = useState<{ nth: number; projectId?: number; place?: { serverName: string; cwd?: string } }>({ nth: 0 });
  useEffect(() => {
    if (projectId === undefined || !projectsLoaded) return;
    setChoice({ projectId, cross: false });
    saveNewThreadChoice({ projectId, cross: false });
    if (serverName === undefined) keepProject(projectId);
    else {
      keepPlace(projectId, serverName, cwd ?? '');
      setAsked((previous) => ({ nth: previous.nth + 1, projectId, place: { serverName, cwd } }));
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
            <Button size="sm" onClick={cancel}>{t('common:actions.cancel')}</Button>
          </div>
        </div>
      </div>
    );
  }
  const current = { projectId: choice.projectId, cross: choice.cross };

  // The title of the issue is the title of the thread: the two come and go together.
  const reference = issue && { ...issue, title: boundedTitle(issue.title) };

  /** How many requests had arrived when the person sent this: not counted anew when it is sent again by itself. */
  let requestsAtSend: number | undefined;
  const create = async (input: NewSession): Promise<Created> => {
    requestsAtSend ??= requestsReceived();
    setSending(true);
    try {
      return await createThread(current.cross ? null : input.projectId, input, reference ? { title: reference.title, issueReference: reference } : {});
    } catch {
      return { refusal: { error: t('newThread.unknown') } };
    } finally {
      setSending(false);
    }
  };

  const created = async (session: MadeConversation, title: string | null) => {
    // Another new thread has been asked for since: the screen is that one's now.
    const superseded = requestsReceived() !== requestsAtSend;
    // Not over the choice of what has been written for the next one since.
    if (!superseded && loadDraft(DRAFT_KEY) === '') saveNewThreadChoice(current);
    if (issue) dropSentIssueTarget(issueRequest);
    // A conversation made with its thread is in it.
    const thread = { threadId: session.taskId!, sessionId: session.id };
    const away = superseded || !mounted.current || !shown.current;
    if (mounted.current && !superseded) onMade(thread, title);
    if (mounted.current && superseded) {
      // The send has cleared what was kept of the draft: the folder asked for since is kept again, and the form is made anew.
      setAsked((previous) => {
        if (previous.place && previous.projectId !== undefined) keepPlace(previous.projectId, previous.place.serverName, previous.place.cwd ?? '');
        return { ...previous, nth: previous.nth + 1 };
      });
    }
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

  const kind = current.cross ? 'cross' : 'project';
  return (
    <div className="new-thread" ref={root}>
      <NewKindToggle value="thread" onChange={() => { if (!sending) onAutomation(current.projectId); }} />
      <NewChatForm
        key={asked.nth}
        askedPlace={asked.place}
        projectId={current.projectId}
        draftKey={DRAFT_KEY}
        create={create}
        createScope={reference ? JSON.stringify([kind, reference.url ?? `${reference.provider}:${reference.ref}`, reference.title]) : kind}
        place={(
          <>
            {reference && (
              <div className="new-thread-issue" role="group" aria-label={t('newThread.issueReference')}>
                <span>{t('newThread.issueReference')}: <VisibleText text={`${reference.ref ?? reference.url} · ${reference.title}`} /></span>
                <Button type="button" size="sm" aria-label={t('newThread.removeIssueReference')} aria-disabled={sending || undefined} onClick={() => {
                  if (sending) return;
                  removeIssueTarget();
                  // The button goes away: the keyboard goes to where one writes.
                  root.current?.querySelector('textarea')?.focus();
                }}>{t('common:actions.remove')}</Button>
              </div>
            )}
            {place}
          </>
        )}
        earlierSend={wording}
        initialRefusal={initialRefusal}
        onCreated={(session, title) => void created(session, title)}
        onCancel={cancel}
        onRemovedElsewhere={noteTextRemovedElsewhere}
      />
    </div>
  );
}
