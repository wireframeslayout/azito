import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';
import { pressValue, usePressGuard } from '../../hooks/usePressGuard';
import { paths } from '../../paths';
import type { OpenTab } from '../frame/next/tabs/tabTypes';
import { Button, Chip, Notice, VisibleText } from '../ui';
import { formatRunTime } from './automationText';
import './automations.css';
import { focusScreenTab } from './focusTab';
import { refusalText } from './refusalText';
import AutomationReviewDialog from './review/AutomationReviewDialog';
import type { Destination } from './review/destinationOf';
import RunningChoiceDialog from './RunningChoiceDialog';
import { useAutomationSwitch } from './useAutomationSwitch';
import type { ThreadAutomation } from './useThreadAutomation';

/** What of a project's screen each place to put something right is. */
const PROJECT_SECTIONS = { servers: 'settings', repositories: 'repositories', skills: 'skills' } as const;

/** Under a thread's header: whether its automation is on, when it runs next, and what can be done with it. */
export default function AutomationBar({ state, open, onDeleted }: { state: ThreadAutomation; open: OpenTab; onDeleted: () => void }) {
  const { t, i18n } = useTranslation('automations');
  const navigate = useNavigate();
  const [reviewing, setReviewing] = useState(false);
  const bar = useRef<HTMLElement>(null);
  const controls = useAutomationSwitch(state, onDeleted);
  const guard = usePressGuard(() => {});
  const { automation } = state;
  const enabled = !!automation?.enabled && !controls.turningOff;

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

  const edit = () => {
    open('automation', { automationId: automation.id });
    focusScreenTab(`automation:${automation.id}`);
  };
  const go = (destination: Destination) => {
    setReviewing(false);
    if (destination === 'form') edit();
    else if (destination === 'profiles') navigate(paths.settings('execution-profiles'));
    else open('project', { projectId: automation.projectId, section: PROJECT_SECTIONS[destination] });
  };
  const paused = controls.turningOff ? null : automation.pausedReason;

  return (
    <section ref={bar} className="automation-bar" aria-label={t('bar.label')} {...guard.handlers}>
      <div className="automation-bar-row">
        <div className="automation-bar-state" role="status">
          <Chip tone={enabled ? 'green' : paused ? 'red' : 'default'}>{t(enabled ? 'bar.on' : 'bar.off')}</Chip>
          {enabled && automation.nextRunAt && (
            <span className="automation-meta">
              {t('bar.next', { time: formatRunTime(automation.nextRunAt, i18n.language, automation.trigger.kind === 'schedule' ? automation.trigger.timeZone : undefined) })}
            </span>
          )}
          {enabled && automation.trigger.kind === 'issue' && <span className="automation-meta">{t('bar.watching')}</span>}
        </div>
        <div className="automation-buttons">
          {enabled
            ? <Button size="sm" data-main data-press={pressValue('automation', 'off')} onClick={() => void controls.turnOff(automation.id)}>{t('bar.turnOff')}</Button>
            : <Button size="sm" variant="primary" data-main data-press={pressValue('automation', 'on')} onClick={() => setReviewing(true)}>{t('bar.turnOn')}</Button>}
          {enabled && <Button size="sm" data-press={pressValue('automation', 'look')} onClick={() => setReviewing(true)}>{t('bar.look')}</Button>}
          <Button size="sm" data-press={pressValue('automation', 'edit')} onClick={edit}>{t('bar.edit')}</Button>
          <Button size="sm" variant="ghost" data-press={pressValue('automation', 'delete')} disabled={controls.deleting} onClick={() => void controls.askDelete(automation)}>{t('bar.delete')}</Button>
        </div>
      </div>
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
