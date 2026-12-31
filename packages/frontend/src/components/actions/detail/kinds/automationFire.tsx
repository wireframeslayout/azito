import type { RouteResponse } from '@azito/contract';
import { useTranslation } from 'react-i18next';
import { Notice, VisibleText } from '../../../ui';
import { choiceLabel } from '../../actionTypes';
import RadioChoices from '../RadioChoices';
import { contentKey, defineKind, type DetailProps } from '../kindTypes';

type Detail = Extract<RouteResponse<'GET /api/waiting-items/:source/:itemId'>['detail'], { automationName: string }>;
type FireDraft = { action: string };

/** An issue before an automation starts on it: its whole text, as the run is given it. */
function Content({ detail }: DetailProps<Detail, FireDraft>) {
  const { t } = useTranslation('workspace');
  const { issue, workflow } = detail;
  return (
    <>
      {detail.bodyChanged && <Notice tone="warning">{t('actions.detail.issue.bodyChanged')}</Notice>}
      {detail.reason && !detail.bodyChanged && <Notice tone="warning">{t(`actions.detail.issue.why.${detail.reason}`)}</Notice>}
      {detail.settings !== 'same' && <Notice tone="warning">{t(`actions.detail.issue.settings.${detail.settings}`)}</Notice>}
      <p className="action-meta-line">
        <VisibleText oneLine
          text={[detail.automationName, workflow.label ?? workflow.name, `${issue.repository}#${issue.number}`].join(' · ')}
        />
        {issue.author !== null && <span><VisibleText oneLine text={t('actions.detail.issue.author', { author: issue.author })} /></span>}
      </p>
      <section className="action-section">
        <h4>{t('actions.detail.issue.text')}</h4>
        <p className="action-issue-text" tabIndex={0}><VisibleText text={detail.text} /></p>
        {issue.url !== null && (
          <a className="action-quote-link" href={issue.url} target="_blank" rel="noopener noreferrer"><VisibleText text={issue.url} oneLine /></a>
        )}
      </section>
    </>
  );
}

function Answer({ item, draft, setDraft, holds, press, disabled, missing }: DetailProps<Detail, FireDraft>) {
  const { t } = useTranslation('workspace');
  return (
    <RadioChoices
      ariaLabel={t('actions.choices')}
      press={press}
      choices={item.choices.map((choice) => ({ value: choice.id, label: choiceLabel(choice) }))}
      value={draft && holds('decision') ? draft.action : null}
      onSelect={(action) => setDraft({ action }, ['decision'])}
      disabled={disabled}
      answerMissing={missing === 'choose' || missing === 'reselect'}
    />
  );
}

export const automationFireKind = defineKind<Detail, FireDraft>({
  Content,
  Answer,
  // The `rev` changes with the copy of the issue: an answer chosen for other words is chosen again.
  parts: (_detail, item) => ({ decision: contentKey(item.rev) }),
  used: () => ['decision'],
  missing: (_detail, draft) => (draft ? null : 'choose'),
  contentOf: ({ text, settings, workflow, issue }) => ({ text, settings, workflow: JSON.stringify(workflow), issue: JSON.stringify(issue) }),
});
