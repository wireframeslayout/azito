import type { RouteResponse } from '@azito/contract';
import { useTranslation } from 'react-i18next';
import { formatDateTime } from '../../../storage/entryText';
import { choiceLabel } from '../../actionTypes';
import QuoteCard, { AgentText } from '../QuoteCard';
import RadioChoices from '../RadioChoices';
import { defineKind, type DetailProps } from '../kindTypes';

type Action = RouteResponse<'GET /api/actions/:id'>;
type ActionDraft = { action: 'choose'; optionId: string };

function Content({ detail }: DetailProps<Action, ActionDraft>) {
  const { t, i18n } = useTranslation('workspace');
  return (
    <>
      {detail.detail && <div className="action-surface"><AgentText content={detail.detail} /></div>}
      {detail.blocks && (
        <section className="action-section">
          <h4>{t('actions.detail.blocks')}</h4>
          <div className="action-surface"><AgentText content={detail.blocks} /></div>
        </section>
      )}
      {detail.evidence.length > 0 && (
        <section className="action-section">
          <h4>{t('actions.detail.evidence')}</h4>
          {detail.evidence.map((entry, index) => (entry.type === 'reason'
            ? <QuoteCard key={index} label={t('actions.detail.reason')} content={entry.text} />
            : (
              <QuoteCard key={index} label={t('actions.detail.quote')} content={entry.text} source={entry.source} url={entry.url}
                when={entry.capturedAt ? t('actions.detail.capturedAt', { at: formatDateTime(entry.capturedAt, i18n.language) }) : t('actions.detail.capturedUnknown')}
              />
            )))}
        </section>
      )}
    </>
  );
}

function Answer({ item, detail, draft, setDraft, press, disabled, outdated }: DetailProps<Action, ActionDraft>) {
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
    />
  );
}

export const actionKind = defineKind<Action, ActionDraft>({
  Content,
  Answer,
  missing: (_detail, draft) => (draft ? null : 'choose'),
  contentOf: ({ title, detail, options, recommended, evidence, blocks, irreversible }) => ({
    title,
    detail,
    options: JSON.stringify([options, recommended]),
    evidence: JSON.stringify(evidence),
    blocks: blocks ?? '',
    irreversible: String(irreversible),
  }),
  // A to-do is read here; saying it is done has no screen yet.
  unanswerable: (item) => (item.kind === 'todo' ? 'noAnswerScreen' : null),
});
