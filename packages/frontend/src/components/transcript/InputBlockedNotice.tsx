import { useTranslation } from 'react-i18next';
import { Button } from '../ui/Button';
import { Notice } from '../ui/Notice';

interface InputBlockedNoticeProps {
  /** The text seen in the agent's input. */
  text: string;
  truncated: boolean;
  /** The input was not what the person had seen when they chose to send anyway. */
  changed: boolean;
  sending: boolean;
  onSendAnyway: () => void;
}

export function InputBlockedNotice({ text, truncated, changed, sending, onSendAnyway }: InputBlockedNoticeProps) {
  const { t } = useTranslation('transcript');
  return (
    <Notice
      tone="warning"
      role="alert"
      style={{ marginTop: 'var(--space-2)' }}
      sub={t('promptBar.blocked.hint')}
      action={
        <Button type="button" size="sm" variant="primary" loading={sending} onClick={onSendAnyway}>
          {t('promptBar.blocked.sendAnyway')}
        </Button>
      }
    >
      <div>{t(changed ? 'promptBar.blocked.changed' : 'promptBar.blocked.title')}</div>
      <div
        data-testid="blocked-input-text"
        style={{
          margin: 'var(--space-1) 0',
          padding: 'var(--space-1) var(--space-2)',
          borderRadius: 'var(--radius-md)',
          background: 'var(--bg)',
          fontFamily: 'var(--font-mono)',
          whiteSpace: 'pre-wrap',
          overflowWrap: 'anywhere',
        }}
      >
        {truncated ? `${text}…` : text}
      </div>
    </Notice>
  );
}
