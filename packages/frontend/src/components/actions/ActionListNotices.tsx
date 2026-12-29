import { useTranslation } from 'react-i18next';
import { Button, Notice } from '../ui';
import type { ActionStore } from './actionStore';
import { useActionState } from './useWaitingItems';

/** The sources that could not be read, by name: above the list. */
export function UnavailableNotice({ sources }: { sources: string }) {
  const { t } = useTranslation('workspace');
  const names = sources.split(',').map((source) => t(`actions.source.${source}`)).join(t('actions.notice.separator'));
  return <Notice tone="warning">{t('actions.notice.unavailable', { names })}</Notice>;
}

/** What else has to be known about the list as a whole: under it, so that no row is pushed down when one of these appears. */
export default function ActionListNotices({ store }: { store: ActionStore }) {
  const { t } = useTranslation('workspace');
  const list = useActionState(store, (state) => state.list);
  const error = useActionState(store, (state) => state.error);
  const elsewhere = useActionState(store, (state) => state.elsewhere);
  const saveFailed = useActionState(store, (state) => state.saveFailed);
  const hidden = list ? list.total - list.items.length : 0;
  const close = (dismiss: () => void) => <Button size="sm" onClick={dismiss}>{t('actions.notice.close')}</Button>;

  return (
    <div className="action-notices">
      {list !== null && error !== null && (
        <Notice tone="warning" sub={error} action={<Button size="sm" onClick={() => store.reread()}>{t('actions.retry')}</Button>}>
          {t('actions.notice.stale')}
        </Notice>
      )}
      {hidden > 0 && <Notice tone="info">{t('actions.notice.truncated', { count: hidden })}</Notice>}
      {elsewhere > 0 && <Notice tone="info" action={close(store.dismissElsewhere)}>{t('actions.notice.elsewhere', { count: elsewhere })}</Notice>}
      {saveFailed && <Notice tone="warning" action={close(store.dismissSaveFailed)}>{t('actions.notice.saveFailed')}</Notice>}
    </div>
  );
}
