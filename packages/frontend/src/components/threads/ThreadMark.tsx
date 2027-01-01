import { useTranslation } from 'react-i18next';
import { Badge } from '../ui/Badge';
import { Icon } from '../ui/Icon';
import { BrailleSpinner, FinishedIndicator } from '../ui/WindowActivityIndicator';
import { pickMark, type ThreadSignals } from './threadSignals';

/** The one mark at the right end of a row, said in words to a screen reader and on hover. */
export default function ThreadMark({ signals }: { signals: ThreadSignals }) {
  const { t } = useTranslation('workspace');
  const kind = pickMark(signals);
  if (!kind) return null;
  const label = t(`frame.next.threads.mark.${kind}`, { count: signals.mine });
  return (
    <span className={`thread-mark is-${kind}`} title={label}>
      <span className="thread-mark-visual" aria-hidden="true">
        {kind === 'stopped' && <Icon name="warning" size={14} />}
        {kind === 'halted' && <Icon name="circle-stop" size={14} />}
        {kind === 'mine' && <Badge tone="orange">{signals.mine}</Badge>}
        {kind === 'working' && <BrailleSpinner />}
        {kind === 'fresh' && <FinishedIndicator />}
        {kind === 'nothingMerged' && <Icon name="info" size={14} />}
        {kind === 'batchDone' && <Icon name="check" size={14} />}
      </span>
      <span className="sr-only">{label}</span>
    </span>
  );
}
