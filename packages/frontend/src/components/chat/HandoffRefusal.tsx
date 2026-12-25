import { useTranslation } from 'react-i18next';
import { Button, Notice } from '../ui';
import type { useHandoff } from './useHandoff';

/** Why opening in the CLI or going back was refused, where the button was pressed; it goes after a while, or when closed. */
export default function HandoffRefusal({ handoff }: { handoff: ReturnType<typeof useHandoff> }) {
  const { t } = useTranslation(['chat', 'common']);
  if (!handoff.refusal) return null;
  return (
    <div className="chat-refusal">
      <Notice tone="danger" role="alert" action={<Button size="sm" onClick={handoff.dismiss}>{t('common:actions.close')}</Button>}>
        {handoff.refusal}
      </Notice>
    </div>
  );
}
