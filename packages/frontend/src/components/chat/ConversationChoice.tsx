import { useTranslation } from 'react-i18next';
import Modal from '../Modal';
import { Button } from '../ui';
import type { useHandoff } from './useHandoff';

/** The CLI is in another conversation: which one does the chat go on with? */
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
