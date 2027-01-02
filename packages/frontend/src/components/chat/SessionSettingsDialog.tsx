import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { callApiWithStatus } from '../../api/contractClient';
import FormField from '../FormField';
import Modal from '../Modal';
import { Button, FormInput, Notice } from '../ui';
import AgentSettingsFields, { type AgentSettings } from './AgentSettingsFields';
import { refusalOf, sessionErrorText } from './sessionErrors';
import type { ChatSession } from './sessionTypes';

/** The name and how the agent runs. The latter takes effect the next time the agent's process starts. */
export default function SessionSettingsDialog({ session, onClose, onSaved, fallbackFocusTo }: {
  session: ChatSession;
  onClose: () => void;
  onSaved: () => void;
  fallbackFocusTo: () => HTMLElement | null;
}) {
  const { t } = useTranslation(['chat', 'common']);
  // Compared with what the dialog was opened with: a title may be made for the chat while it is open.
  const [openedTitle] = useState(session.title ?? '');
  const [title, setTitle] = useState(openedTitle);
  const [settings, setSettings] = useState<AgentSettings>({ model: session.model ?? '', effort: session.effort ?? '', permissionMode: session.permissionMode });
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const titleId = useId();
  const serverId = useId();
  const folderId = useId();

  const save = async () => {
    setSaving(true);
    setError(null);
    try {
      const { status, body } = await callApiWithStatus('PATCH /api/sessions/:id', {
        params: { id: String(session.id) },
        body: { ...(title !== openedTitle && { title: title.trim() || null }), model: settings.model || null, effort: settings.effort || null, permissionMode: settings.permissionMode },
      });
      if (status === 200) { onSaved(); return; }
      setError(sessionErrorText(t, refusalOf(body) ?? { error: `HTTP ${status}` }));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
    setSaving(false);
  };

  return (
    <Modal
      title={t('settings')}
      open
      onClose={onClose}
      fallbackFocusTo={fallbackFocusTo}
      maxWidth={440}
      actions={<Button variant="primary" onClick={() => void save()} loading={saving}>{t('common:actions.save')}</Button>}
    >
      <FormField label={t('name')} htmlFor={titleId}>
        <FormInput id={titleId} value={title} onChange={(e) => setTitle(e.target.value)} maxLength={200} />
      </FormField>
      <AgentSettingsFields value={settings} onChange={setSettings} />
      {/* Where it runs, in full: the line under the input shortens it, and leaves the server out on a narrow screen. */}
      <FormField label={t('server')} htmlFor={serverId}>
        <FormInput id={serverId} value={session.serverName} readOnly />
      </FormField>
      <FormField label={t('folder')} htmlFor={folderId}>
        {/* The field inherits its face. */}
        <div className="literal-text"><FormInput id={folderId} value={session.cwd} readOnly /></div>
      </FormField>
      <p className="chat-hint">{t('settingsApply')}</p>
      {error && <Notice tone="danger" role="alert">{error}</Notice>}
    </Modal>
  );
}
