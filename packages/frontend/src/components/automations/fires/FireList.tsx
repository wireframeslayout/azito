import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { AutomationFireView, AutomationView } from '@azito/contract';
import { callApiWithStatus } from '../../../api/contractClient';
import { useConfirm } from '../../../hooks/useConfirm';
import { useHeldStill } from '../../../hooks/useHeldStill';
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
import { fireReason } from './fireReason';
import { destinationOfFire, fireRows, isFoldable, operationOf, type FireOperation } from './fireModel';
import FireRow from './FireRow';
import { readFire, useAutomationFires } from './useAutomationFires';
import './fires.css';

/** What of a fire decides how tall its row is, and whether it is folded. */
type DrawnAs = { foldable: boolean; worktree: AutomationFireView['worktree'] };
const drawnAs = (fire: AutomationFireView): DrawnAs => ({ foldable: isFoldable(fire), worktree: fire.worktree });

interface FireListProps {
  automation: AutomationView;
  isVisible: boolean;
  open: OpenTab;
}

/** The fires of the automation of a thread, newest first, with what can be done with each. */
export default function FireList({ automation, isVisible, open }: FireListProps) {
  const { t } = useTranslation('automations');
  const { t: workspace } = useTranslation('workspace');
  const { threadId } = automation;
  const { list, error, refresh, touch, loadMore, loadingMore, moreError } = useAutomationFires(automation.id);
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
    onThreadUpdated: (id) => {
      const ofSubthread = list?.fires.find((fire) => fire.childThreadId === id);
      if (ofSubthread) touch(ofSubthread.id);
      if (ofSubthread || id === threadId) reload();
    },
    onConnected: reload,
  });

  const { still, handlers: stillHandlers } = useHeldStill();
  const sayChanged = () => showToast(t('fires.changed'), { error: true });
  const guard = usePressGuard(sayChanged);

  /**
   * While something is pressed nothing is added and nothing is folded anew: the fires there were, each as it was folded.
   * What came since waits, and older ones asked for are added at the end.
   */
  const frozen = useRef(new Map<number, DrawnAs>());
  const heldLeft = useRef(0);
  const [, setShownAgain] = useState(0);
  /** What the person started from here is shown as it comes, held or not. */
  const own = useRef(new Set<number>());
  const fires = list?.fires ?? [];
  // Also where none of what was held is read any more (more came than a read again reaches): there is nothing to hold.
  if (!still || !fires.some((fire) => frozen.current.has(fire.id))) {
    frozen.current = new Map(fires.map((fire) => [fire.id, drawnAs(fire)]));
    heldLeft.current = list?.worktreesLeft ?? 0;
  } else {
    const oldest = Math.min(...frozen.current.keys());
    for (const fire of fires) if (fire.id < oldest) frozen.current.set(fire.id, drawnAs(fire));
  }
  // What came to be said of a folder since is a line more: it waits like the rest.
  const shown = fires.filter((fire) => frozen.current.has(fire.id) || own.current.has(fire.id)).map((fire) => {
    const held = frozen.current.get(fire.id);
    return held ? { ...fire, worktree: held.worktree } : fire;
  });
  const waitingBelow = fires.length - shown.length;
  const rows = fireRows(shown, openGroups, list?.nextBefore != null, groupKeys.current, (fire) => frozen.current.get(fire.id)?.foldable ?? isFoldable(fire));
  const showNew = () => {
    frozen.current.clear();
    setShownAgain((count) => count + 1);
    // The button goes: the keyboard goes to the newest.
    requestAnimationFrame(() => root.current?.querySelector<HTMLElement>('[data-main]')?.focus());
  };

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
      } else if (now && destinationOfFire(now) === 'thread') {
        openThread({ threadId: now.childThreadId!, focus: true, showRun: now.runId ?? undefined });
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

  /** `changed`: it moved on while the person was asked, and they are asked about it as it is now. */
  const callOff = async (fire: AutomationFireView, operation: 'cancel' | 'stop', changed = false) => {
    const message = t(`fires.confirm.${operation}Message`);
    const asked = await confirm({
      title: t(`fires.confirm.${operation}Title`, { number: fire.number }),
      message: changed ? `${t('fires.confirm.changed')}\n${message}` : message,
      confirmLabel: t(`fires.operation.${operation}`),
      danger: true,
    });
    if (!asked) return;
    setBusy((now) => new Set(now).add(fire.id));
    try {
      const answer = await callApiWithStatus('POST /api/automations/:id/fires/:fireId/cancel', {
        params: { id: String(automation.id), fireId: String(fire.id) }, query: { state: fire.state },
      });
      const now = (answer.body as { code?: string; fire?: AutomationFireView });
      if (answer.status === 409 && now.code === 'fire_changed' && now.fire) {
        const next = operationOf(now.fire, automation.target.kind);
        if (next === 'cancel' || next === 'stop') void callOff(now.fire, next, true);
        else showToast(t('fires.confirm.over', { number: fire.number }), { error: true });
      } else if (answer.status !== 200) showToast(said(answer.body, answer.status), { error: true });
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
        <div className="fire-list-head">
          <h2 className="fire-list-title">{t('fires.label')}</h2>
          <div role="status">
            {waitingBelow > 0 && <Button size="sm" data-press={pressValue('new', 'new')} onClick={showNew}>{t('fires.arrived')}</Button>}
          </div>
        </div>
        {heldLeft.current > 0 && <p className="fire-list-left">{t('fires.worktreesLeft', { count: heldLeft.current })}</p>}
        {error && (
          <Notice tone="warning" role="alert" action={<Button size="sm" onClick={() => refresh()}>{t('retry')}</Button>}>
            <VisibleText text={t('fires.stale')} />
          </Notice>
        )}
        {rows.length === 0 && <EmptyState title={t('fires.empty')} />}
        <ul className="fire-rows">
          {rows.map((row) => (row.kind === 'fire' ? (
            <li key={row.key} data-fire={row.fire.id}>
              <FireRow
                fire={row.fire}
                grouped={row.grouped}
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
                className="fire-group row-hover"
                aria-expanded={row.open}
                data-press={pressValue('group', row.key, row.open)}
                onClick={() => setOpenGroups((now) => new Set(row.open ? [...now].filter((key) => key !== row.key) : [...now, row.key]))}
              >
                <Icon name={row.open ? 'chevron-down' : 'chevron-right'} size={14} />
                {t(row.more ? 'fires.skippedAtLeast' : 'fires.skipped', { count: row.count })}
                <span className="fire-row-meta">#{row.fires[row.fires.length - 1].number}–#{row.fires[0].number}</span>
                <span className="fire-row-meta">{row.reason === undefined ? t('fires.mixedReasons') : fireReason(t, workspace, row.reason)}</span>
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
          onClose={(started) => {
            if (started) own.current.add(started.id);
            setRerun(null);
            refresh();
            keepFocus(rerun.id);
          }}
          onGo={(destination) => { setRerun(null); goToFix(automation, destination); }}
        />
      )}
    </>
  );
}
