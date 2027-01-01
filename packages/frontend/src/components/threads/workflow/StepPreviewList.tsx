import { useId } from 'react';
import type { WorkflowRunPreview } from '@azito/contract';
import { useTranslation } from 'react-i18next';
import { Chip, VisibleText } from '../../ui';
import { AUTOMATION_FIELDS, problemText } from './problemText';
import StepCondition from './StepCondition';
import type { StepMark } from './useChangedPreview';
import { byLevel } from '../../workflows/stepLevels';

type Step = WorkflowRunPreview['steps'][number];
type Problem = WorkflowRunPreview['problems'][number];

type ModeName = (mode: NonNullable<Step['profiles'][number]['permissionMode']>) => string;

function Partner({ profile, modeName }: { profile: Step['profiles'][number]; modeName?: ModeName }) {
  const { t } = useTranslation('workspace');
  const mode = profile.permissionMode && modeName ? modeName(profile.permissionMode) : profile.permissionMode;
  const settings = [profile.harness, profile.model, profile.effort, mode].filter(Boolean).join(' · ');
  return (
    <span className="workflow-partner">
      <span className="workflow-partner-name">{profile.name}</span>
      <span className="workflow-meta">{profile.harness === null ? t('workflow.start.noSuchProfile') : settings}</span>
    </span>
  );
}

/** A reason with what to do about it and what it is about; what the hub said, for one without words here. */
export function ProblemText({ problem }: { problem: Problem }) {
  const { t } = useTranslation('workspace');
  const worded = problemText(t, problem.code);
  return (
    <span className="workflow-problem">
      <span>{worded ?? <VisibleText text={problem.message} />}</span>
      {worded !== null && problem.detail !== undefined && !AUTOMATION_FIELDS.has(problem.detail) && <span className="workflow-meta"><VisibleText text={problem.detail} /></span>}
    </span>
  );
}

/** What would be run: the steps, in the order they can begin. */
export default function StepPreviewList({ steps, problems, marks, modeName }: {
  steps: Step[];
  problems: Problem[];
  /** The steps that are not as they were last shown. */
  marks?: ReadonlyMap<string, StepMark>;
  /** How a permission mode reads here; as it is written where not given. */
  modeName?: ModeName;
}) {
  const { t } = useTranslation('workspace');
  const labelOf = (id: string) => steps.find((step) => step.id === id)!.label;
  const listId = useId();
  return (
    <ol className="workflow-levels" aria-label={t('workflow.start.steps')}>
      {byLevel(steps).map(({ level, relation, steps: grouped }) => (
        <li key={level}>
          {grouped.length > 1 && <p className="workflow-level-label">{t(`workflow.level.${relation}`)}</p>}
          <ul className={grouped.length > 1 ? 'workflow-steps is-beside' : 'workflow-steps'}>
            {grouped.map((step) => (
              <li
                key={step.id}
                className="workflow-step"
                // Where the person is taken to when this step is not as it was shown.
                {...(marks?.has(step.id) && { 'data-marked': true, tabIndex: -1, 'aria-labelledby': `${listId}${step.id}` })}
              >
                <div id={`${listId}${step.id}`} className="workflow-step-head">
                  <span className="workflow-step-name"><VisibleText text={step.label} /></span>
                  {marks?.has(step.id) && <Chip tone="red">{t(`workflow.start.mark.${marks.get(step.id)!}`)}</Chip>}
                  {step.kind === 'evaluate' && <Chip tone="purple">{t('workflow.evaluate')}</Chip>}
                  {step.kind === 'threads' && <Chip tone="purple">{t('workflow.threads')}</Chip>}
                  <Chip tone={step.writes ? 'orange' : 'default'}>{t(step.writes ? 'workflow.writes' : 'workflow.readsOnly')}</Chip>
                  {step.confirm && <Chip tone="accent">{t('workflow.confirms')}</Chip>}
                </div>
                <p className="workflow-meta">
                  {step.kind === 'threads' ? <VisibleText text={t('workflow.runsEach', { workflow: step.workflow })} />
                    : step.skill !== null ? t('workflow.skill', { skill: step.skill }) : <VisibleText text={step.question!} />}
                </p>
                <StepCondition step={step} labelOf={labelOf} />
                <div className="workflow-partners">
                  {step.profiles.map((profile, lane) => <Partner key={lane} profile={profile} modeName={modeName} />)}
                </div>
                {problems.filter((problem) => problem.stepId === step.id).map((problem, index) => (
                  <p key={index} className="workflow-step-problem" data-problem tabIndex={-1}><ProblemText problem={problem} /></p>
                ))}
              </li>
            ))}
          </ul>
        </li>
      ))}
    </ol>
  );
}
