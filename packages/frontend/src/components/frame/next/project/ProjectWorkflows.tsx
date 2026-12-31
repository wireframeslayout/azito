import { useTranslation } from 'react-i18next';
import { useSeenAgain } from '../../../../hooks/useSeenAgain';
import ReadScopeGate from '../../../ReadScopeGate';
import { LoadBoundary } from '../../../settings/wiki/LoadBoundary';
import { EmptyState } from '../../../ui/EmptyState';
import { useDefinitions } from '../../../workflows/definitions/useDefinitions';
import WorkflowDetail from '../../../workflows/definitions/WorkflowDetail';
import WorkflowList from '../../../workflows/definitions/WorkflowList';
import { useOpenNewThread } from '../useOpenNewThread';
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
  const { t } = useTranslation('workspace');
  const openNewThread = useOpenNewThread();
  const { projectId } = data;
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
        <LoadBoundary loaded={definitions}>
          {(all) => <WorkflowList definitions={all} selected={selected} onPick={(name) => setData({ workflows: { name } })} />}
        </LoadBoundary>
      )}
      detail={selected === undefined ? <EmptyState title={t('projectTab.definitions.choose')} /> : (
        <WorkflowDetail
          key={selected}
          name={selected}
          projectId={projectId}
          isVisible={isVisible}
          onStart={projectId === undefined ? null : () => openNewThread({ projectId })}
          onClose={close}
        />
      )}
    />
  );
}
