import type { RouteResponse } from '@azito/contract';
import { useTranslation } from 'react-i18next';
import { VisibleText } from '../../../ui';
import { choiceLabel } from '../../actionTypes';
import RadioChoices from '../RadioChoices';
import { contentKey, defineKind, type DetailProps } from '../kindTypes';

type Detail = Extract<RouteResponse<'GET /api/waiting-items/:source/:itemId'>['detail'], { dependents: unknown }>;
type ItemDraft = { action: string };

function Content({ detail }: DetailProps<Detail, ItemDraft>) {
  const { t } = useTranslation('workspace');
  const { retry, merge } = detail;
  return (
    <>
      {detail.attempt > 0 && <p className="action-meta-line">{t('actions.detail.step.attempt', { attempt: detail.attempt })}</p>}
      <section className="action-section">
        <h4>{t('actions.detail.item.reason')}</h4>
        <p className="action-meta-line"><VisibleText text={detail.reason} /></p>
      </section>
      {merge && (
        <section className="action-section">
          <h4>{t('actions.detail.item.merge')}</h4>
          {([['parentFolder', merge.parent], ['subFolder', merge.sub]] as const).map(([name, { path, branch }]) => (
            <p key={name} className="action-meta-line">
              <VisibleText text={t(`actions.detail.item.${name}`, { path: path ?? '—', branch: branch ?? '—' })} />
            </p>
          ))}
          {merge.seenHead !== null && (
            <p className="action-meta-line">
              <VisibleText text={t('actions.detail.item.headMoved', { known: merge.knownHead?.slice(0, 12) ?? '—', seen: merge.seenHead.slice(0, 12) })} />
            </p>
          )}
        </section>
      )}
      {detail.dependents.length > 0 && (
        <section className="action-section">
          <h4>{t('actions.detail.item.dependents')}</h4>
          {detail.dependents.map(({ threadId, title }) => (
            <p key={threadId} className="action-meta-line"><VisibleText text={`#${threadId} ${title}`} oneLine /></p>
          ))}
        </section>
      )}
      <section className="action-section">
        <h4>{t('actions.detail.item.retry')}</h4>
        <p className="action-meta-line">
          {!retry.continues && (retry.takenPath === null
            ? t('actions.detail.item.newWorktree')
            : <VisibleText text={t('actions.detail.item.takenFolder', { path: retry.takenPath })} />)}
          {retry.continues && (retry.uncommittedFiles === null
            ? t('actions.detail.item.uncommittedUnknown')
            : t('actions.detail.item.uncommitted', { count: retry.uncommittedFiles }))}
        </p>
      </section>
    </>
  );
}

function Answer({ item, draft, setDraft, holds, press, disabled, missing }: DetailProps<Detail, ItemDraft>) {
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

export const runItemKind = defineKind<Detail, ItemDraft>({
  Content,
  Answer,
  // The `rev` is the hub's own name of what a choice would do: the attempt, the reason and the sub-threads that wait.
  parts: (_detail, item) => ({ decision: contentKey(item.rev) }),
  used: () => ['decision'],
  missing: (_detail, draft) => (draft ? null : 'choose'),
  contentOf: ({ reason, attempt, dependents, retry, merge }) => ({
    reason,
    merge: JSON.stringify(merge),
    attempt: String(attempt),
    dependents: JSON.stringify(dependents),
    retry: JSON.stringify(retry),
  }),
});
