/** How deep each step stands: one more than the deepest step it waits for. Steps are written after those. */
export function stepLevels(steps: readonly { id: string; after: string[] }[]): number[] {
  const depth = new Map<string, number>();
  return steps.map((step) => {
    const own = 1 + Math.max(0, ...step.after.map((id) => depth.get(id)!));
    depth.set(step.id, own);
    return own;
  });
}

export interface Level<S> {
  level: number;
  steps: S[];
}

/** The steps that may go on beside each other together, in the order of the definition. */
export function byLevel<S extends { id: string; after: string[] }>(steps: readonly S[]): Level<S>[] {
  const levels = stepLevels(steps);
  const found = new Map<number, S[]>();
  steps.forEach((step, index) => {
    const same = found.get(levels[index]);
    if (same) same.push(step);
    else found.set(levels[index], [step]);
  });
  return [...found].sort(([a], [b]) => a - b).map(([level, grouped]) => ({ level, steps: grouped }));
}
