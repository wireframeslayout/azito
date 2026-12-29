import type { ThreadActivityEvent } from '@azito/contract';
import type { SqliteDatabase } from '../../../shared/db/Database';
import { FINISHED_TURN_STATES } from '../../sessions/Session';
import { toAction, type ActionRow } from '../../actions/SqliteActionRepository';
import { toReference, type ReferenceRow } from '../references/SqliteThreadReferenceRepository';

export interface ActivityCursor {
  at: string;
  kind: ThreadActivityEvent['kind'];
  sourceId: number;
}

export interface SessionProposalActivity {
  id: number;
  sessionId: number;
  scope: { type: 'global' } | { type: 'project'; projectId: number };
  pageId: string;
  title: string;
  status: 'pending' | 'applied' | 'rejected';
  createdAt: string;
  decidedAt: string | null;
}

type EventWithoutCursor = ThreadActivityEvent & { _sourceId: number };
type ProposalLookup = (sessionIds: number[]) => SessionProposalActivity[];

const ISO = (column: string): string => `strftime('%Y-%m-%dT%H:%M:%fZ', ${column})`;

function choiceOf(action: ReturnType<typeof toAction>): string | null {
  const answer = action.answer;
  if (answer?.action !== 'choose') return null;
  const choice = action.options.find((option) => option.id === answer.optionId);
  if (!choice) throw new Error(`Action ${action.id} has an answer for an unknown option`);
  return choice.label;
}

function eventId(kind: string, sourceId: number): string {
  return `${kind}:${sourceId}`;
}

export class SqliteThreadActivityRepository {
  constructor(private readonly db: SqliteDatabase) {}

  exists(threadId: number): boolean {
    return this.db.prepare('SELECT 1 FROM tasks WHERE id = ?').get(threadId) !== undefined;
  }

  page(threadId: number, limit: number, before: ActivityCursor | null, proposalsOf: ProposalLookup): EventWithoutCursor[] {
    const rows: EventWithoutCursor[] = [
      ...this.conversations(threadId, limit, before),
      ...this.turns(threadId, limit, before),
      ...this.questions(threadId, limit, before),
      ...this.runs(threadId, limit, before),
      ...this.steps(threadId, limit, before),
      ...this.actions(threadId, limit, before),
      ...this.references(threadId, limit, before),
      ...this.notes(threadId, limit, before),
      ...this.subthreads(threadId, limit, before),
      ...this.threadArchive(threadId, limit, before),
      ...this.wikiProposals(threadId, limit, before, proposalsOf),
    ];
    rows.sort((a, b) => {
      if (a.at !== b.at) return a.at < b.at ? 1 : -1;
      if (a.kind !== b.kind) return a.kind < b.kind ? 1 : -1;
      return b._sourceId - a._sourceId;
    });
    return rows.slice(0, limit + 1);
  }

  private select<T extends { at: string; source_id: number }>(
    kind: ThreadActivityEvent['kind'], threadId: number, limit: number, before: ActivityCursor | null, sql: string,
  ): T[] {
    const cursorWhere = before === null ? '' : `AND (${ISO('event_at')}, '${kind}', source_id) < (?, ?, ?)`;
    const query = `SELECT * FROM (${sql}) WHERE 1 = 1 ${cursorWhere} ORDER BY at DESC, '${kind}' COLLATE BINARY DESC, source_id DESC LIMIT ?`;
    const params: unknown[] = [threadId];
    if (before) params.push(before.at, before.kind, before.sourceId);
    params.push(limit + 1);
    return this.db.prepare(query).all(...params) as T[];
  }

  private conversations(threadId: number, limit: number, before: ActivityCursor | null): EventWithoutCursor[] {
    type Row = { at: string; source_id: number; number: number; title: string | null; archived_at: string | null };
    const created = this.select<Row>('conversation_started', threadId, limit, before, `
      SELECT ${ISO('created_at')} AS at, created_at AS event_at, id AS source_id, number, title, archived_at
      FROM sessions WHERE task_id = ? AND for_step = 0`);
    const archived = this.select<Row>('conversation_archived', threadId, limit, before, `
      SELECT ${ISO('archived_at')} AS at, archived_at AS event_at, id AS source_id, number, title, archived_at
      FROM sessions WHERE task_id = ? AND for_step = 0 AND archived_at IS NOT NULL`);
    return [
      ...created.map((row) => ({ id: eventId('conversation_started', row.source_id), at: row.at, kind: 'conversation_started' as const, sessionId: row.source_id, number: row.number, title: row.title, _sourceId: row.source_id })),
      ...archived.map((row) => ({ id: eventId('conversation_archived', row.source_id), at: row.at, kind: 'conversation_archived' as const, sessionId: row.source_id, number: row.number, title: row.title, _sourceId: row.source_id })),
    ];
  }

  private turns(threadId: number, limit: number, before: ActivityCursor | null): EventWithoutCursor[] {
    type Row = { at: string; source_id: number; session_id: number; number: number; title: string | null; state: 'completed' | 'interrupted' | 'broken' | 'failed'; started_at: string | null };
    const states = FINISHED_TURN_STATES.map((state) => `'${state}'`).join(',');
    return this.select<Row>('turn_ended', threadId, limit, before, `
      SELECT ${ISO('t.ended_at')} AS at, t.ended_at AS event_at, t.id AS source_id, s.id AS session_id, s.number, s.title, t.state, t.started_at
      FROM session_turns t JOIN sessions s ON s.id = t.session_id
      WHERE s.task_id = ? AND s.for_step = 0 AND t.ended_at IS NOT NULL AND t.state IN (${states})`)
      .map((row) => ({ id: eventId('turn_ended', row.source_id), at: row.at, kind: 'turn_ended', sessionId: row.session_id, number: row.number, title: row.title, state: row.state, startedAt: row.started_at === null ? null : new Date(row.started_at.includes('T') ? row.started_at : `${row.started_at.replace(' ', 'T')}Z`).toISOString(), _sourceId: row.source_id }));
  }

  private questions(threadId: number, limit: number, before: ActivityCursor | null): EventWithoutCursor[] {
    type Row = { at: string; source_id: number; session_id: number; number: number; title: string | null };
    return this.select<Row>('question_answered', threadId, limit, before, `
      SELECT ${ISO('p.answered_at')} AS at, p.answered_at AS event_at, p.id AS source_id, s.id AS session_id, s.number, s.title
      FROM pending_requests p JOIN sessions s ON s.id = p.session_id
      WHERE s.task_id = ? AND s.for_step = 0 AND p.kind = 'question' AND p.answered_at IS NOT NULL`)
      .map((row) => ({ id: eventId('question_answered', row.source_id), at: row.at, kind: 'question_answered', sessionId: row.session_id, number: row.number, title: row.title, _sourceId: row.source_id }));
  }

  private runs(threadId: number, limit: number, before: ActivityCursor | null): EventWithoutCursor[] {
    type Row = { at: string; source_id: number; number: number; status: string; end_reason: string | null };
    const started = this.select<Row>('run_started', threadId, limit, before, `
      SELECT ${ISO('started_at')} AS at, started_at AS event_at, id AS source_id, number, status, end_reason
      FROM runs WHERE task_id = ? AND started_at IS NOT NULL`);
    const ended = this.select<Row>('run_ended', threadId, limit, before, `
      SELECT ${ISO('ended_at')} AS at, ended_at AS event_at, id AS source_id, number, status, end_reason
      FROM runs WHERE task_id = ? AND ended_at IS NOT NULL`);
    return [
      ...started.map((row) => ({ id: eventId('run_started', row.source_id), at: row.at, kind: 'run_started' as const, runId: row.source_id, number: row.number, _sourceId: row.source_id })),
      ...ended.map((row) => ({ id: eventId('run_ended', row.source_id), at: row.at, kind: 'run_ended' as const, runId: row.source_id, number: row.number, status: row.status, endReason: row.end_reason, _sourceId: row.source_id })),
    ];
  }

  private steps(threadId: number, limit: number, before: ActivityCursor | null): EventWithoutCursor[] {
    type Row = { at: string; source_id: number; run_id: number; step_id: string; attempt: number; lane: number; state: string; summary: string | null };
    return this.select<Row>('step_ended', threadId, limit, before, `
      SELECT ${ISO('st.ended_at')} AS at, st.ended_at AS event_at, st.id AS source_id, st.run_id, st.step_id, st.attempt, st.lane, st.state, st.summary
      FROM run_steps st JOIN runs r ON r.id = st.run_id
      WHERE r.task_id = ? AND st.ended_at IS NOT NULL`)
      .map((row) => ({ id: eventId('step_ended', row.source_id), at: row.at, kind: 'step_ended', runId: row.run_id, stepId: row.step_id, attempt: row.attempt, lane: row.lane, state: row.state, summary: row.summary, _sourceId: row.source_id }));
  }

  private actions(threadId: number, limit: number, before: ActivityCursor | null): EventWithoutCursor[] {
    const specs = [
      ['action_created', 'created_at', '1 = 1'],
      ['action_answered', 'answered_at', "answered_at IS NOT NULL AND state IN ('answered', 'done')"],
      ['action_done', 'updated_at', "state = 'done'"],
      ['action_withdrawn', 'updated_at', "state = 'withdrawn'"],
    ] as const;
    return specs.flatMap(([kind, time, filter]) => this.select<ActionRow & { at: string; source_id: number }>(kind, threadId, limit, before, `
      SELECT ${ISO(time)} AS at, ${time} AS event_at, id AS source_id, * FROM actions WHERE thread_id = ? AND ${filter}`)
      .map((row) => {
        const action = toAction(row);
        return { id: eventId(kind, row.id), at: row.at, kind, actionId: action.id, actionKind: action.kind, title: action.title, choice: kind === 'action_answered' ? choiceOf(action) : null, _sourceId: row.id } as EventWithoutCursor;
      }));
  }

  private references(threadId: number, limit: number, before: ActivityCursor | null): EventWithoutCursor[] {
    type Row = ReferenceRow & { at: string; source_id: number };
    return this.select<Row>('reference_added', threadId, limit, before, `
      SELECT ${ISO('created_at')} AS at, created_at AS event_at, id AS source_id, * FROM thread_references WHERE thread_id = ?`)
      .map((row) => ({ id: eventId('reference_added', row.id), at: row.at, kind: 'reference_added', reference: toReference(row), _sourceId: row.id }));
  }

  private notes(threadId: number, limit: number, before: ActivityCursor | null): EventWithoutCursor[] {
    type Row = { at: string; source_id: number; version: number; updated_by_kind: 'operator' | 'session'; updated_by_id: number | null };
    return this.select<Row>('note_updated', threadId, limit, before, `
      SELECT ${ISO('updated_at')} AS at, updated_at AS event_at, version AS source_id, version, updated_by_kind, updated_by_id
      FROM thread_note_versions WHERE thread_id = ?`)
      .map((row) => ({ id: eventId('note_updated', row.source_id), at: row.at, kind: 'note_updated', version: row.version, by: row.updated_by_kind === 'operator' ? { kind: 'operator' } : { kind: 'session', sessionId: row.updated_by_id! }, _sourceId: row.source_id }));
  }

  private subthreads(threadId: number, limit: number, before: ActivityCursor | null): EventWithoutCursor[] {
    type Row = { at: string; source_id: number; title: string };
    return this.select<Row>('subthread_created', threadId, limit, before, `
      SELECT ${ISO('created_at')} AS at, created_at AS event_at, id AS source_id, title FROM tasks WHERE parent_id = ?`)
      .map((row) => ({ id: eventId('subthread_created', row.source_id), at: row.at, kind: 'subthread_created', threadId: row.source_id, title: row.title, _sourceId: row.source_id }));
  }

  private threadArchive(threadId: number, limit: number, before: ActivityCursor | null): EventWithoutCursor[] {
    type Row = { at: string; source_id: number; title: string };
    return this.select<Row>('thread_archived', threadId, limit, before, `
      SELECT ${ISO('archived_at')} AS at, archived_at AS event_at, id AS source_id, title FROM tasks WHERE id = ? AND archived_at IS NOT NULL`)
      .map((row) => ({ id: eventId('thread_archived', row.source_id), at: row.at, kind: 'thread_archived', title: row.title, _sourceId: row.source_id }));
  }

  private wikiProposals(threadId: number, limit: number, before: ActivityCursor | null, proposalsOf: ProposalLookup): EventWithoutCursor[] {
    const sessions = this.db.prepare('SELECT id FROM sessions WHERE task_id = ? AND for_step = 0').all(threadId) as Array<{ id: number }>;
    if (sessions.length === 0) return [];
    const threadBySession = new Map(sessions.map(({ id }) => [id, threadId]));
    const proposals = proposalsOf(sessions.map(({ id }) => id));
    const all = proposals.flatMap((proposal): EventWithoutCursor[] => {
      if (!threadBySession.has(proposal.sessionId)) return [];
      const common = { proposalId: proposal.id, scope: proposal.scope, pageId: proposal.pageId, title: proposal.title };
      const result: EventWithoutCursor[] = [{ id: eventId('wiki_proposed', proposal.id), at: proposal.createdAt, kind: 'wiki_proposed', ...common, _sourceId: proposal.id }];
      if (proposal.status === 'applied' && proposal.decidedAt !== null) {
        result.push({ id: eventId('wiki_applied', proposal.id), at: proposal.decidedAt, kind: 'wiki_applied', ...common, _sourceId: proposal.id });
      }
      return result;
    });
    const eligible = before === null ? all : all.filter((item) => {
      if (item.at !== before.at) return item.at < before.at;
      if (item.kind !== before.kind) return item.kind < before.kind;
      return item._sourceId < before.sourceId;
    });
    eligible.sort((a, b) => a.at === b.at ? (a.kind === b.kind ? b._sourceId - a._sourceId : (a.kind < b.kind ? 1 : -1)) : (a.at < b.at ? 1 : -1));
    return eligible.slice(0, limit + 1);
  }
}
