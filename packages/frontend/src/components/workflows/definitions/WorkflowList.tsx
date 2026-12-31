import { useTranslation } from 'react-i18next';
import { Chip } from '../../ui/Chip';
import { EmptyState } from '../../ui/EmptyState';
import { PickList } from '../../ui/PickList';
import { VisibleText } from '../../ui/VisibleText';
import type { Definition, Definitions } from './useDefinitions';
import './definitions.css';

export function LayerChips({ definition }: { definition: Pick<Definition, 'layer' | 'overrides'> }) {
  const { t } = useTranslation('workspace');
  return (
    <>
      <Chip>{t(`projectTab.definitions.layer.${definition.layer}`)}</Chip>
      {definition.overrides.length > 0 && (
        <Chip tone="orange">
          {t('projectTab.definitions.overrides', { layers: definition.overrides.map((layer) => t(`projectTab.definitions.layer.${layer}`)).join(', ') })}
        </Chip>
      )}
    </>
  );
}

interface WorkflowListProps {
  definitions: Definitions;
  selected: string | undefined;
  onPick: (name: string) => void;
}

/** The usable definitions, then the broken ones with why. */
export default function WorkflowList({ definitions: { workflows, problems }, selected, onPick }: WorkflowListProps) {
  const { t } = useTranslation('workspace');
  const rows = workflows.map((definition) => ({
    key: definition.workflow.name,
    title: <VisibleText text={definition.workflow.label || definition.workflow.name} oneLine />,
    description: <VisibleText text={definition.workflow.description ?? definition.workflow.name} oneLine />,
    chips: (
      <>
        <LayerChips definition={definition} />
        {!definition.workflow.standalone && <Chip tone="purple">{t('projectTab.definitions.usedByOthers')}</Chip>}
        <Chip>{t('projectTab.definitions.stepCount', { count: definition.workflow.steps.length })}</Chip>
      </>
    ),
  }));

  return (
    <>
      {rows.length === 0 && problems.length === 0 && <EmptyState title={t('projectTab.definitions.empty')} />}
      {rows.length > 0 && <PickList rows={rows} selected={selected} onPick={onPick} goneLabel={t('projectTab.definitions.gone')} />}
      {problems.length > 0 && (
        <section className="definition-problems" aria-label={t('projectTab.definitions.problems')}>
          <h3 className="definition-heading">{t('projectTab.definitions.problems')}</h3>
          <ul className="definition-problem-list">
            {problems.map((problem) => (
              <li key={`${problem.layer}/${problem.name}`} className="definition-problem">
                <p className="definition-meta">
                  <Chip tone="red">{t(`projectTab.definitions.layer.${problem.layer}`)}</Chip>
                  <span><VisibleText text={problem.name ?? t('projectTab.definitions.wholeLayer')} /></span>
                </p>
                <p className="definition-meta"><VisibleText text={problem.reason} /></p>
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
}
