import type { TFunction } from 'i18next';
import type { AutomationPreviewView, AutomationView } from '@azito/contract';
import { repositoryLabel } from './repositoryLabel';

type T = TFunction<'automations'>;

export function whenText(t: T, { trigger, target }: AutomationView): string {
  if (trigger.kind === 'issue') {
    const labels = target.kind === 'issues' ? target.labels : [];
    return labels.length > 0 ? t('review.when.labelled', { labels: labels.join(', ') }) : t('review.when.anyIssue');
  }
  const days = Array.isArray(trigger.days)
    ? trigger.days.map((day) => t(`form.weekday.${day as 0}`)).join(t('form.separator'))
    : t(`form.days.${trigger.days}`);
  return t('review.when.schedule', { days, times: trigger.times.join(t('form.separator')), zone: trigger.timeZone });
}

export function whatText(t: T, { automation, issueRepository }: AutomationPreviewView): string {
  const { target } = automation;
  if (target.kind === 'fixed') return t('review.what.fixed');
  const repository = issueRepository ? repositoryLabel(issueRepository) : `#${target.repositoryId}`;
  return target.labels.length > 0
    ? t('review.what.issuesLabelled', { repository, labels: target.labels.join(', ') })
    : t('review.what.issuesAll', { repository });
}
