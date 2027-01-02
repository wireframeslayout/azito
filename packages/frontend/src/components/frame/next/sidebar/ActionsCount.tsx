import { useTranslation } from 'react-i18next';
import type { ActionStore } from '../../../actions/actionStore';
import { useActionState } from '../../../actions/useWaitingItems';
import { CountPill } from '../../../ui/CountPill';

/** How many wait. Nothing is said before the list is read. */
export default function ActionsCount({ store, className = 'next-sidebar-count' }: { store: ActionStore; className?: string }) {
  const { t } = useTranslation('workspace');
  const total = useActionState(store, (state) => state.list?.total);
  if (total === undefined) return null;
  return <CountPill count={total} label={t('frame.next.nav.waiting', { count: total })} className={className} />;
}
