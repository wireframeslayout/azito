import { useEffect, useId, useLayoutEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { useConfirm } from '../../hooks/useConfirm';
import { loadChatDefaults, saveChatDefaults } from '../../lib/chatDefaults';
import { isImeKey } from '../../lib/ime';
import { isHubRolledBack } from '../../api/hubVersion';
import { enqueue, sendQueued } from '../../lib/chatOutbox';
import { randomUuid } from '../../lib/uuid';
import { useAgentDefinitions } from '../../hooks/useAgentDefinitions';
import { useToast } from '../../hooks/useToast';
import { loadDraft, onDraftRemovedElsewhere, saveDraft } from '../transcript/transcriptDrafts';
import { Icon } from '../ui/Icon';
import { Button, LoadingState, Notice, Spinner } from '../ui';
import { ModelEffortFields, type AgentSettings } from './AgentSettingsFields';
import { createSession, trustFolder, type Created, type MadeConversation, type NewSession } from './createSession';
import AfterEarlierSend, { type EarlierSendWording } from './AfterEarlierSend';
import { loadDraftChoices, saveDraftChoices } from './draftChoices';
import { trackSend } from './draftSend';
import { loadNewRequest, saveNewRequest, type NewRequest } from './newRequest';
import { sessionErrorText, type SessionRefusal } from './sessionErrors';
import { folderName, useStartFolders } from './useStartFolders';

interface NewChatFormProps {
  projectId: number;
  onCreated: (session: MadeConversation, title: string | null) => void;
  /** Absent where the form cannot be closed. */
  onCancel?: () => void;
  /** Where what is written is kept; `new-<projectId>` when absent. */
  draftKey?: string;
  /** Makes the conversation; `POST /api/sessions` when absent. */
  create?: (input: NewSession) => Promise<Created>;
  /** What else decides what `create` makes: another one is another request. */
  createScope?: string;
  /** What is said of a send that outlives its form, where "conversation" is not the word for what it makes. */
  earlierSend?: EarlierSendWording;
  /** Why an earlier send of this draft failed, where it was waited out outside the form. */
  initialRefusal?: SessionRefusal | null;
  /**
   * Beside the server and the folder, in every state of the form: what is there chooses what the form is for, so the form
   * stays as it is while that project's folders are read or when it has none.
   */
  place?: ReactNode;
  /** The folder the form was asked for from, as kept with the draft. */
  askedPlace?: { serverName: string; cwd?: string };
}

/** The form of a new conversation. A send that goes on after its form is waited out by the next form of the same draft. */
export default function NewChatForm(props: NewChatFormProps) {
  const draftKey = props.draftKey ?? `new-${props.projectId}`;
  return (
    <AfterEarlierSend key={draftKey} draftKey={draftKey} wording={props.earlierSend} onCancel={props.onCancel}>
      {(failed) => <Form {...props} draftKey={draftKey} initialRefusal={failed ?? props.initialRefusal ?? null} />}
    </AfterEarlierSend>
  );
}

/** `initialRefusal`: why an earlier send of this draft failed. */
function Form({ projectId, onCreated, onCancel, draftKey, create = createSession, createScope, earlierSend, initialRefusal, place, askedPlace }: NewChatFormProps & { draftKey: string; initialRefusal: SessionRefusal | null }) {
  const { t } = useTranslation(['chat', 'common']);
  const { showToast } = useToast();
  const confirm = useConfirm();
  const [saved] = useState(() => loadDraftChoices(draftKey));
  const savedPlace = saved?.projectId === projectId ? saved : null;
  const [selectedServer, setSelectedServer] = useState(savedPlace?.serverName ?? '');
  const [cwd, setCwd] = useState(savedPlace?.cwd ?? '');
  const [settings, setSettings] = useState<AgentSettings>(() => saved?.settings ?? loadChatDefaults());
  // What is written before there is a conversation is kept.
  const [message, setWritten] = useState(() => draftKey === 'new-thread' ? saved?.message ?? loadDraft(draftKey) : loadDraft(draftKey));
  /** There is something of this draft to keep the choices with. */
  const [touched, setTouched] = useState(() => saved !== null || message !== '');
  const setMessage = (text: string) => {
    setWritten(text);
    if (draftKey === 'new-thread') {
      const current = loadDraftChoices(draftKey);
      if (text === '') saveDraftChoices(draftKey, current && (current.issueReference || current.title)
        ? { ...current, message: undefined } : null);
      else saveDraftChoices(draftKey, { projectId: current?.projectId ?? projectId, serverName: current?.serverName ?? selectedServer,
        cwd: current?.cwd ?? cwd, settings: current?.settings ?? settings, issueReference: current?.issueReference,
        title: current?.title, message: text });
    } else saveDraft(draftKey, text);
    setTouched(text !== '');
    // Nothing of what was written is left behind in what is kept for it.
    if (text !== '' || (draftKey === 'new-thread' && loadDraftChoices(draftKey)?.issueReference)) return;
    keep(null);
    saveDraftChoices(draftKey, null);
  };
  const [agentOpen, setAgentOpen] = useState(false);
  const { agents } = useAgentDefinitions('worker');
  const [refusal, setRefusal] = useState<SessionRefusal | null>(initialRefusal);
  const [busy, setBusy] = useState(false);
  /** A place was chosen here: what the form was asked for from no longer says where it starts. */
  const [placeChosen, setPlaceChosen] = useState(false);
  // What was chosen for another project is not of this one. What was written stays.
  const [chosenFor, setChosenFor] = useState(projectId);
  if (chosenFor !== projectId) {
    setChosenFor(projectId);
    setSelectedServer('');
    setCwd('');
    setRefusal(null);
    setPlaceChosen(true);
  }
  const start = useStartFolders(projectId, selectedServer);
  const ready = !start.loading && !start.error && start.servers.length > 0;
  // One kept with the draft may be gone since.
  if (ready && selectedServer && !start.servers.some((row) => row.serverName === selectedServer)) setSelectedServer('');
  // Set at once, unlike `busy`: a second press before the next render must not start a second chat.
  const starting = useRef(false);
  /** The request under way or kept: see `newRequest.ts`. */
  const request = useRef<NewRequest | null>(null);
  const keep = (value: NewRequest | null) => {
    request.current = value;
    saveNewRequest(draftKey, value);
  };
  const choose = (next: AgentSettings) => {
    setSettings(next);
    setTouched(true);
  };
  const textRef = useRef<HTMLTextAreaElement>(null);
  const placeRef = useRef<HTMLFieldSetElement>(null);
  // As tall as what is written, up to the limit of the style sheet; then it scrolls.
  useLayoutEffect(() => {
    const element = textRef.current;
    if (!element) return;
    element.style.height = 'auto';
    element.style.height = `${element.scrollHeight}px`;
  }, [message, start.loading]);
  // It takes the place of the list and its button: the focus goes to where one writes.
  // Not from `place`: the person is still choosing there.
  useEffect(() => { if (!start.loading && !placeRef.current?.contains(document.activeElement)) textRef.current?.focus(); }, [start.loading]);
  const panelId = useId();
  const hintId = useId();
  const selected = ready ? start.folders.find((folder) => folder.cwd === cwd) ?? start.folders[0] : undefined;
  const selectedCwd = selected?.cwd;
  // Asked for from a folder a conversation cannot start in: another is offered, and that is said until one is chosen.
  const askedRow = start.servers.find((row) => row.serverName === askedPlace?.serverName);
  const askedMissed = !!askedPlace && !placeChosen && ready && !start.foldersLoading && start.folders.length > 0
    && (!askedRow || (askedPlace.cwd !== undefined && askedPlace.cwd !== askedRow.workingDirectory
      && !start.folders.some((folder) => folder.cwd === askedPlace.cwd)));
  useEffect(() => {
    if (touched && selectedCwd !== undefined) {
      const current = loadDraftChoices(draftKey);
      saveDraftChoices(draftKey, { ...current, projectId, serverName: start.serverName, cwd: selectedCwd, settings,
        ...(draftKey === 'new-thread' ? { message } : {}) });
    }
  }, [touched, draftKey, projectId, start.serverName, selectedCwd, settings, message]);
  // Sent or emptied in another tab of the browser: a form that still holds that text does not send it again.
  const written = useRef(message);
  written.current = message;
  useEffect(() => onDraftRemovedElsewhere(draftKey, (removed) => {
    if (written.current !== removed) return;
    request.current = null;
    setWritten('');
    setTouched(false);
  }), [draftKey]);

  /**
   * The conversation to start with, and the ID it was made under; a folder used for the first time is asked about once.
   * Null when the person says no. The hub is asked also for one it has made already: it takes the settings chosen now while
   * nothing was said to it. The ID is the send's own: what is kept of the draft may be another's by the time of the answer.
   */
  const make = async (input: NewSession, target: string): Promise<{ result: Created; requestId: string } | null> => {
    let { requestId } = input;
    // The conversation an earlier press made has been archived since: asked for anew, once.
    const ask = async (): Promise<Created> => {
      const answered = await create({ ...input, requestId });
      if (!('refusal' in answered) || answered.refusal.code !== 'request_archived') return answered;
      const next = randomUuid();
      // Kept only where what is kept is still this send's: another tab may have written or emptied the draft since.
      if ((loadNewRequest(draftKey) ?? request.current)?.id === requestId) keep({ target, id: next });
      requestId = next;
      return create({ ...input, requestId });
    };
    let result = await ask();
    if ('refusal' in result && result.refusal.code === 'trust_required' && result.refusal.path) {
      const trusted = await confirm({ title: t('trust.title'), message: t('trust.message', { path: result.refusal.path }), confirmLabel: t('trust.confirm') });
      if (!trusted) return null;
      const failed = await trustFolder(input.projectId, input.serverName, result.refusal.path);
      result = failed ? { refusal: failed } : await ask();
    }
    return { result, requestId };
  };

  /** Why it failed, or null. */
  const begin = async (input: NewSession, target: string): Promise<SessionRefusal | null> => {
    const made = await make(input, target);
    if (!made) return null;
    const { result, requestId } = made;
    if (!('session' in result)) return result.refusal;
    const { session } = result;
    saveChatDefaults(settings);
    const text = message.trim();
    // The conversation's view sends it as soon as it opens; it is kept with its ID until the hub has it.
    if (text && !enqueue(session.id, text, requestId)) return { error: isHubRolledBack() ? t('common:hubVersion.refused') : t('errors.cannot_keep') };
    // Only what was sent is cleared: what has been written for this draft since stays.
    if (loadDraft(draftKey).trim() === text) {
      saveDraft(draftKey, '');
      saveDraftChoices(draftKey, null);
    }
    request.current = null;
    if (loadNewRequest(draftKey)?.id === requestId) saveNewRequest(draftKey, null);
    onCreated(session, session.title ?? (text.split('\n')[0] || null));
    // After `onCreated`: where no view is drawn, what it asks for takes the sending on first.
    if (text) sendQueued(session.id);
    return null;
  };

  const submit = async () => {
    if (starting.current || !selected) return;
    starting.current = true;
    setBusy(true);
    setRefusal(null);
    const target = JSON.stringify([createScope, projectId, start.serverName, selected.cwd, message.trim()]);
    // The one kept first: another tab of the browser may have asked with it.
    const known = [loadNewRequest(draftKey), request.current].find((kept) => kept?.target === target);
    const asked = known ?? { target, id: randomUuid() };
    keep(asked);
    const sending = begin({
      requestId: asked.id,
      projectId,
      serverName: start.serverName,
      cwd: selected.isProjectFolder ? undefined : selected.cwd,
      model: settings.model || undefined,
      effort: settings.effort || undefined,
      permissionMode: settings.permissionMode,
    }, target)
      .catch((err: unknown): SessionRefusal => ({ error: err instanceof Error ? err.message : String(err) }))
      .then((failed) => { setRefusal(failed); return failed; });
    trackSend(draftKey, sending, (failed) => {
      const reason = sessionErrorText(t, failed);
      showToast(earlierSend ? earlierSend.failed(reason) : t('earlierSend.failed', { reason }), { error: true });
    });
    await sending;
    starting.current = false;
    setBusy(false);
  };

  // While it is being sent, what goes with it cannot change: a change would be lost with the form's success. Not
  // `disabled`, which drops the focus; a change that is not taken in is put back by React.
  const held = busy ? { 'aria-disabled': true, onChangeCapture: (e: FormEvent) => e.stopPropagation() } : undefined;

  const close = onCancel && <Button size="sm" onClick={onCancel}>{t('common:actions.close')}</Button>;
  const loadError = start.error && (
    <Notice
      tone="danger"
      role="alert"
      action={(
        <div className="chat-actions">
          <Button type="button" size="sm" onClick={start.refresh}>{t('retry')}</Button>
          {!place && close}
        </div>
      )}
    >
      {start.error}
    </Notice>
  );
  const noFolder = !start.loading && !start.error && start.servers.length === 0 && (
    <Notice tone="warning" action={!place && close}>{t('errors.no_project_folder')}</Notice>
  );
  if (!place) {
    if (start.loading) return <LoadingState />;
    if (loadError) return loadError;
    if (noFolder) return noFolder;
  }
  const model = agents.find((agent) => agent.type === 'claude')?.models.find((entry) => entry.id === settings.model)?.label ?? settings.model;
  const chevron = <span className="chat-new-chevron" aria-hidden="true"><Icon name="chevron-down" size={14} /></span>;
  const agentName = `${model || t('modelDefault')}${settings.effort ? ` ・ ${settings.effort}` : ''}`;
  return (
    <form className="chat-new" aria-label={t('new')} onSubmit={(e) => { e.preventDefault(); void submit(); }}>
      <h2 className="chat-new-title">{t('newHeading')}</h2>
      {start.refusal && (
        <Notice tone="danger" role="alert" action={<Button type="button" size="sm" onClick={start.refresh}>{t('retry')}</Button>}>
          {sessionErrorText(t, start.refusal)}
        </Notice>
      )}
      <div className="chat-new-box">
        <textarea
          ref={textRef}
          className="chat-new-text"
          aria-label={t('firstMessage')}
          rows={3}
          value={message}
          readOnly={busy}
          placeholder={t('firstMessagePlaceholder')}
          onChange={(e) => setMessage(e.target.value)}
          onKeyDown={(e) => {
            if (isImeKey(e.nativeEvent) || e.key !== 'Enter' || !(e.metaKey || e.ctrlKey)) return;
            e.preventDefault();
            void submit();
          }}
        />
        <div className="chat-new-box-row">
          <button type="button" className="chat-new-chip" aria-expanded={agentOpen} aria-controls={panelId} onClick={() => setAgentOpen((open) => !open)}>
            <Icon name="chip" size={14} />
            <span className="sr-only">{t('model')}: </span>
            <span className="chat-new-chip-value">{agentName}</span>
            <Icon name="chevron-down" size={14} />
          </button>
          <button type="submit" className="thread-send chat-new-send" aria-label={t('start')} title={t('start')} disabled={!selected || busy} aria-busy={busy}>
            {busy ? <Spinner size={14} /> : <Icon name="arrow-up" size={16} />}
          </button>
        </div>
      </div>
      {agentOpen && (
        <div className="chat-new-panel" id={panelId} {...held}>
          <ModelEffortFields value={settings} onChange={choose} />
        </div>
      )}
      <div className="chat-new-settings" {...held}>
        {place && <fieldset ref={placeRef} className="chat-new-place">{place}</fieldset>}
        {place && start.loading && <span className="chat-new-chip chat-new-fixed" role="status"><Spinner size={14} />{t('common:states.loading')}</span>}
        {ready && (start.servers.length > 1 ? (
          <span className="chat-new-chip chat-new-choice">
            <Icon name="servers" size={14} />
            <select aria-label={t('server')} value={start.serverName} onChange={(e) => { setSelectedServer(e.target.value); setCwd(''); setTouched(true); setPlaceChosen(true); }}>
              {start.servers.map((row) => <option key={row.serverName} value={row.serverName}>{row.serverName}</option>)}
            </select>
            {chevron}
          </span>
        ) : (
          <span className="chat-new-chip chat-new-fixed">
            <Icon name="servers" size={14} />
            <span className="sr-only">{t('server')}: </span>
            {start.serverName}
          </span>
        ))}
        {ready && <span className="chat-new-chip chat-new-choice">
          <Icon name="folder-open" size={14} />
          <select aria-label={t('folder')} title={selected?.cwd} value={selected?.cwd ?? ''} disabled={!selected} aria-busy={start.foldersLoading} onChange={(e) => { setCwd(e.target.value); setTouched(true); setPlaceChosen(true); }}>
            {start.folders.map((folder) => (
              <option key={folder.cwd} value={folder.cwd} title={folder.cwd}>
                {folderName(folder.cwd, start.folders)}{folder.isProjectFolder && folder.branch ? `（${folder.branch}）` : ''}
              </option>
            ))}
          </select>
          {chevron}
        </span>}
        <span className={settings.permissionMode === 'bypassPermissions' ? 'chat-new-chip chat-new-choice is-warning' : 'chat-new-chip chat-new-choice'}>
          <Icon name="lock" size={14} />
          <select
            aria-label={t('permission.label')}
            aria-describedby={hintId}
            value={settings.permissionMode}
            onChange={(e) => choose({ ...settings, permissionMode: e.target.value as AgentSettings['permissionMode'] })}
          >
            <option value="bypassPermissions">{t('permission.bypassPermissions')}</option>
            <option value="default">{t('permission.default')}</option>
          </select>
          {chevron}
        </span>
        {onCancel && <button type="button" className="chat-new-chip chat-new-cancel" onClick={onCancel} disabled={busy}>{t('common:actions.cancel')}</button>}
      </div>
      <p id={hintId} className="chat-hint">{t(`permission.hint.${settings.permissionMode}`)}</p>
      {place && loadError}
      {place && noFolder}
      {askedMissed && <Notice tone="warning" role="status">{t('askedFolderMissing')}</Notice>}
      {refusal && <Notice tone="danger" role="alert">{sessionErrorText(t, refusal)}</Notice>}
    </form>
  );
}
