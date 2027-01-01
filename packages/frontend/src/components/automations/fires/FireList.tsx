import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { AutomationFireView, AutomationView } from '@azito/contract';
import { callApiWithStatus } from '../../../api/contractClient';
import { useConfirm } from '../../../hooks/useConfirm';
import { useHeldStill } from '../../../hooks/useHeldStill';
import { useKeptPlaces } from '../../../hooks/useKeptPlaces';
import { useNotificationChannel } from '../../../hooks/useNotificationChannel';
import { pressValue, usePressGuard } from '../../../hooks/usePressGuard';
import { OWN_GUARD } from '../../../hooks/usePressedTarget';
import { useToast } from '../../../hooks/useToast';
import { useActionStore } from '../../actions/useWaitingItems';
import { refusalOf } from '../../chat/sessionErrors';
import { useOpenActions } from '../../frame/next/useOpenActions';
import { useOpenThread } from '../../frame/next/useOpenThread';
import type { OpenTab } from '../../frame/next/tabs/tabTypes';
import { Button, EmptyState, LoadingState, Notice, VisibleText } from '../../ui';
import { Icon } from '../../ui/Icon';
import '../automations.css';
import { refusalText } from '../refusalText';
import TrialDialog from '../trial/TrialDialog';
import { useGoToFix } from '../useGoToFix';
import { useSeenReload } from '../useSeenReload';
import { fireRows, operationOf, type FireOperation } from './fireModel';
import FireRow from './FireRow';
import { readFire, useAutomationFires } from './useAutomationFires';
import './fires.css';

interface FireListProps {
  automation: AutomationView;
  isVisible: boolean;
  open: OpenTab;
}

/** The fires of the automation of a thread, newest first, with what can be done with each. */
export default function FireList({ automation, isVisible, open }: FireListProps) {
  const { t } = useTranslation('automations');
  const { threadId } = automation;
  const { list, error, refresh, loadMore, loadingMore, moreError } = useAutomationFires(automation.id);
  const confirm = useConfirm();
  const { showToast } = useToast();
  const openThread = useOpenThread();
  const openActions = useOpenActions();
  const store = useActionStore();
  const goToFix = useGoToFix(open);
  const root = useRef<HTMLElement>(null);
  const [openGroups, setOpenGroups] = useState<ReadonlySet<string>>(() => new Set());
  const [busy, setBusy] = useState<ReadonlySet<number>>(() => new Set());
  const [rerun, setRerun] = useState<AutomationFireView | null>(null);
  const groupKeys = useRef(new Map<number, string>());
  const opening = useRef(false);

  const reload = useSeenReload(refresh, isVisible);
  useNotificationChannel({
    onThreadUpdated: (id) => { if (id === threadId || list?.fires.some((fire) => fire.childThreadId === id)) reload(); },
    onConnected: reload,
  });

  const { still, handlers: stillHandlers } = useHeldStill();
  const sayChanged = () => showToast(t('fires.changed'), { error: true });
  const guard = usePressGuard(sayChanged);
  const [group] = useKeptPlaces(
    [{ id: 'fires', rows: fireRows(list?.fires ?? [], openGroups, list?.nextBefore != null, groupKeys.current) }],
    still,
    [...openGroups].join(),
  );

  const said = (body: unknown, status: number) => {
    const refusal = refusalOf(body);
    return refusalText(t, refusal?.code, refusal?.error ?? `HTTP ${status}`);
  };

  /** What waits for a person may have been decided since the row was drawn: it is looked at again first. */
  const openFire = async (fire: AutomationFireView) => {
    if (opening.current) return;
    opening.current = true;
    try {
      const now = fire.state === 'waiting_approval' ? await readFire(automation.id, fire.id) : fire;
      if (now?.state === 'waiting_approval') {
        store.requestOpen({ source: 'automation_fire', id: String(now.id) }, threadId);
        openActions({ threadId });
      } else if (now && now.childThreadId !== null && now.childThread !== 'gone') {
        openThread({ threadId: now.childThreadId, focus: true });
      } else {
        sayChanged();
        refresh();
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err), { error: true });
    } finally {
      opening.current = false;
    }
  };

  /** The button that was pressed is gone once the fire is over: the keyboard stays on its row. */
  const keepFocus = (id: number) => requestAnimationFrame(() => {
    if (document.activeElement !== document.body) return;
    root.current?.querySelector<HTMLElement>(`[data-fire="${id}"] [data-main]`)?.focus();
  });

  const callOff = async (fire: AutomationFireView, operation: 'cancel' | 'stop') => {
    const asked = await confirm({
      title: t(`fires.confirm.${operation}Title`, { number: fire.number }),
      message: t(`fires.confirm.${operation}Message`),
      confirmLabel: t(`fires.operation.${operation}`),
      danger: true,
    });
    if (!asked) return;
    setBusy((now) => new Set(now).add(fire.id));
    try {
      const answer = await callApiWithStatus('POST /api/automations/:id/fires/:fireId/cancel', {
        params: { id: String(automation.id), fireId: String(fire.id) },
      });
      if (answer.status !== 200) showToast(said(answer.body, answer.status), { error: true });
    } catch {
      showToast(t('bar.noAnswer'), { error: true });
    } finally {
      setBusy((now) => new Set([...now].filter((id) => id !== fire.id)));
      refresh();
      keepFocus(fire.id);
    }
  };

  const operate = (fire: AutomationFireView, operation: FireOperation) => {
    if (operation === 'rerun') setRerun(fire);
    else void callOff(fire, operation);
  };

  if (!list) {
    if (!error) return <LoadingState />;
    return (
      <div className="fire-list" role="alert">
        <EmptyState title={t('fires.unread')} description={refusalText(t, error.code, error.error)} action={<Button size="sm" onClick={() => refresh()}>{t('retry')}</Button>} />
      </div>
    );
  }

  return (
    <>
      <section
        ref={root}
        className="fire-list"
        aria-label={t('fires.label')}
        {...{ [OWN_GUARD]: true }}
        {...guard.handlers}
        {...stillHandlers}
        onPointerDownCapture={(event) => {
          guard.handlers.onPointerDownCapture(event);
          stillHandlers.onPointerDownCapture();
        }}
      >
        <h2 className="fire-list-title">{t('fires.label')}</h2>
        {error && (
          <Notice tone="warning" role="alert" action={<Button size="sm" onClick={() => refresh()}>{t('retry')}</Button>}>
            <VisibleText text={t('fires.stale')} />
          </Notice>
        )}
        {group.rows.length === 0 && <EmptyState title={t('fires.empty')} />}
        <ul className="fire-rows">
          {group.rows.map((row) => (row.kind === 'fire' ? (
            <li key={row.key} data-fire={row.fire.id}>
              <FireRow
                fire={row.fire}
                grouped={row.grouped}
                gone={row.gone}
                operation={operationOf(row.fire, automation.target.kind)}
                rerunNumber={list.fires.find((fire) => fire.id === row.fire.rerunOf)?.number}
                busy={busy.has(row.fire.id)}
                onOpen={() => void openFire(row.fire)}
                onOperate={(operation) => operate(row.fire, operation)}
              />
            </li>
          ) : (
            <li key={row.key}>
              <button
                type="button"
                className={`fire-group row-hover${row.gone ? ' is-gone' : ''}`}
                aria-expanded={row.open}
                disabled={row.gone}
                data-press={pressValue('group', row.key, row.open)}
                onClick={() => setOpenGroups((now) => new Set(row.open ? [...now].filter((key) => key !== row.key) : [...now, row.key]))}
              >
                <Icon name={row.open ? 'chevron-down' : 'chevron-right'} size={14} />
                {t(row.more ? 'fires.skippedAtLeast' : 'fires.skipped', { count: row.count })}
                <span className="fire-row-meta">#{row.fires[row.fires.length - 1].number}–#{row.fires[0].number}</span>
              </button>
            </li>
          )))}
        </ul>
        {list.nextBefore !== null && (
          <div className="fire-more">
            {moreError && <p className="automation-error" role="alert">{refusalText(t, moreError.code, moreError.error)}</p>}
            <Button size="sm" loading={loadingMore} data-press={pressValue('more', 'more')} onClick={() => void loadMore()}>{t('fires.more')}</Button>
          </div>
        )}
      </section>
      {rerun && (
        <TrialDialog
          automation={automation}
          rerun={rerun}
          onClose={() => { setRerun(null); refresh(); keepFocus(rerun.id); }}
          onGo={(destination) => { setRerun(null); goToFix(automation, destination); }}
        />
      )}
    </>
  );
}
