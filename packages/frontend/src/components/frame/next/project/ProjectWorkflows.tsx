import { useTranslation } from 'react-i18next';
import { useSeenAgain } from '../../../../hooks/useSeenAgain';
import ReadScopeGate from '../../../ReadScopeGate';
import { Button } from '../../../ui/Button';
import { LoadBoundary } from '../../../settings/wiki/LoadBoundary';
import { EmptyState } from '../../../ui/EmptyState';
import { useDefinitions } from '../../../workflows/definitions/useDefinitions';
import WorkflowDetail from '../../../workflows/definitions/WorkflowDetail';
import WorkflowList from '../../../workflows/definitions/WorkflowList';
import { useOpenNewThread } from '../useOpenNewThread';
import { useOpenTab } from '../useOpenTab';
import ListDetail from './ListDetail';
import type { ProjectSectionProps } from './projectSections';

export default function ProjectWorkflows(props: ProjectSectionProps) {
  return (
    <ReadScopeGate>
      <Workflows {...props} />
    </ReadScopeGate>
  );
}

function Workflows({ data, isVisible, setData }: ProjectSectionProps) {
  const { t } = useTranslation(['workspace', 'automations']);
  const openNewThread = useOpenNewThread();
  const { projectId } = data;
  const openTab = useOpenTab();
  const automate = projectId === undefined ? null : (workflow?: string) => openTab('automation', { projectId, workflow }, { focus: true });
  const definitions = useDefinitions(projectId);
  useSeenAgain(isVisible, definitions.reload);
  const selected = data.workflows?.name;
  const close = () => setData({ workflows: {} });

  return (
    <ListDetail
      selected={selected}
      isVisible={isVisible}
      backLabel={t('projectTab.sections.workflows')}
      onBack={close}
      list={(
        <>
          {automate && <div className="project-automate"><Button size="sm" onClick={() => automate()}>{t('automations:entry.create')}</Button></div>}
          <LoadBoundary loaded={definitions}>
            {(all) => <WorkflowList definitions={all} selected={selected} onPick={(name) => setData({ workflows: { name } })} />}
          </LoadBoundary>
        </>
      )}
      detail={selected === undefined ? <EmptyState title={t('projectTab.definitions.choose')} /> : (
        <WorkflowDetail
          key={selected}
          name={selected}
          projectId={projectId}
          isVisible={isVisible}
          onStart={projectId === undefined ? null : () => openNewThread({ projectId })}
          onAutomate={automate && (() => automate(selected))}
          onClose={close}
        />
      )}
    />
  );
}
