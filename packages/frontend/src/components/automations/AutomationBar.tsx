import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { pressValue, usePressGuard } from '../../hooks/usePressGuard';
import type { OpenTab } from '../frame/next/tabs/tabTypes';
import { Button, Chip, Notice, VisibleText } from '../ui';
import { nextRunTimes } from './automationText';
import './automations.css';
import { refusalText } from './refusalText';
import AutomationReviewDialog from './review/AutomationReviewDialog';
import type { Destination } from './review/destinationOf';
import TrialDialog from './trial/TrialDialog';
import { useGoToFix } from './useGoToFix';
import RunningChoiceDialog from './RunningChoiceDialog';
import { useAutomationSwitch } from './useAutomationSwitch';
import type { ThreadAutomation } from './useThreadAutomation';

function NextRun({ iso, timeZone }: { iso: string; timeZone: string }) {
  const { t, i18n } = useTranslation('automations');
  const { time, own } = nextRunTimes(iso, i18n.language, timeZone);
  return (
    <span className="automation-meta">
      {t('bar.next', { time, zone: timeZone })}
      {own !== null && ` ${t('bar.nextOwn', { time: own })}`}
    </span>
  );
}

/** Under a thread's header: whether its automation is on, when it runs next, and what can be done with it. */
export default function AutomationBar({ state, open, onDeleted, onShowFires }: {
  state: ThreadAutomation;
  open: OpenTab;
  onDeleted: () => void;
  /** Absent where the list of fires is on screen already. */
  onShowFires?: () => void;
}) {
  const { t } = useTranslation('automations');
  const goToFix = useGoToFix(open);
  const [trying, setTrying] = useState(false);
  const [reviewing, setReviewing] = useState(false);
  const bar = useRef<HTMLElement>(null);
  const controls = useAutomationSwitch(state, onDeleted);
  const guard = usePressGuard(() => {});
  const { automation } = state;
  const enabled = !!automation?.enabled;

  // The button that was pressed may be gone: the keyboard goes to the one that stands there now.
  const focusMain = () => requestAnimationFrame(() => bar.current?.querySelector<HTMLElement>('[data-main]')?.focus());
  const was = useRef(enabled);
  useEffect(() => {
    if (was.current !== enabled && document.activeElement === document.body) focusMain();
    was.current = enabled;
  }, [enabled]);

  if (!automation) {
    return state.error
      ? <Notice tone="danger" role="alert" sub={state.error.code && <VisibleText text={refusalText(t, state.error.code, state.error.error)} />} action={<Button size="sm" onClick={state.reload}>{t('retry')}</Button>}>{t('bar.loadFailed')}</Notice>
      : null;
  }

  const go = (destination: Destination) => {
    setReviewing(false);
    setTrying(false);
    goToFix(automation, destination);
  };
  const paused = automation.pausedReason;
  const off = controls.sending ? 'turningOff' : controls.unsure ? 'unsure' : null;

  return (
    <section ref={bar} className="automation-bar" aria-label={t('bar.label')} {...guard.handlers}>
      <div className="automation-bar-row">
        <div className="automation-bar-state" role="status">
          <Chip tone={off === 'unsure' ? 'orange' : off ? 'default' : enabled ? 'green' : paused ? 'red' : 'default'}>{t(`bar.${off ?? (enabled ? 'on' : 'off')}`)}</Chip>
          {!off && enabled && automation.nextRunAt && automation.trigger.kind === 'schedule' && (
            <NextRun iso={automation.nextRunAt} timeZone={automation.trigger.timeZone} />
          )}
          {!off && enabled && automation.trigger.kind === 'issue' && <span className="automation-meta">{t('bar.watching')}</span>}
        </div>
        <div className="automation-buttons">
          {enabled
            ? <Button size="sm" data-main data-press={pressValue('automation', 'off')} disabled={controls.sending} onClick={() => void controls.turnOff(automation.id)}>{t('bar.turnOff')}</Button>
            : <Button size="sm" variant="primary" data-main data-press={pressValue('automation', 'on')} onClick={() => setReviewing(true)}>{t('bar.turnOn')}</Button>}
          {enabled && <Button size="sm" data-press={pressValue('automation', 'look')} onClick={() => setReviewing(true)}>{t('bar.look')}</Button>}
          <Button size="sm" data-press={pressValue('automation', 'edit')} onClick={() => go('form')}>{t('bar.edit')}</Button>
          <Button size="sm" data-press={pressValue('automation', 'try')} onClick={() => setTrying(true)}>{t('bar.try')}</Button>
          {onShowFires && <Button size="sm" data-press={pressValue('automation', 'fires')} onClick={onShowFires}>{t('bar.fires')}</Button>}
          <Button size="sm" variant="ghost" data-press={pressValue('automation', 'delete')} disabled={controls.deleting} onClick={() => void controls.askDelete(automation)}>{t('bar.delete')}</Button>
        </div>
      </div>
      {controls.unsure && (
        <Notice tone="warning" role="alert" action={<Button size="sm" data-press={pressValue('automation', 'retry')} onClick={() => void controls.turnOff(automation.id)}>{t('retry')}</Button>}>
          {t('bar.unsureNotice')}
        </Notice>
      )}
      {paused && (
        <Notice tone="warning" role="alert" action={<Button size="sm" data-press={pressValue('automation', 'again')} onClick={() => setReviewing(true)}>{t('bar.again')}</Button>}>
          {t(paused === 'failures' ? 'bar.pausedFailures' : 'bar.pausedChanged')}
        </Notice>
      )}
      {reviewing && (
        <AutomationReviewDialog
          automation={automation}
          onClose={() => { setReviewing(false); state.reload(); focusMain(); }}
          onEnabled={() => { setReviewing(false); state.reload(); focusMain(); }}
          onGo={go}
        />
      )}
      {trying && <TrialDialog automation={automation} onClose={() => { setTrying(false); state.reload(); }} onGo={go} />}
      {controls.running && (
        <RunningChoiceDialog
          purpose={controls.running.purpose}
          count={controls.running.count}
          onKeep={() => controls.answer('keep')}
          onStop={() => controls.answer('stop')}
          onCancel={controls.cancel}
        />
      )}
    </section>
  );
}
