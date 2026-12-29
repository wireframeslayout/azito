import { createHash } from 'node:crypto';
import type { PendingRequest } from './PendingRequest';

/** Changes when what is asked changes: a request first seen without its input gets it later. */
export function requestRev({ input, suggestions }: PendingRequest): string {
  return createHash('sha256').update(JSON.stringify([input, suggestions])).digest('hex');
}
