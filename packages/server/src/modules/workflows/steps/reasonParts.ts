/**
 * A piece of why a step failed or waits: the words of the hub's and what an agent, or the program it runs in, wrote after
 * them. Kept apart where it is written, so that no screen has to tell them apart by what they say.
 */
export interface ReasonPart {
  hub: string | null;
  agent: string | null;
}

export const hubPart = (hub: string): ReasonPart => ({ hub, agent: null });
export const agentPart = (agent: string): ReasonPart => ({ hub: null, agent });

const renderPart = ({ hub, agent }: ReasonPart): string => (
  hub === null ? agent! : agent === null ? hub : `${hub}: ${agent}`
);

/** The one line the row's `reason` holds. */
export const renderReason = (parts: readonly ReasonPart[]): string | null => parts.map(renderPart).join('; ') || null;

/** With a word of the hub's before all of it: `word: what was there`. */
export function prefixed(word: string, parts: readonly ReasonPart[]): ReasonPart[] {
  const [first, ...rest] = parts;
  if (!first) return [hubPart(word)];
  return [{ hub: first.hub === null ? word : `${word}: ${first.hub}`, agent: first.agent }, ...rest];
}

/**
 * The parts of a row's reason. Those kept count only while they still make up the reason: a hub of an earlier version
 * writes the reason alone. Where the writer is not known, all of it may be an agent's.
 */
export function reasonPartsOf(reason: string | null, kept: string | null): ReasonPart[] {
  if (reason === null) return [];
  if (kept !== null) {
    const parts = JSON.parse(kept) as ReasonPart[];
    if (renderReason(parts) === reason) return parts;
  }
  return [agentPart(reason)];
}
