import { useTranslation } from 'react-i18next';
import { Button, Spinner } from '../ui';
import type { Held } from './actionTypes';
import { pressValue } from '../../hooks/usePressGuard';
import { useNow } from './useNow';

/** The held answer of a row: counting down, or being sent. */
export default function HeldStatus({ rowKey, held, previous, busy, onCancel }: {
  rowKey: string;
  held: Held;
  previous: boolean;
  busy: boolean;
  onCancel: () => void;
}) {
  const { t } = useTranslation('workspace');
  const now = useNow(held.state === 'held');
  // To the millisecond first: adding and taking away fractions can leave a hair over a whole second.
  const seconds = held.state === 'held' ? Math.ceil(Math.round(held.deadline - now) / 1000) : 0;
  return (
    <div className="action-row-state">
      <Spinner />
      <span>
        {previous && `${t('actions.previous')} `}
        {seconds > 0 ? t('actions.sendingIn', { seconds }) : t('actions.sendingNow')}
      </span>
      {seconds > 0 && (
        <Button size="sm" data-focus data-press={pressValue('cancel', rowKey, held.id)} aria-disabled={busy || undefined} onClick={onCancel}>
          {t('actions.cancel')}
        </Button>
      )}
    </div>
  );
}
