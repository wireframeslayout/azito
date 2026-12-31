import { useTranslation } from 'react-i18next';
import { Button } from '../../ui/Button';
import { Chip } from '../../ui/Chip';
import { VisibleText } from '../../ui/VisibleText';
import { byLevel } from '../stepLevels';
import type { DefinitionStep } from './useDefinitions';
import './definitions.css';

/** The names there are; null while that is not known, and nothing is then called missing. */
export interface KnownNames {
  skills: ReadonlySet<string> | null;
  profiles: ReadonlySet<string> | null;
}

interface StepProps {
  step: DefinitionStep;
  labelOf: (id: string) => string;
  known: KnownNames;
  onOpenProfiles: () => void;
}

/** How many partners are asked side by side, and by which names (none: chosen at the start). */
function partnersOf(step: DefinitionStep): { names: string[]; count: number } {
  const names = step.profiles ?? [];
  const count = step.kind === 'agent' && step.count !== undefined ? step.count : Math.max(1, names.length);
  return { names: [...new Set(names)], count };
}

function Step({ step, labelOf, known, onOpenProfiles }: StepProps) {
  const { t } = useTranslation('workspace');
  const missing = <Chip tone="red">{t('projectTab.definitions.missing')}</Chip>;
  const { names, count } = partnersOf(step);
  const writes = step.kind !== 'evaluate' && step.writes;
  const conditions = [
    ...(step.after.length > 1 ? [t('projectTab.definitions.after', { steps: step.after.map(labelOf).join(', ') })] : []),
    ...Object.entries(step.when ?? {}).map(([id, value]) => t('projectTab.definitions.when', { step: labelOf(id), value })),
  ];

  return (
    <li className="definition-step">
      <div className="definition-step-head">
        <span className="definition-step-name"><VisibleText text={step.label} /></span>
        {step.kind === 'evaluate' && <Chip tone="purple">{t('projectTab.definitions.evaluate')}</Chip>}
        {step.kind === 'threads' && <Chip tone="purple">{t('projectTab.definitions.threads')}</Chip>}
        <Chip tone={writes ? 'orange' : 'default'}>{t(writes ? 'projectTab.definitions.writes' : 'projectTab.definitions.readsOnly')}</Chip>
        {step.confirm && <Chip tone="accent">{t('projectTab.definitions.confirms')}</Chip>}
        {count > 1 && <Chip>{t('projectTab.definitions.parallel', { number: count })}</Chip>}
      </div>
      {step.kind === 'agent' && (
        <p className="definition-meta">
          <span><VisibleText text={t('projectTab.definitions.skill', { skill: step.skill })} /></span>
          {known.skills && !known.skills.has(step.skill) && missing}
        </p>
      )}
      {step.kind === 'evaluate' && <p className="definition-meta"><span><VisibleText text={`${step.question} (${step.choices.join(' / ')})`} /></span></p>}
      {step.kind === 'threads' && (
        <p className="definition-meta"><span><VisibleText text={t('projectTab.definitions.runsEach', { workflow: step.workflow })} /></span></p>
      )}
      {conditions.length > 0 && <p className="definition-meta"><VisibleText text={conditions.join(' · ')} /></p>}
      {names.length === 0 && step.kind !== 'threads' && <p className="definition-meta">{t('projectTab.definitions.profileAtStart')}</p>}
      {names.map((name) => (
        <p key={name} className="definition-meta">
          <span><VisibleText text={t('projectTab.definitions.profile', { profile: name })} /></span>
          {known.profiles && !known.profiles.has(name) && (
            <>
              {missing}
              <Button size="sm" onClick={onOpenProfiles}>{t('projectTab.definitions.openProfiles')}</Button>
            </>
          )}
        </p>
      ))}
      {step.onFail !== undefined && (
        <p className="definition-meta">
          <VisibleText text={step.maxRetries === undefined
            ? t('projectTab.definitions.onFail', { step: labelOf(step.onFail) })
            : t('projectTab.definitions.onFailUpTo', { step: labelOf(step.onFail), times: step.maxRetries })} />
        </p>
      )}
    </li>
  );
}

/** The steps of a definition, in the order they can begin. */
export default function DefinitionStepList({ steps, known, onOpenProfiles }: Pick<StepProps, 'known' | 'onOpenProfiles'> & { steps: DefinitionStep[] }) {
  const { t } = useTranslation('workspace');
  const labelOf = (id: string) => steps.find((step) => step.id === id)!.label;
  return (
    <ol className="definition-levels" aria-label={t('projectTab.definitions.steps')}>
      {byLevel(steps).map(({ level, relation, steps: grouped }) => (
        <li key={level}>
          {grouped.length > 1 && <p className="definition-level-label">{t(`projectTab.definitions.level.${relation}`)}</p>}
          <ul className={grouped.length > 1 ? 'definition-steps is-beside' : 'definition-steps'}>
            {grouped.map((step) => <Step key={step.id} step={step} labelOf={labelOf} known={known} onOpenProfiles={onOpenProfiles} />)}
          </ul>
        </li>
      ))}
    </ol>
  );
}
