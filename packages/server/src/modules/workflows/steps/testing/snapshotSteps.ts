import type { SnapshotAgentStep, SnapshotEvaluateStep } from '../../snapshot/RunSnapshotContent';

/** A snapshot step with the defaults a test does not care about. */
export function step(id: string, after: string[] = [], more: Partial<SnapshotAgentStep> = {}): SnapshotAgentStep {
  return { id, label: id, skill: 'sk', after, confirm: false, writes: false, conversation: 'new', profiles: ['p1'], ...more };
}

export function evaluate(
  id: string, choices: string[], after: string[] = [], more: Partial<SnapshotEvaluateStep> = {},
): SnapshotEvaluateStep {
  return { id, kind: 'evaluate', label: id, question: 'Which?', choices, after, confirm: false, profiles: ['p1'], ...more };
}

/** A step of a kind this build does not know. */
export function unknownKind(id: string, after: string[] = []): SnapshotAgentStep {
  return { ...step(id, after), kind: 'mystery' as 'agent' };
}
