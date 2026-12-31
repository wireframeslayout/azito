import type { RouteResponse } from '@azito/contract';
import { useTranslation } from 'react-i18next';
import { choiceLabel, itemKey } from '../../actionTypes';
import Evidence from '../Evidence';
import { AgentText } from '../QuoteCard';
import RadioChoices from '../RadioChoices';
import TodoBody from '../TodoBody';
import { defineKind, type DetailProps } from '../kindTypes';

type Action = RouteResponse<'GET /api/actions/:id'>;
type ActionDraft = { action: 'choose'; optionId: string } | { action: 'done' };

function Content({ item, detail }: DetailProps<Action, ActionDraft>) {
  const { t } = useTranslation('workspace');
  if (item.kind === 'todo') return <TodoBody itemKey={itemKey(item)} detail={detail} />;
  return (
    <>
      {detail.detail && <div className="action-surface"><AgentText content={detail.detail} /></div>}
      {detail.blocks && (
        <section className="action-section">
          <h4>{t('actions.detail.blocks')}</h4>
          <div className="action-surface"><AgentText content={detail.blocks} /></div>
        </section>
      )}
      <Evidence evidence={detail.evidence} />
    </>
  );
}

function Answer({ item, detail, draft, setDraft, press, disabled, outdated, missing }: DetailProps<Action, ActionDraft>) {
  const { t } = useTranslation('workspace');
  if (item.kind === 'todo' || item.choices.length === 0) return null;
  const selected = draft?.action === 'choose' ? draft.optionId : null;
  return (
    <RadioChoices
      ariaLabel={t('actions.choices')}
      press={press}
      // The list's choices, in its order, so that both say the same of the same value.
      choices={item.choices.map((choice) => ({
        value: choice.id,
        label: choiceLabel(choice),
        description: detail.options.find((option) => option.id === choice.id)?.description,
        hint: choice.recommended ? t('actions.recommended') : undefined,
      }))}
      value={selected}
      // Pressing the chosen one takes it away, as in the list; over changed content it chooses it anew.
      onSelect={(optionId) => setDraft(optionId === selected && !outdated ? null : { action: 'choose', optionId })}
      disabled={disabled}
      answerMissing={missing === 'choose' || missing === 'reselect'}
    />
  );
}

export const actionKind = defineKind<Action, ActionDraft>({
  Content,
  Answer,
  // A to-do has one answer: the press that sends it is what chooses it.
  fixedAnswer: (item) => (item.kind === 'todo' ? item.choices[0]!.answer as ActionDraft : null),
  missing: (_detail, draft, item) => (draft || item.kind === 'todo' ? null : 'choose'),
  contentOf: ({ title, detail, options, recommended, evidence, blocks, irreversible }) => ({
    title,
    detail,
    options: JSON.stringify([options, recommended]),
    evidence: JSON.stringify(evidence),
    blocks: blocks ?? '',
    irreversible: String(irreversible),
  }),
});
