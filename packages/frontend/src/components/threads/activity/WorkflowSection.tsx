import { useTranslation } from 'react-i18next';
import { hubTime } from '../../../lib/hubTime';
import { Icon } from '../../ui/Icon';
import { ListRow } from '../../ui/ListRow';
import { useWorkflowRuns } from '../workflow/useWorkflowRun';
import ActivitySection from './ActivitySection';
import { openFrom } from './openFrom';
import { useSteadyRows } from './steadyRows';
import type { ActivityHost } from './threadActivityContext';

interface WorkflowSectionProps {
  host: ActivityHost;
  isVisible: boolean;
  onOpened: () => void;
}

/** The thread's workflow runs; one is opened in its tab. */
export default function WorkflowSection({ host, isVisible, onOpened }: WorkflowSectionProps) {
  const { t, i18n } = useTranslation('workspace');
  const { runs, error, refresh } = useWorkflowRuns(host, isVisible);
  const { shown } = useSteadyRows(runs);
  const openRun = (runId: number) => {
    const data = { threadId: host.threadId, runId };
    openFrom(onOpened, () => host.open('workflow', data), host.panelId('workflow', data));
  };
  return (
    <ActivitySection
      name="workflow"
      title={t('threadActivity.section.workflow')}
      count={shown ? shown.length : null}
      loading={!shown}
      error={error?.error ?? null}
      onRetry={refresh}
      emptyText={shown && shown.length === 0 ? t('workflow.run.none') : null}
    >
      <ul className="activity-list">
        {shown?.map((run) => (
          <ListRow
            key={run.id}
            size="sm"
            iconTone="plain"
            icon={<Icon name="play" size={14} />}
            title={t('workflow.run.option', { number: run.number, date: new Date(hubTime(run.startedAt)).toLocaleString(i18n.language) })}
            onClick={() => openRun(run.id)}
          />
        ))}
      </ul>
    </ActivitySection>
  );
}
