import type { ChatSession } from './sessionTypes';

const newest = (a: ChatSession, b: ChatSession): number => b.updatedAt.localeCompare(a.updatedAt) || b.id - a.id;

/**
 * The list with each fork under what it was forked from. A fork of a fork is one step in as well, under the first of them that
 * is listed; one whose source is not listed stands on its own. Most recently used first, by the newest of each family.
 */
export function familyOrder(sessions: readonly ChatSession[]): { session: ChatSession; under: boolean }[] {
  const listed = new Map(sessions.map((session) => [session.id, session]));
  const rootOf = (session: ChatSession): ChatSession => {
    let root = session;
    for (let source = listed.get(root.forkedFrom?.sessionId ?? -1); source; source = listed.get(root.forkedFrom?.sessionId ?? -1)) root = source;
    return root;
  };
  const families = new Map<number, ChatSession[]>();
  // Newest first, so that the families come out in the order of their newest and each is newest first inside.
  for (const session of [...sessions].sort(newest)) {
    const root = rootOf(session).id;
    families.set(root, [...(families.get(root) ?? []), session]);
  }
  return [...families].flatMap(([rootId, members]) => [
    { session: listed.get(rootId)!, under: false },
    ...members.filter((member) => member.id !== rootId).map((session) => ({ session, under: true })),
  ]);
}
