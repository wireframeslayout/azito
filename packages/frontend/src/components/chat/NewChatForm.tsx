import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useConfirm } from '../../hooks/useConfirm';
import { loadChatDefaults, saveChatDefaults } from '../../lib/chatDefaults';
import { isImeKey } from '../../lib/ime';
import { isHubRolledBack } from '../../api/hubVersion';
import { enqueue } from '../../lib/chatOutbox';
import { useAgentDefinitions } from '../../hooks/useAgentDefinitions';
import { loadDraft, saveDraft } from '../transcript/transcriptDrafts';
import { Icon } from '../ui/Icon';
import { Button, LoadingState, Notice, Spinner } from '../ui';
import { ModelEffortFields, type AgentSettings } from './AgentSettingsFields';
import { createSession, trustFolder, type NewSession } from './createSession';
import { sessionErrorText, type SessionRefusal } from './sessionErrors';
import type { ChatSession } from './sessionTypes';
import { folderName, useStartFolders } from './useStartFolders';

interface NewChatFormProps {
  projectId: number;
  onCreated: (session: ChatSession, title: string | null) => void;
  onCancel: () => void;
}

export default function NewChatForm({ projectId, onCreated, onCancel }: NewChatFormProps) {
  const { t } = useTranslation(['chat', 'common']);
  const confirm = useConfirm();
  const [selectedServer, setSelectedServer] = useState('');
  const [cwd, setCwd] = useState('');
  const [settings, setSettings] = useState<AgentSettings>(loadChatDefaults);
  // What is written before there is a conversation is kept for the project.
  const draftKey = `new-${projectId}`;
  const [message, setWritten] = useState(() => loadDraft(draftKey));
  const setMessage = (text: string) => { setWritten(text); saveDraft(draftKey, text); };
  const [agentOpen, setAgentOpen] = useState(false);
  const { agents } = useAgentDefinitions('worker');
  const [refusal, setRefusal] = useState<SessionRefusal | null>(null);
  const [busy, setBusy] = useState(false);
  const start = useStartFolders(projectId, selectedServer);
  // Set at once, unlike `busy`: a second press before the next render must not start a second chat.
  const starting = useRef(false);
  /** A conversation made whose first message could not be kept: the next press uses it instead of making another. */
  const made = useRef<{ input: string; session: ChatSession } | null>(null);
  const textRef = useRef<HTMLTextAreaElement>(null);
  // As tall as what is written, up to the limit of the style sheet; then it scrolls.
  useLayoutEffect(() => {
    const element = textRef.current;
    if (!element) return;
    element.style.height = 'auto';
    element.style.height = `${element.scrollHeight}px`;
  }, [message, start.loading]);
  // It takes the place of the list and its button: the focus goes to where one writes.
  useEffect(() => { if (!start.loading) textRef.current?.focus(); }, [start.loading]);
  const panelId = useId();
  const hintId = useId();
  const selected = start.folders.find((folder) => folder.cwd === cwd) ?? start.folders[0];

  /** The conversation to start with; a folder used for the first time is asked about once. Null when none was made. */
  const make = async (input: NewSession): Promise<ChatSession | null> => {
    const wanted = JSON.stringify(input);
    if (made.current?.input === wanted) return made.current.session;
    let result = await createSession(input);
    if ('refusal' in result && result.refusal.code === 'trust_required' && result.refusal.path) {
      const trusted = await confirm({ title: t('trust.title'), message: t('trust.message', { path: result.refusal.path }), confirmLabel: t('trust.confirm') });
      if (!trusted) return null;
      const failed = await trustFolder(input.projectId, input.serverName, result.refusal.path);
      result = failed ? { refusal: failed } : await createSession(input);
    }
    if (!('session' in result)) { setRefusal(result.refusal); return null; }
    made.current = { input: wanted, session: result.session };
    return result.session;
  };

  const create = async (input: NewSession) => {
    const session = await make(input);
    if (!session) return;
    saveChatDefaults(settings);
    const text = message.trim();
    // The conversation's view sends it as soon as it opens; it is kept with its ID until the hub has it.
    if (text && !enqueue(session.id, text)) {
      setRefusal({ error: isHubRolledBack() ? t('common:hubVersion.refused') : t('errors.cannot_keep') });
      return;
    }
    saveDraft(draftKey, '');
    onCreated(session, session.title ?? (text.split('\n')[0] || null));
  };

  const submit = async () => {
    if (starting.current || !selected) return;
    starting.current = true;
    setBusy(true);
    setRefusal(null);
    try {
      await create({
        projectId,
        serverName: start.serverName,
        cwd: selected.isProjectFolder ? undefined : selected.cwd,
        model: settings.model || undefined,
        effort: settings.effort || undefined,
        permissionMode: settings.permissionMode,
      });
    } catch (err) {
      setRefusal({ error: err instanceof Error ? err.message : String(err) });
    }
    starting.current = false;
    setBusy(false);
  };

  if (start.loading) return <LoadingState />;
  if (start.error) {
    return (
      <Notice
        tone="danger"
        role="alert"
        action={(
          <div className="chat-actions">
            <Button size="sm" onClick={start.refresh}>{t('retry')}</Button>
            <Button size="sm" onClick={onCancel}>{t('common:actions.close')}</Button>
          </div>
        )}
      >
        {start.error}
      </Notice>
    );
  }
  if (start.servers.length === 0) {
    return <Notice tone="warning" action={<Button size="sm" onClick={onCancel}>{t('common:actions.close')}</Button>}>{t('errors.no_project_folder')}</Notice>;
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
        <div className="chat-new-panel" id={panelId}>
          <ModelEffortFields value={settings} onChange={setSettings} />
        </div>
      )}
      <div className="chat-new-settings">
        {start.servers.length > 1 ? (
          <span className="chat-new-chip chat-new-choice">
            <Icon name="servers" size={14} />
            <select aria-label={t('server')} value={start.serverName} onChange={(e) => { setSelectedServer(e.target.value); setCwd(''); }}>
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
        )}
        <span className="chat-new-chip chat-new-choice">
          <Icon name="folder-open" size={14} />
          <select aria-label={t('folder')} title={selected?.cwd} value={selected?.cwd ?? ''} disabled={!selected} aria-busy={start.foldersLoading} onChange={(e) => setCwd(e.target.value)}>
            {start.folders.map((folder) => (
              <option key={folder.cwd} value={folder.cwd} title={folder.cwd}>
                {folderName(folder.cwd, start.folders)}{folder.isProjectFolder && folder.branch ? `（${folder.branch}）` : ''}
              </option>
            ))}
          </select>
          {chevron}
        </span>
        <span className={settings.permissionMode === 'bypassPermissions' ? 'chat-new-chip chat-new-choice is-warning' : 'chat-new-chip chat-new-choice'}>
          <Icon name="lock" size={14} />
          <select
            aria-label={t('permission.label')}
            aria-describedby={hintId}
            value={settings.permissionMode}
            onChange={(e) => setSettings({ ...settings, permissionMode: e.target.value as AgentSettings['permissionMode'] })}
          >
            <option value="bypassPermissions">{t('permission.bypassPermissions')}</option>
            <option value="default">{t('permission.default')}</option>
          </select>
          {chevron}
        </span>
        <button type="button" className="chat-new-chip chat-new-cancel" onClick={onCancel} disabled={busy}>{t('common:actions.cancel')}</button>
      </div>
      <p id={hintId} className="chat-hint">{t(`permission.hint.${settings.permissionMode}`)}</p>
      {refusal && <Notice tone="danger" role="alert">{sessionErrorText(t, refusal)}</Notice>}
    </form>
  );
}
