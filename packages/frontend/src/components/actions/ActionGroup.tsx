import { useId } from 'react';
import { useTranslation } from 'react-i18next';
import { Icon } from '../ui/Icon';
import { VisibleText } from '../ui';
import ActionRow from './ActionRow';
import type { ActionStore } from './actionStore';
import { isSelected, type Group, type ListKind } from './listModel';
import type { RowText } from './OpenItemDialog';
import type { RowCursor } from './rowCursor';
import type { SendAnswers } from './useSendAnswers';
import { useActionState } from './useWaitingItems';

interface ActionGroupProps {
  group: Group;
  mode: ListKind;
  open: boolean;
  onToggle: (id: string) => void;
  store: ActionStore;
  answers: SendAnswers;
  onOpen: (text: RowText) => void;
  cursor: RowCursor;
}

export default function ActionGroup({ group, mode, open, onToggle, store, answers, onOpen, cursor }: ActionGroupProps) {
  const { t } = useTranslation('workspace');
  const listId = useId();
  const nameId = useId();
  const live = group.rows.filter((row) => !row.gone);
  const selected = useActionState(store, (state) => live.filter((row) => (
    row.item !== null && isSelected(row.item, state.drafts[row.key], state.held[row.key])
  )).length);
  const name = {
    thread: () => group.name!,
    wiki: () => (group.name ? t('actions.group.wikiOf', { name: group.name }) : t('actions.group.wiki')),
    project: () => group.name!,
    other: () => t('actions.group.other'),
    orphan: () => t('actions.group.orphan'),
  }[group.kind]();

  return (
    <section className="action-group">
      <h3 className="action-group-head">
        <button type="button" aria-expanded={open} aria-controls={listId} onClick={() => onToggle(group.id)}>
          <Icon name={open ? 'chevron-down' : 'chevron-right'} size={14} />
          {group.number !== null && <span className="action-group-number">#{group.number}</span>}
          <span id={nameId} className="action-group-name"><VisibleText text={name} oneLine /></span>
          <span className="action-group-count">{t('actions.group.count', { count: live.length })}</span>
          {selected > 0 && <span className="action-group-selected">{t('actions.group.selected', { count: selected })}</span>}
        </button>
      </h3>
      <ul id={listId} hidden={!open}>
        {group.rows.map((row) => (
          <ActionRow key={row.key} row={row} mode={mode} store={store} answers={answers} onOpen={onOpen} cursor={cursor} groupNameId={nameId} />
        ))}
      </ul>
    </section>
  );
}
