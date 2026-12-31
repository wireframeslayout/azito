import { useTranslation } from 'react-i18next';
import type { AutomationPreviewView } from '@azito/contract';
import { ProblemText } from '../../threads/workflow/StepPreviewList';
import { Button, Notice } from '../../ui';
import { destinationOf, type Destination } from './destinationOf';

/** Why it cannot be turned on, each with the way to where it is put right. */
export default function ReviewProblems({ problems, onGo, onTrust }: {
  problems: AutomationPreviewView['problems'];
  onGo: (destination: Destination) => void;
  onTrust: (path: string) => void;
}) {
  const { t } = useTranslation('automations');
  if (problems.length === 0) return null;
  return (
    <Notice tone="danger" role="alert">
      <p className="automation-strong">{t('review.problems')}</p>
      <ul className="automation-list">
        {problems.map((problem, index) => {
          const destination = destinationOf(problem);
          return (
            <li key={index} className="automation-problem">
              <ProblemText problem={problem} />
              {problem.code === 'trust_required' && problem.detail !== undefined
                ? <Button size="sm" onClick={() => onTrust(problem.detail!)}>{t('review.trust')}</Button>
                : destination && <Button size="sm" onClick={() => onGo(destination)}>{t(`review.go.${destination}`)}</Button>}
            </li>
          );
        })}
      </ul>
    </Notice>
  );
}
