import { useTranslation } from 'react-i18next';
import Modal from '../Modal';
import { Button, Notice } from '../ui';
import type { useHandoff } from './useHandoff';

/** Above the input while the conversation is in the CLI: the chat only reads it, and this is the way back. */
export default function CliBanner({ handoff }: { handoff: ReturnType<typeof useHandoff> }) {
  const { t } = useTranslation('chat');
  return (
    <Notice
      tone="warning"
      role="status"
      style={{ margin: '0 var(--space-4) var(--space-2)' }}
      action={(
        <div className="chat-actions">
          <Button size="sm" onClick={() => void handoff.openCli()} disabled={handoff.busy}>{t('cli.show')}</Button>
          <Button size="sm" variant="primary" onClick={() => void handoff.backToChat()} loading={handoff.busy}>{t('cli.back')}</Button>
        </div>
      )}
    >
      {t('readOnly.cli')}
    </Notice>
  );
}

export function ConversationChoice({ handoff }: { handoff: ReturnType<typeof useHandoff> }) {
  const { t } = useTranslation('chat');
  if (!handoff.choosing) return null;
  return (
    <Modal
      title={t('cli.changedTitle')}
      open
      onClose={handoff.cancelChoice}
      maxWidth={440}
      actions={(
        <>
          <Button onClick={() => void handoff.choose('chat')}>{t('cli.keepChat')}</Button>
          <Button variant="primary" onClick={() => void handoff.choose('terminal')}>{t('cli.takeCli')}</Button>
        </>
      )}
    >
      <p>{t('cli.changedMessage')}</p>
    </Modal>
  );
}
