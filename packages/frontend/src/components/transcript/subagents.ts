export interface Subagent {
  id: string;
  name: string;
  description: string;
  agentType: string;
  model: string | null;
  status: 'finished' | 'unknown';
  /** The `tool_use` of the parent conversation that started it; null where Claude Code does not record it. */
  toolUseId: string | null;
  startedAtMs: number | null;
}

/** The list can be narrowed from this many on. */
export const FILTER_FROM = 8;

/** Newest first; one whose start is not known goes last. */
function byNewest(a: Subagent, b: Subagent): number {
  if (a.startedAtMs === b.startedAtMs) return 0;
  if (a.startedAtMs === null) return 1;
  if (b.startedAtMs === null) return -1;
  return b.startedAtMs - a.startedAtMs;
}

/** In the order the list shows them: those not seen to have ended, then the finished ones. */
export function groupSubagents(agents: readonly Subagent[]): { status: Subagent['status']; agents: Subagent[] }[] {
  const newest = [...agents].sort(byNewest);
  return (['unknown', 'finished'] as const)
    .map((status) => ({ status, agents: newest.filter((agent) => agent.status === status) }))
    .filter((group) => group.agents.length > 0);
}

export function matchesSubagent(agent: Subagent, query: string): boolean {
  const wanted = query.trim().toLowerCase();
  return [agent.name, agent.agentType, agent.description].some((text) => text.toLowerCase().includes(wanted));
}
