interface LevelStep {
  id: string;
  after: string[];
  when?: Record<string, string>;
}

/** `beside`: all of them go on. `oneOf`: the answers let one of them go on. `mixed`: the answers decide some of them. */
export type Relation = 'beside' | 'oneOf' | 'mixed';

export interface Level<S> {
  level: number;
  relation: Relation;
  steps: S[];
}

/**
 * The answers each step needs to be run: its own, and those every step it waits for needs, as a step whose every
 * dependency is skipped is skipped too. Steps are written after those they wait for.
 */
function conditionsOf(steps: readonly LevelStep[]): Map<string, ReadonlyMap<string, string>> {
  const conditions = new Map<string, ReadonlyMap<string, string>>();
  for (const step of steps) {
    const [first, ...others] = step.after.map((id) => conditions.get(id)!);
    const inherited = [...(first ?? [])].filter(([id, value]) => others.every((other) => other.get(id) === value));
    conditions.set(step.id, new Map([...inherited, ...Object.entries(step.when ?? {})]));
  }
  return conditions;
}

function relationOf(grouped: readonly ReadonlyMap<string, string>[]): Relation {
  const pairs = grouped.flatMap((one, index) => grouped.slice(index + 1).map((other) => (
    [...one].some(([id, value]) => other.has(id) && other.get(id) !== value)
  )));
  if (pairs.every((exclusive) => !exclusive)) return 'beside';
  return pairs.every((exclusive) => exclusive) ? 'oneOf' : 'mixed';
}

/**
 * The steps of one depth together (one more than the deepest step each waits for), in the order of the definition.
 */
export function byLevel<S extends LevelStep>(steps: readonly S[]): Level<S>[] {
  const depth = new Map<string, number>();
  const found = new Map<number, S[]>();
  for (const step of steps) {
    const level = 1 + Math.max(0, ...step.after.map((id) => depth.get(id)!));
    depth.set(step.id, level);
    const same = found.get(level);
    if (same) same.push(step);
    else found.set(level, [step]);
  }
  const conditions = conditionsOf(steps);
  return [...found].sort(([a], [b]) => a - b)
    .map(([level, grouped]) => ({ level, relation: relationOf(grouped.map((step) => conditions.get(step.id)!)), steps: grouped }));
}
