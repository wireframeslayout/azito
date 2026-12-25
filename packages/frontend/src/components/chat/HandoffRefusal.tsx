import { useTranslation } from 'react-i18next';
import { Button, Notice, VisibleText } from '../ui';
import type { useHandoff } from './useHandoff';

/** Why opening in the CLI or going back was refused, where the button was pressed; it goes after a while, or when closed. */
export default function HandoffRefusal({ handoff }: { handoff: ReturnType<typeof useHandoff> }) {
  const { t } = useTranslation(['chat', 'common']);
  if (!handoff.refusal) return null;
  return (
    <div className="chat-refusal">
      <Notice
        tone="danger"
        role="alert"
        action={(
          <div className="chat-actions">
            {handoff.refusal.showCli && <Button size="sm" variant="primary" onClick={() => void handoff.openCli()}>{t('cli.show')}</Button>}
            <Button size="sm" onClick={handoff.dismiss}>{t('common:actions.close')}</Button>
          </div>
        )}
      >
        {handoff.refusal.text}
        {handoff.refusal.processes.map((process) => <div key={process} className="chat-request-path"><VisibleText text={process} /></div>)}
      </Notice>
    </div>
  );
}
