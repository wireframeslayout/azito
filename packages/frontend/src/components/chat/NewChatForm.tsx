import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useConfirm } from '../../hooks/useConfirm';
import FormField from '../FormField';
import { Button, FormSelect, LoadingState, Notice } from '../ui';
import AgentSettingsFields, { type AgentSettings } from './AgentSettingsFields';
import { createSession, trustFolder, type NewSession } from './createSession';
import { sessionErrorText, type SessionRefusal } from './sessionErrors';
import type { ChatSession } from './sessionTypes';
import { useStartFolders } from './useStartFolders';

interface NewChatFormProps {
  projectId: number;
  onCreated: (session: ChatSession) => void;
  onCancel: () => void;
}

export default function NewChatForm({ projectId, onCreated, onCancel }: NewChatFormProps) {
  const { t } = useTranslation(['chat', 'common']);
  const confirm = useConfirm();
  const [selectedServer, setSelectedServer] = useState('');
  const [worktree, setWorktree] = useState('');
  const [settings, setSettings] = useState<AgentSettings>({ model: '', effort: '', permissionMode: 'bypassPermissions' });
  const [refusal, setRefusal] = useState<SessionRefusal | null>(null);
  const [busy, setBusy] = useState(false);
  const folders = useStartFolders(projectId, selectedServer);
  const serverId = useId();
  const folderId = useId();

  /** Creates the conversation; a folder used for the first time is asked about once. */
  const create = async (input: NewSession) => {
    let result = await createSession(input);
    if ('refusal' in result && result.refusal.code === 'trust_required' && result.refusal.path) {
      const trusted = await confirm({ title: t('trust.title'), message: t('trust.message', { path: result.refusal.path }), confirmLabel: t('trust.confirm') });
      if (!trusted) return;
      const failed = await trustFolder(input.projectId, input.serverName, result.refusal.path);
      result = failed ? { refusal: failed } : await createSession(input);
    }
    if ('session' in result) onCreated(result.session);
    else setRefusal(result.refusal);
  };

  const submit = async () => {
    setBusy(true);
    setRefusal(null);
    try {
      await create({
        projectId,
        serverName: folders.serverName,
        cwd: worktree || undefined,
        model: settings.model || undefined,
        effort: settings.effort || undefined,
        permissionMode: settings.permissionMode,
      });
    } catch (err) {
      setRefusal({ error: err instanceof Error ? err.message : String(err) });
    }
    setBusy(false);
  };

  if (folders.loading) return <LoadingState />;
  if (folders.servers.length === 0) {
    return <Notice tone="warning" action={<Button size="sm" onClick={onCancel}>{t('common:actions.close')}</Button>}>{t('errors.no_project_folder')}</Notice>;
  }
  return (
    <form className="chat-new" aria-label={t('new')} onSubmit={(e) => { e.preventDefault(); void submit(); }}>
      {folders.servers.length > 1 && (
        <FormField label={t('server')} htmlFor={serverId}>
          <FormSelect id={serverId} value={folders.serverName} onChange={(e) => { setSelectedServer(e.target.value); setWorktree(''); }}>
            {folders.servers.map((row) => <option key={row.serverName} value={row.serverName}>{row.serverName}</option>)}
          </FormSelect>
        </FormField>
      )}
      <FormField label={t('folder')} htmlFor={folderId}>
        <FormSelect id={folderId} value={worktree} onChange={(e) => setWorktree(e.target.value)}>
          <option value="">{folders.folder}</option>
          {folders.worktrees.map((item) => <option key={item.path} value={item.path}>{item.branch ? `${item.branch} — ${item.path}` : item.path}</option>)}
        </FormSelect>
      </FormField>
      <AgentSettingsFields value={settings} onChange={setSettings} />
      {refusal && <Notice tone="danger" role="alert" style={{ marginBottom: 'var(--space-3)' }}>{sessionErrorText(t, refusal)}</Notice>}
      <div className="chat-actions">
        <Button type="button" onClick={onCancel} disabled={busy}>{t('common:actions.cancel')}</Button>
        <Button type="submit" variant="primary" loading={busy}>{t('start')}</Button>
      </div>
    </form>
  );
}
