import { useTranslation } from 'react-i18next';
import type { AutomationPreviewView } from '@azito/contract';
import { ProblemText } from '../../threads/workflow/StepPreviewList';
import { Button, Notice, VisibleText } from '../../ui';
import { destinationOf, type Destination } from './destinationOf';

type Problem = AutomationPreviewView['problems'][number];

interface Grouped {
  problem: Problem;
  destination: Destination | null;
  /** What it is about, where the problems differ in it. */
  details: string[];
  stepIds: string[];
}

/** The same reason put right in the same place is said once. A folder to be trusted is one for each folder. */
function grouped(problems: Problem[]): Grouped[] {
  const groups = new Map<string, Grouped>();
  for (const problem of problems) {
    const destination = destinationOf(problem);
    const key = JSON.stringify([problem.code, destination, problem.code === 'trust_required' ? problem.detail : null]);
    const group = groups.get(key) ?? { problem, destination, details: [], stepIds: [] };
    if (problem.detail !== undefined && !group.details.includes(problem.detail)) group.details.push(problem.detail);
    if (problem.stepId !== null && !group.stepIds.includes(problem.stepId)) group.stepIds.push(problem.stepId);
    groups.set(key, group);
  }
  return [...groups.values()];
}

/** Why it cannot be turned on, each with the way to where it is put right. */
export default function ReviewProblems({ problems, steps, onGo, onTrust }: {
  problems: AutomationPreviewView['problems'];
  steps: AutomationPreviewView['steps'];
  onGo: (destination: Destination) => void;
  onTrust: (path: string) => void;
}) {
  const { t } = useTranslation('automations');
  if (problems.length === 0) return null;
  return (
    <Notice tone="danger" role="alert">
      <p className="automation-strong">{t('review.problems')}</p>
      <ul className="automation-list">
        {grouped(problems).map(({ problem, destination, details, stepIds }) => (
          <li key={`${problem.code}:${destination}:${details[0]}`} className="automation-problem">
            <span>
              <ProblemText problem={{ ...problem, ...(details.length > 0 && { detail: details.join(t('form.separator')) }) }} />
              {stepIds.length > 0 && (
                <span className="automation-meta">
                  <VisibleText text={t('review.problemSteps', { steps: stepIds.map((id) => steps.find((step) => step.id === id)!.label).join(t('form.separator')) })} />
                </span>
              )}
            </span>
            {problem.code === 'trust_required' && problem.detail !== undefined
              ? <Button size="sm" onClick={() => onTrust(problem.detail!)}>{t('review.trust')}</Button>
              : destination && <Button size="sm" onClick={() => onGo(destination)}>{t(`review.go.${destination}`)}</Button>}
          </li>
        ))}
      </ul>
    </Notice>
  );
}
