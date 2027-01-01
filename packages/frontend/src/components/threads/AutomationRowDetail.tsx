import { useTranslation } from 'react-i18next';
import type { ThreadSummary } from '../../hooks/useThreads';
import { formatRunTime } from '../automations/automationText';
import { Icon } from '../ui/Icon';

/** The second line of an automation's row: whether it is on, what needs a person, how the last run failed, when it runs next. */
export default function AutomationRowDetail({ project, automation }: {
  /** Null where the list is of one project. */
  project: string | null;
  automation: NonNullable<ThreadSummary['automation']>;
}) {
  const { t, i18n } = useTranslation('workspace');
  const { enabled, pausedReason, nextRunAt, waitingApproval, lastFailure } = automation;
  const state = pausedReason ? 'paused' : enabled ? 'on' : 'off';
  return (
    <span className="thread-automation">
      <span className="sr-only">{t('frame.next.threads.automation.label')} </span>
      <span className={`thread-automation-state is-${state}`}>
        <Icon name={state === 'paused' ? 'warning' : state === 'on' ? 'play' : 'circle-stop'} size={14} />
        {t(`frame.next.threads.automation.${state}`)}
      </span>
      {waitingApproval > 0 && <span className="is-urgent">{t('frame.next.threads.automation.waiting', { count: waitingApproval })}</span>}
      {lastFailure && <span className="is-failed">{t(`frame.next.threads.automation.${lastFailure}`)}</span>}
      {nextRunAt && <span>{t('frame.next.threads.automation.next', { time: formatRunTime(nextRunAt, i18n.language) })}</span>}
      {project !== null && <span>{project}</span>}
    </span>
  );
}
