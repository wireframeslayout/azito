import { useTranslation } from 'react-i18next';
import { WindowIdChip } from '../ui/WindowIdChip';

interface ChatTitleProps {
  title: string | null;
  number: number;
}

/** A conversation's name: its title with the W-number beside it, or "Chat W-n" while it has none. */
export function ChatTitle({ title, number }: ChatTitleProps) {
  const { t } = useTranslation('chat');
  if (title === null) return <>{t('untitled', { number })}</>;
  return (
    <span style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-1)', minWidth: 0, maxWidth: '100%' }}>
      <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', minWidth: 0 }}>{title}</span>
      <WindowIdChip id={number} title={t('numberLabel')} />
    </span>
  );
}
