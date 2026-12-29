import type { SnapshotStep } from '../../snapshot/RunSnapshotContent';

/** A snapshot step with the defaults a test does not care about. */
export function step(id: string, after: string[] = [], more: Partial<SnapshotStep> = {}): SnapshotStep {
  return { id, label: id, skill: 'sk', after, confirm: false, writes: false, conversation: 'new', profiles: ['p1'], ...more };
}
