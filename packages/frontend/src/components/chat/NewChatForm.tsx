import { useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useConfirm } from '../../hooks/useConfirm';
import { useToast } from '../../hooks/useToast';
import { loadChatDefaults, saveChatDefaults } from '../../lib/chatDefaults';
import { isImeKey } from '../../lib/ime';
import { clearPendingSend, savePendingSend } from '../../lib/pendingSend';
import { randomUuid } from '../../lib/uuid';
import FormField from '../FormField';
import { Button, FormSelect, FormTextarea, LoadingState, Notice } from '../ui';
import { loadDraft, saveDraft } from '../transcript/transcriptDrafts';
import AgentSettingsFields, { type AgentSettings } from './AgentSettingsFields';
import { createSession, sendFirstMessage, trustFolder, type NewSession } from './createSession';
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
  const { showToast } = useToast();
  const [selectedServer, setSelectedServer] = useState('');
  const [cwd, setCwd] = useState('');
  const [settings, setSettings] = useState<AgentSettings>(loadChatDefaults);
  const [message, setMessage] = useState('');
  const [refusal, setRefusal] = useState<SessionRefusal | null>(null);
  const [busy, setBusy] = useState(false);
  const start = useStartFolders(projectId, selectedServer);
  // Set at once, unlike `busy`: a second press before the next render must not start a second chat.
  const starting = useRef(false);
  /** A conversation made whose first message could not be kept: the next press uses it instead of making another. */
  const made = useRef<{ input: string; session: ChatSession } | null>(null);
  const serverId = useId();
  const folderId = useId();
  const messageId = useId();
  const selected = start.folders.find((folder) => folder.cwd === cwd) ?? start.folders[0];

  /** Sends what was written here. False, and nothing sent, when it cannot be kept first: then it stays on this screen. */
  const sendFirst = async (session: ChatSession, text: string): Promise<boolean> => {
    const id = randomUuid();
    if (!savePendingSend(session.id, { id, text })) return false;
    const draft = `session-${session.id}`;
    saveDraft(draft, text);
    // The conversation opens with this text in its input when the message did not arrive.
    if (loadDraft(draft) !== text) { clearPendingSend(session.id); return false; }
    const failed = await sendFirstMessage(session.id, id, text);
    if (failed) showToast(sessionErrorText(t, failed), { error: true });
    return true;
  };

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
    if (text && !await sendFirst(session, text)) { setRefusal({ error: t('errors.cannot_keep') }); return; }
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
  return (
    <form className="chat-new" aria-label={t('new')} onSubmit={(e) => { e.preventDefault(); void submit(); }}>
      {start.servers.length > 1 && (
        <FormField label={t('server')} htmlFor={serverId}>
          <FormSelect id={serverId} value={start.serverName} onChange={(e) => { setSelectedServer(e.target.value); setCwd(''); }}>
            {start.servers.map((row) => <option key={row.serverName} value={row.serverName}>{row.serverName}</option>)}
          </FormSelect>
        </FormField>
      )}
      {start.refusal && (
        <Notice tone="danger" role="alert" style={{ marginBottom: 'var(--space-3)' }} action={<Button type="button" size="sm" onClick={start.refresh}>{t('retry')}</Button>}>
          {sessionErrorText(t, start.refusal)}
        </Notice>
      )}
      <FormField label={t('folder')} htmlFor={folderId} hint={start.foldersLoading ? t('status.checking') : selected?.cwd}>
        <FormSelect id={folderId} value={selected?.cwd ?? ''} disabled={!selected} aria-busy={start.foldersLoading} onChange={(e) => setCwd(e.target.value)}>
          {start.folders.map((folder) => (
            <option key={folder.cwd} value={folder.cwd}>
              {folderName(folder.cwd, start.folders)}{folder.isProjectFolder && folder.branch ? `（${folder.branch}）` : ''}
            </option>
          ))}
        </FormSelect>
      </FormField>
      <FormField label={t('firstMessage')} htmlFor={messageId}>
        <FormTextarea
          id={messageId}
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
      </FormField>
      <AgentSettingsFields value={settings} onChange={setSettings} />
      {refusal && <Notice tone="danger" role="alert" style={{ marginBottom: 'var(--space-3)' }}>{sessionErrorText(t, refusal)}</Notice>}
      <div className="chat-actions">
        <Button type="button" onClick={onCancel} disabled={busy}>{t('common:actions.cancel')}</Button>
        <Button type="submit" variant="primary" loading={busy} disabled={!selected}>{t('start')}</Button>
      </div>
    </form>
  );
}
