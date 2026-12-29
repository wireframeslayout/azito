import { useState, type KeyboardEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '../ui';
import { FilterField } from '../ui/FilterField';
import { FILTER_FROM, groupSubagents, matchesSubagent, type Subagent } from './subagents';
import type { SubagentListError } from './useSubagents';

export interface SubagentListProps {
  agents: readonly Subagent[];
  selected: string | null;
  onSelect: (id: string) => void;
  error: SubagentListError | null;
  onRetry: () => void;
}

/** Up and down move between the rows; from the filter, down goes to the first. */
function moveBetweenRows(event: KeyboardEvent<HTMLDivElement>): void {
  if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
  if (event.nativeEvent.isComposing) return;
  const rows = Array.from(event.currentTarget.querySelectorAll<HTMLElement>('.subagent-row'));
  if (rows.length === 0) return;
  event.preventDefault();
  const at = rows.indexOf(document.activeElement as HTMLElement);
  const next = event.key === 'ArrowDown' ? Math.min(at + 1, rows.length - 1) : Math.max(at - 1, 0);
  rows[next].focus();
}

export default function SubagentList({ agents, selected, onSelect, error, onRetry }: SubagentListProps) {
  const { t } = useTranslation('transcript');
  const [query, setQuery] = useState('');
  const filtering = agents.length >= FILTER_FROM;
  const shown = filtering ? agents.filter((agent) => matchesSubagent(agent, query)) : agents;
  return (
    <div className="subagent-list" onKeyDown={moveBetweenRows}>
      {filtering && <FilterField label={t('subagents.filter')} value={query} onChange={setQuery} />}
      <div aria-live="polite">
        {error && (
          <div className="subagent-list-error">
            <span>{error.reason ? t(`windowChat.notFound.${error.reason}`) : t('subagents.error')}</span>
            <Button size="sm" onClick={onRetry}>{t('windowChat.retry')}</Button>
          </div>
        )}
        {agents.length > 0 && shown.length === 0 && <p className="subagent-list-empty">{t('subagents.noMatch')}</p>}
      </div>
      <div className="subagent-list-rows">
        {/* One list: a row whose subagent finishes moves to the other group as the same element, and keeps the focus. */}
        <ul>
          {groupSubagents(shown).flatMap((group) => [
            <li key={`group:${group.status}`}>
              <h3 className="subagent-group">{t(`subagents.groups.${group.status}`)}</h3>
            </li>,
            ...group.agents.map((agent) => (
              <li key={agent.id}>
                <button type="button" className={`subagent-row row-hover${agent.id === selected ? ' row-selected' : ''}`} aria-current={agent.id === selected ? 'true' : undefined} onClick={() => onSelect(agent.id)}>
                  <span className="subagent-row-name">{agent.name}</span>
                  {agent.description !== agent.name && <span className="subagent-row-description">{agent.description}</span>}
                  <span className="subagent-row-meta">{[agent.agentType, agent.model].filter(Boolean).join(' · ')}</span>
                </button>
              </li>
            )),
          ])}
        </ul>
      </div>
    </div>
  );
}
