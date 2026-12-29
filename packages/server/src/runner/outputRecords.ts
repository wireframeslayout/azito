import { keptFields, type HarnessReader } from '../shared/sessionRunner/harness/HarnessEvents';
import type { OutputRecord } from '../shared/sessionRunner/protocol';

/** What the runner's own records say; the harness's lines are shortened by its reader. */
const RUNNER_FIELDS = ['type', 'request_id', 'code', 'signal', 'background', 'selfTurn', 'reason', 'instance', 'stderrTail', 'descriptions', 'pids'];

export function isEssential(reader: HarnessReader, source: OutputRecord['source'], data: Record<string, unknown>): boolean {
  return source === 'runner' || reader.isEssential(data);
}

export function shortened(reader: HarnessReader, source: OutputRecord['source'], data: Record<string, unknown>): Record<string, unknown> {
  return source === 'runner' ? keptFields(data, RUNNER_FIELDS) : reader.shortened(data);
}
