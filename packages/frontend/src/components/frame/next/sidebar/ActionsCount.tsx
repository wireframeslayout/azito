import type { ActionStore } from '../../../actions/actionStore';
import { useActionState } from '../../../actions/useWaitingItems';

/** How many wait. Nothing is said before the list is read, nor "0" while part of it cannot be read. */
export default function ActionsCount({ store, className = 'next-sidebar-count', hidesZero = false }: {
  store: ActionStore;
  className?: string;
  /** A badge says that something waits: none for nothing. */
  hidesZero?: boolean;
}) {
  const total = useActionState(store, (state) => state.list?.total);
  const partial = useActionState(store, (state) => (state.list?.unavailable.length ?? 0) > 0);
  if (total === undefined || (total === 0 && (partial || hidesZero))) return null;
  return <span className={className}>{total}</span>;
}
