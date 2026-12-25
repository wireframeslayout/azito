import { useTranslation } from 'react-i18next';
import Modal from '../Modal';
import { Button } from '../ui';
import type { useHandoff } from './useHandoff';

/** Above the input while the conversation is in the CLI (the input says it is read-only): the ways to it and back. */
export default function CliBanner({ handoff }: { handoff: ReturnType<typeof useHandoff> }) {
  const { t } = useTranslation('chat');
  return (
    <div className="chat-actions chat-cli-actions">
      <Button size="sm" onClick={() => void handoff.openCli()} disabled={handoff.busy}>{t('cli.show')}</Button>
      <Button size="sm" variant="primary" onClick={() => void handoff.backToChat()} loading={handoff.busy}>{t('cli.back')}</Button>
    </div>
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
