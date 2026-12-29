// The routes through a workflow with `evaluate` steps: which steps run, for every combination of answers. The definition
// check and the run decide with the same rule (`skipsStep`). No side effects.

/** A definition with more combinations of answers than this is refused. */
export const MAX_ANSWER_COMBINATIONS = 256;

export interface RouteStep {
  id: string;
  after: readonly string[];
  when?: Readonly<Record<string, string>>;
  /** Present on an `evaluate` step: its answers. */
  choices?: readonly string[];
}

export interface WorkflowRoute {
  /** The answer of every `evaluate` step, also of one this route skips. */
  answers: ReadonlyMap<string, string>;
  running: ReadonlySet<string>;
}

/**
 * Whether a step whose dependencies are all settled is skipped: an answer it asks for was not given, or everything it
 * waits for was skipped.
 */
export function skipsStep(
  step: Pick<RouteStep, 'after' | 'when'>,
  ran: (id: string) => boolean,
  answerOf: (id: string) => string | null | undefined,
): boolean {
  const unmet = Object.entries(step.when ?? {}).some(([id, value]) => !ran(id) || answerOf(id) !== value);
  return unmet || (step.after.length > 0 && step.after.every((id) => !ran(id)));
}

export function countAnswerCombinations(steps: readonly Pick<RouteStep, 'choices'>[]): number {
  return steps.reduce((count, step) => count * (step.choices === undefined ? 1 : new Set(step.choices).size), 1);
}

/** Every route of steps written after the ones they wait for. Check `countAnswerCombinations` first. */
export function enumerateRoutes(steps: readonly RouteStep[]): WorkflowRoute[] {
  let combinations: ReadonlyMap<string, string>[] = [new Map()];
  for (const { id, choices } of steps) {
    if (choices === undefined) continue;
    combinations = combinations.flatMap((answers) => [...new Set(choices)].map((choice) => new Map([...answers, [id, choice]])));
  }
  return combinations.map((answers) => {
    const running = new Set<string>();
    for (const step of steps) {
      if (!skipsStep(step, (id) => running.has(id), (id) => answers.get(id))) running.add(step.id);
    }
    return { answers, running };
  });
}
