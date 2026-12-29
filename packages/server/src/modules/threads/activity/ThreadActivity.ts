import type { ThreadActivityEvent } from '@azito/contract';
import { ThreadError } from '../Thread';
import { SqliteThreadActivityRepository, type ActivityCursor, type SessionProposalActivity } from './SqliteThreadActivityRepository';

const EVENT_KINDS = new Set<ThreadActivityEvent['kind']>([
  'conversation_started', 'conversation_archived', 'turn_ended', 'question_answered', 'run_started', 'run_ended',
  'step_ended', 'action_created', 'action_answered', 'action_done', 'action_withdrawn', 'reference_added',
  'note_updated', 'wiki_proposed', 'wiki_applied', 'subthread_created', 'thread_archived',
]);

export class ThreadActivityError extends Error {
  constructor(readonly code: 'invalid_cursor') {
    super(code);
  }
}

function encode(cursor: ActivityCursor): string {
  return Buffer.from(JSON.stringify([cursor.at, cursor.kind, cursor.sourceId]), 'utf8').toString('base64url');
}

function decode(value: string): ActivityCursor {
  try {
    if (Buffer.from(value, 'base64url').toString('base64url') !== value) throw new Error('encoding');
    const parsed: unknown = JSON.parse(Buffer.from(value, 'base64url').toString('utf8'));
    if (!Array.isArray(parsed) || parsed.length !== 3) throw new Error('shape');
    const [at, kind, sourceId] = parsed as [unknown, unknown, unknown];
    if (typeof at !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(at) || new Date(at).toISOString() !== at) throw new Error('time');
    if (typeof kind !== 'string' || !EVENT_KINDS.has(kind as ThreadActivityEvent['kind'])) throw new Error('kind');
    if (typeof sourceId !== 'number' || !Number.isSafeInteger(sourceId) || sourceId < 1) throw new Error('id');
    return { at, kind: kind as ThreadActivityEvent['kind'], sourceId };
  } catch {
    throw new ThreadActivityError('invalid_cursor');
  }
}

export class ThreadActivity {
  constructor(
    private readonly repository: SqliteThreadActivityRepository,
    private readonly proposalsOf: (sessionIds: number[]) => SessionProposalActivity[],
  ) {}

  list(threadId: number, options: { limit?: number; before?: string }): { events: ThreadActivityEvent[]; next: string | null } {
    if (!this.repository.exists(threadId)) throw new ThreadError('thread_not_found', `Thread ${threadId} does not exist`);
    const limit = options.limit ?? 50;
    const cursor = options.before === undefined ? null : decode(options.before);
    const rows = this.repository.page(threadId, limit, cursor, this.proposalsOf);
    const hasNext = rows.length > limit;
    const page = rows.slice(0, limit);
    const events = page.map(({ _sourceId: _ignored, ...event }) => event) as ThreadActivityEvent[];
    const last = page.at(-1);
    return { events, next: hasNext && last ? encode({ at: last.at, kind: last.kind, sourceId: last._sourceId }) : null };
  }
}
