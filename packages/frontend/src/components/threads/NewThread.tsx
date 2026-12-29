import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useLocation, useNavigate } from 'react-router-dom';
import { useProjectRail } from '../../hooks/useProjectRail';
import { useToast } from '../../hooks/useToast';
import { useWorkspaceCatalog } from '../../hooks/useWorkspaceCatalog';
import { isGlobalPagePath, paths } from '../../paths';
import { createThread, type Created, type NewSession } from '../chat/createSession';
import NewChatForm from '../chat/NewChatForm';
import type { ChatSession } from '../chat/sessionTypes';
import { useOpenThread } from '../frame/next/useOpenThread';
import { Button, LoadingState, Notice, Spinner } from '../ui';
import { initialChoice, loadNewThreadChoice, saveNewThreadChoice, type NewThreadChoice } from './newThreadChoice';
import ProjectChoice from './ProjectChoice';
import '../chat/chat.css';
import './newThread.css';

/** The send under way, also that of a form closed since: a second one would make a second thread. */
let underWay: Promise<void> | null = null;

/** Waits out a send that was under way when this form came up. */
function useEarlierSend(): boolean {
  const [earlier, setEarlier] = useState(() => underWay);
  useEffect(() => {
    if (!earlier) return;
    let gone = false;
    void earlier.then(() => { if (!gone) setEarlier(null); });
    return () => { gone = true; };
  }, [earlier]);
  return earlier !== null;
}

const holdWhileSending = (sending: Promise<void>): void => {
  underWay = sending;
  void sending.finally(() => { if (underWay === sending) underWay = null; });
};

interface NewThreadProps {
  /** A project the form was asked for from: chosen once, then `onProjectTaken`. */
  projectId?: number;
  isVisible: boolean;
  onProjectTaken: () => void;
  /** The thread and its conversation are made; not called once the form is gone. */
  onMade: (thread: { threadId: number; sessionId: number }, title: string | null) => void;
  onCancel: () => void;
}

/** Starts a thread from what one says to it: the thread and its first conversation are made in one request. */
export default function NewThread({ projectId, isVisible, onProjectTaken, onMade, onCancel }: NewThreadProps) {
  const { t } = useTranslation(['workspace', 'chat', 'common']);
  const { allProjects, projectsLoaded, error, refresh } = useWorkspaceCatalog();
  const { recentIds } = useProjectRail();
  const { showToast } = useToast();
  const openThread = useOpenThread();
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const waiting = useEarlierSend();
  const [choice, setChoice] = useState<NewThreadChoice | null>(null);
  // Decided once: a project that goes away is not silently replaced by another.
  if (!choice && projectsLoaded) {
    const first = initialChoice(loadNewThreadChoice(), recentIds, allProjects.map((project) => project.id));
    if (first) setChoice(first);
  }
  useEffect(() => {
    if (projectId === undefined || !projectsLoaded) return;
    setChoice({ projectId, cross: false });
    onProjectTaken();
  }, [projectId, projectsLoaded]);

  // Read when the answer comes, which may be long after the send.
  const shown = useRef(isVisible);
  shown.current = isVisible && !isGlobalPagePath(pathname);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  if (waiting) {
    return (
      <div className="new-thread">
        <div className="chat-new">
          <h2 className="chat-new-title">{t('chat:newHeading')}</h2>
          <p className="new-thread-sending" role="status"><Spinner size={14} />{t('newThread.sending')}</p>
          <p className="chat-hint">{t('newThread.sendingHint')}</p>
          <div className="chat-new-settings"><Button size="sm" onClick={onCancel}>{t('common:actions.close')}</Button></div>
        </div>
      </div>
    );
  }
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

  const create = async (input: NewSession): Promise<Created> => {
    try {
      const made = await createThread(choice.cross ? null : input.projectId, input);
      return 'unread' in made ? { refusal: { error: t('newThread.unread') } } : made;
    } catch {
      return { refusal: { error: t('newThread.unknown') } };
    }
  };

  const created = (session: ChatSession, title: string | null) => {
    saveNewThreadChoice(choice);
    // A conversation made with its thread is in it.
    const thread = { threadId: session.taskId!, sessionId: session.id };
    if (mounted.current) onMade(thread, title);
    if (mounted.current && shown.current) return;
    showToast(t('newThread.made'), { action: { label: t('newThread.open'), onClick: () => openThread({ ...thread, title }) } });
  };

  const place = (
    <>
      <ProjectChoice
        variant="chip"
        value={choice.projectId}
        cross={{ selected: choice.cross, onSelect: () => setChoice({ ...choice, cross: true }) }}
        onChange={(chosen) => setChoice({ projectId: chosen, cross: false })}
      />
      {choice.cross && (
        <span className="new-thread-run">
          <span>{t('newThread.runProject')}</span>
          <ProjectChoice variant="chip" label={t('newThread.runProject')} value={choice.projectId} onChange={(chosen) => setChoice({ projectId: chosen, cross: true })} />
        </span>
      )}
    </>
  );

  return (
    <div className="new-thread">
      <NewChatForm
        projectId={choice.projectId}
        draftKey="new-thread"
        create={create}
        createScope={choice.cross ? 'cross' : 'project'}
        place={place}
        onSending={holdWhileSending}
        onCreated={created}
        onCancel={onCancel}
      />
    </div>
  );
}
