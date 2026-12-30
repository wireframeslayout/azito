import { useTranslation } from 'react-i18next';
import { Button } from '../ui';
import { Icon } from '../ui/Icon';

interface SubagentBarProps {
  name: string;
  onBack: () => void;
  /** Not set at that end of the list. */
  onPrevious?: () => void;
  onNext?: () => void;
  /** The parent conversation has asked something and waits. */
  waiting: boolean;
}

/** The row above a subagent's conversation: back to the parent, whose it is, and the ones beside it. */
export default function SubagentBar({ name, onBack, onPrevious, onNext, waiting }: SubagentBarProps) {
  const { t } = useTranslation('transcript');
  return (
    <div className="subagent-bar">
      <div className="subagent-bar-row">
        <Button size="sm" variant="ghost" onClick={onBack}><Icon name="arrow-left" size={14} /> {t('subagents.parent')}</Button>
        <h3 className="subagent-bar-name" title={name} data-chat-focus-fallback tabIndex={-1}>{name}</h3>
        {/* `aria-disabled` rather than `disabled`: the focus stays on the button when the end is reached. */}
        <Button size="sm" variant="ghost" aria-label={t('subagents.previous')} title={t('subagents.previous')} aria-disabled={!onPrevious} onClick={onPrevious}><Icon name="chevron-left" size={14} /></Button>
        <Button size="sm" variant="ghost" aria-label={t('subagents.next')} title={t('subagents.next')} aria-disabled={!onNext} onClick={onNext}><Icon name="chevron-right" size={14} /></Button>
      </div>
      <div role="status">
        {waiting && <Button size="sm" variant="primary" className="subagent-bar-waiting" onClick={onBack}>{t('subagents.waiting')}</Button>}
      </div>
    </div>
  );
}
