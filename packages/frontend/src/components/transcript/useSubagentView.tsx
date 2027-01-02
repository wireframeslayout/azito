import { useCallback, useMemo, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import type { HeadingPanel } from './headingPanel';
import SubagentBar from './SubagentBar';
import SubagentConversation from './SubagentConversation';
import SubagentMenu, { subagentsLabel } from './SubagentMenu';
import { groupSubagents } from './subagents';
import type { Subagents } from './useSubagents';
import type { TranscriptSource } from './useTranscriptFeed';

interface Options {
  subagents: Subagents;
  /** Where a subagent's conversation is read. Must keep its identity: a new one reloads what is shown. */
  sourceFor: (agentId: string) => TranscriptSource;
  /** The chat's read-only input; `draftKey` is one no draft of the parent is under. */
  composer: (draftKey: string) => ReactNode;
  waiting: boolean;
  isVisible?: boolean;
}

/** What a chat puts on the screen for its subagents: the heading's button, the conversation over the parent's, and the links. */
export function useSubagentView({ subagents, sourceFor, composer, waiting, isVisible = true }: Options) {
  const { agents, error, selected, select, refresh } = subagents;
  const buttonRef = useRef<HTMLButtonElement>(null);
  const { t } = useTranslation('transcript');
  const [asked, setAsked] = useState(false);
  const selectedId = selected?.id ?? null;
  const source = useMemo(() => (selectedId === null ? null : sourceFor(selectedId)), [selectedId, sourceFor]);

  const back = useCallback(() => {
    select(null);
    buttonRef.current?.focus({ preventScroll: true });
  }, [select]);

  const openerFor = useMemo(() => {
    const byCall = new Map(agents.flatMap((agent) => (agent.toolUseId === null ? [] : [[agent.toolUseId, agent.id] as const])));
    return (toolUseId: string) => {
      const agentId = byCall.get(toolUseId);
      if (agentId === undefined) return null;
      return () => {
        select(agentId);
        // The row that was pressed is about to be covered.
        buttonRef.current?.focus({ preventScroll: true });
      };
    };
  }, [agents, select]);

  const order = groupSubagents(agents).flatMap((group) => group.agents);
  const at = order.findIndex((agent) => agent.id === selectedId);
  const step = (to: number) => (order[to] ? () => select(order[to].id) : undefined);

  const panel: HeadingPanel = {
    render: (anchorRef) => (
      <SubagentMenu
        buttonRef={buttonRef} anchorRef={anchorRef} asked={asked} onAsk={setAsked}
        agents={agents} selected={selectedId} onSelect={select} error={error} onRetry={refresh}
      />
    ),
    open: asked,
    close: () => setAsked(false),
    row: agents.length > 0 || error !== null
      ? { label: subagentsLabel(t, agents.length, error !== null), count: agents.length, alert: error !== null, open: () => setAsked(true) }
      : null,
  };

  return {
    openerFor,
    panel,
    cover: selected && source ? (
      <SubagentConversation
        key={selected.id}
        conversationKey={`subagent:${selected.id}`}
        source={source}
        header={<SubagentBar name={selected.name} onBack={back} onPrevious={step(at - 1)} onNext={step(at + 1)} waiting={waiting} />}
        composer={composer(`subagent-${selected.id}`)}
        isVisible={isVisible}
      />
    ) : undefined,
  };
}
