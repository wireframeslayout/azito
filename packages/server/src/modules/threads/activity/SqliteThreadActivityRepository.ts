import type { ThreadActivityEvent } from '@azito/contract';
import type { SqliteDatabase } from '../../../shared/db/Database';
import { FINISHED_TURN_STATES } from '../../sessions/Session';
import { toReference, type ReferenceRow } from '../references/SqliteThreadReferenceRepository';
import { readEach, unreadableWarner } from '../../../shared/readEach';
import { runNothingMergedSql } from '../../../shared/db/nothingMerged';
import { runStoppedByPersonSql } from '../../../shared/db/stoppedByPerson';

export interface ActivityCursor {
  at: string;
  kind: ThreadActivityEvent['kind'];
  sourceId: number;
}

export type SessionProposalActivity = {
  id: number;
  sessionId: number;
  scope: { type: 'global' } | { type: 'project'; projectId: number };
  pageId: string;
  title: string;
  status: 'pending' | 'applied' | 'rejected' | 'stale' | 'failed';
  createdAt: string;
  decidedAt: string | null;
  activityKind?: 'wiki_proposed' | 'wiki_applied';
  activityAt?: string;
  unreadable?: never;
} | { id: number; activityKind: 'wiki_proposed' | 'wiki_applied'; at: string; unreadable: true };

type EventWithoutCursor = ThreadActivityEvent & { _sourceId: number; _unreadable?: true };
type ProposalLookup = (sessionIds: number[], before: ActivityCursor | null, limit: number) => SessionProposalActivity[];

const ISO = (column: string): string => `strftime('%Y-%m-%dT%H:%M:%fZ', julianday(${column}))`;

function choiceOf(id: number, options: Array<{ id: string; label: string }>, answer: unknown): string | null {
  if (!answer || typeof answer !== 'object' || !('action' in answer) || answer.action !== 'choose' || !('optionId' in answer) || typeof answer.optionId !== 'string') return null;
  const choice = options.find((option) => option.id === answer.optionId);
  if (!choice) throw new Error(`Action ${id} has an answer for an unknown option`);
  return choice.label;
}

function eventId(kind: string, sourceId: number): string {
  return `${kind}:${sourceId}`;
}

export class SqliteThreadActivityRepository {
  private readonly unreadable = new Map<string, ReturnType<typeof unreadableWarner>>();
  constructor(private readonly db: SqliteDatabase) {}

  private warnUnreadable(kind: string, id: number, error: unknown): void {
    let warn = this.unreadable.get(kind);
    if (!warn) {
      warn = unreadableWarner(`Thread activity ${kind}`, (message) => console.warn(message));
      this.unreadable.set(kind, warn);
    }
    warn(id, error);
  }

  exists(threadId: number): boolean {
    return this.db.prepare('SELECT 1 FROM tasks WHERE id = ?').get(threadId) !== undefined;
  }

  page(threadId: number, limit: number, before: ActivityCursor | null, proposalsOf: ProposalLookup): { events: EventWithoutCursor[]; next: ActivityCursor | null } {
    const rows: EventWithoutCursor[] = [
      ...this.conversations(threadId, limit, before),
      ...this.turns(threadId, limit, before),
      ...this.questions(threadId, limit, before),
      ...this.runs(threadId, limit, before),
      ...this.steps(threadId, limit, before),
      ...this.batchItems(threadId, limit, before),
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
    const candidates = rows.slice(0, limit + 1);
    const page = candidates.slice(0, limit);
    const last = page.at(-1);
    return { events: page.filter((event) => !event._unreadable), next: candidates.length > limit && last && last.at ? { at: last.at, kind: last.kind, sourceId: last._sourceId } : null };
  }

  private read<T extends { at: string | null; source_id: number }, R>(rows: T[], convert: (row: T & { at: string }) => R): R[] {
    return readEach(rows.map((row) => ({ ...row, id: row.source_id })), (row) => {
      try {
        if (typeof row.at !== 'string' || !Number.isFinite(Date.parse(row.at)) || new Date(row.at).toISOString() !== row.at) throw new Error('Invalid activity timestamp');
        return convert(row as T & { at: string });
      } catch (err) {
        const raw = row as typeof row & { __activity_kind?: ThreadActivityEvent['kind'] };
        this.warnUnreadable(raw.__activity_kind ?? 'unknown', row.id, err);
        return { id: eventId(raw.__activity_kind ?? 'thread_archived', row.id), at: row.at ?? '', kind: raw.__activity_kind ?? 'thread_archived', _sourceId: row.id, _unreadable: true } as R;
      }
    }, () => undefined);
  }

  private select<T extends { at: string | null; source_id: number }>(
    kind: ThreadActivityEvent['kind'], threadId: number, limit: number, before: ActivityCursor | null, sql: string,
  ): T[] {
    const cursorWhere = before === null ? '' : `AND (${ISO('event_at')}, '${kind}', source_id) < (?, ?, ?)`;
    const query = `SELECT *, '${kind}' AS __activity_kind FROM (${sql}) WHERE 1 = 1 ${cursorWhere} ORDER BY at DESC, '${kind}' COLLATE BINARY DESC, source_id DESC LIMIT ?`;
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
      ...this.read(created, (row) => ({ id: eventId('conversation_started', row.source_id), at: row.at, kind: 'conversation_started' as const, sessionId: row.source_id, number: row.number, title: row.title, _sourceId: row.source_id })),
      ...this.read(archived, (row) => ({ id: eventId('conversation_archived', row.source_id), at: row.at, kind: 'conversation_archived' as const, sessionId: row.source_id, number: row.number, title: row.title, _sourceId: row.source_id })),
    ];
  }

  private turns(threadId: number, limit: number, before: ActivityCursor | null): EventWithoutCursor[] {
    type Row = { at: string; source_id: number; session_id: number; number: number; title: string | null; state: 'completed' | 'interrupted' | 'broken' | 'failed'; started_at: string | null };
    const states = FINISHED_TURN_STATES.map((state) => `'${state}'`).join(',');
    const rows = this.select<Row>('turn_ended', threadId, limit, before, `
      SELECT ${ISO('t.ended_at')} AS at, t.ended_at AS event_at, t.id AS source_id, s.id AS session_id, s.number, s.title, t.state, t.started_at
      FROM session_turns t JOIN sessions s ON s.id = t.session_id
      WHERE s.task_id = ? AND s.for_step = 0 AND t.ended_at IS NOT NULL AND t.state IN (${states})`);
    return this.read(rows, (row) => ({ id: eventId('turn_ended', row.source_id), at: row.at, kind: 'turn_ended' as const, sessionId: row.session_id, number: row.number, title: row.title, state: row.state, startedAt: row.started_at === null ? null : new Date(row.started_at.includes('T') ? row.started_at : `${row.started_at.replace(' ', 'T')}Z`).toISOString(), _sourceId: row.source_id }));
  }

  private questions(threadId: number, limit: number, before: ActivityCursor | null): EventWithoutCursor[] {
    type Row = { at: string; source_id: number; session_id: number; number: number; title: string | null };
    const rows = this.select<Row>('question_answered', threadId, limit, before, `
      SELECT ${ISO('p.answered_at')} AS at, p.answered_at AS event_at, p.id AS source_id, s.id AS session_id, s.number, s.title
      FROM pending_requests p JOIN sessions s ON s.id = p.session_id
      WHERE s.task_id = ? AND s.for_step = 0 AND p.kind = 'question' AND p.answered_at IS NOT NULL`);
    return this.read(rows, (row) => ({ id: eventId('question_answered', row.source_id), at: row.at, kind: 'question_answered', sessionId: row.session_id, number: row.number, title: row.title, _sourceId: row.source_id }));
  }

  private runs(threadId: number, limit: number, before: ActivityCursor | null): EventWithoutCursor[] {
    type Row = { at: string; source_id: number; number: number; status: string; end_reason: string | null; stopped_by_person: number; nothing_merged: number };
    const started = this.select<Row>('run_started', threadId, limit, before, `
      SELECT ${ISO('started_at')} AS at, started_at AS event_at, id AS source_id, number, status, end_reason
      FROM runs WHERE task_id = ? AND started_at IS NOT NULL`);
    const ended = this.select<Row>('run_ended', threadId, limit, before, `
      SELECT ${ISO('ended_at')} AS at, ended_at AS event_at, id AS source_id, number, status, end_reason, ${runStoppedByPersonSql('runs')} AS stopped_by_person,
        ${runNothingMergedSql('runs')} AS nothing_merged
      FROM runs WHERE task_id = ? AND ended_at IS NOT NULL`);
    return [...this.read(started, (row) => ({ id: eventId('run_started', row.source_id), at: row.at, kind: 'run_started' as const, runId: row.source_id, number: row.number, _sourceId: row.source_id })),
      ...this.read(ended, (row) => ({ id: eventId('run_ended', row.source_id), at: row.at, kind: 'run_ended' as const, runId: row.source_id, number: row.number, status: row.status, endReason: row.end_reason, stoppedByPerson: row.stopped_by_person === 1, nothingMerged: row.nothing_merged === 1, _sourceId: row.source_id }))];
  }

  private steps(threadId: number, limit: number, before: ActivityCursor | null): EventWithoutCursor[] {
    type Row = { at: string; source_id: number; run_id: number; step_id: string; attempt: number; lane: number; state: string; summary: string | null; push_check: string | null };
    const rows = this.select<Row>('step_ended', threadId, limit, before, `
      SELECT ${ISO('st.ended_at')} AS at, st.ended_at AS event_at, st.id AS source_id, st.run_id, st.step_id, st.attempt, st.lane, st.state, st.summary, st.push_check
      FROM run_steps st JOIN runs r ON r.id = st.run_id
      WHERE r.task_id = ? AND st.ended_at IS NOT NULL AND st.state != 'confirm'`);
    return this.read(rows, (row) => ({ id: eventId('step_ended', row.source_id), at: row.at, kind: 'step_ended', runId: row.run_id, stepId: row.step_id, attempt: row.attempt, lane: row.lane, state: row.state, summary: row.summary, pushUnchecked: row.push_check === 'accepted_unchecked', _sourceId: row.source_id }));
  }

  /**
   * What became of each sub-thread of the thread's batches: taken in, a merge that conflicted, or gone on without. The
   * source ID tells the three apart, as an attempt may give two of them.
   */
  private batchItems(threadId: number, limit: number, before: ActivityCursor | null): EventWithoutCursor[] {
    type Row = { at: string; source_id: number; run_id: number; thread_id: number; title: string; outcome: 'merged' | 'skipped' | 'conflict' };
    const ofItem = `JOIN run_steps s ON s.id = i.run_step_id JOIN runs r ON r.id = s.run_id
      JOIN tasks t ON t.id = i.thread_id JOIN asked ON asked.thread = r.task_id`;
    const items = `run_items i ${ofItem}`;
    const attempts = `run_item_attempts a JOIN run_items i ON i.id = a.item_id ${ofItem}`;
    const columns = 's.run_id, i.thread_id, t.title';
    const rows = this.select<Row>('batch_item', threadId, limit, before, `
      WITH asked(thread) AS (SELECT ?)
      SELECT ${ISO('happened_at')} AS at, happened_at AS event_at, source_id, run_id, thread_id, title, outcome FROM (
        SELECT a.merged_at AS happened_at, a.id * 3 AS source_id, 'merged' AS outcome, ${columns}
          FROM ${attempts} WHERE a.merged_at IS NOT NULL
        UNION ALL SELECT a.ended_at, a.id * 3 + 1, 'conflict', ${columns}
          FROM ${attempts} WHERE a.ended_at IS NOT NULL AND a.conflict_files != '[]'
        UNION ALL SELECT i.skipped_at, i.id * 3 + 2, 'skipped', ${columns}
          FROM ${items} WHERE i.skipped_at IS NOT NULL
      )`);
    return this.read(rows, (row) => ({ id: eventId('batch_item', row.source_id), at: row.at, kind: 'batch_item', runId: row.run_id, threadId: row.thread_id, title: row.title, outcome: row.outcome, _sourceId: row.source_id }));
  }

  private actions(threadId: number, limit: number, before: ActivityCursor | null): EventWithoutCursor[] {
    const specs = [
      ['action_created', 'created_at', '1 = 1'],
      ['action_answered', 'answered_at', "answered_at IS NOT NULL AND state IN ('answered', 'done')"],
      ['action_done', 'updated_at', "state = 'done' AND (answered_at IS NULL OR updated_at != answered_at)"],
      ['action_withdrawn', 'updated_at', "state = 'withdrawn'"],
    ] as const;
    return specs.flatMap(([kind, time, filter]) => {
      type Row = { at: string | null; source_id: number; action_kind: 'confirm' | 'todo'; title: string; options?: string; answer?: string | null };
      const rows = this.select<Row>(kind, threadId, limit, before, `
        SELECT ${ISO(time)} AS at, ${time} AS event_at, id AS source_id, kind AS action_kind, title ${kind === 'action_answered' ? ', options, answer' : ''}
        FROM actions WHERE thread_id = ? AND ${filter}`);
      return this.read(rows, (row) => ({ id: eventId(kind, row.source_id), at: row.at, kind, actionId: row.source_id, actionKind: row.action_kind, title: row.title,
        choice: kind === 'action_answered' ? choiceOf(row.source_id, JSON.parse(row.options!) as Array<{ id: string; label: string }>, JSON.parse(row.answer ?? 'null') as unknown) : null, _sourceId: row.source_id }) as EventWithoutCursor);
    });
  }

  private references(threadId: number, limit: number, before: ActivityCursor | null): EventWithoutCursor[] {
    type Row = ReferenceRow & { at: string; source_id: number };
    const rows = this.select<Row>('reference_added', threadId, limit, before, `
      SELECT ${ISO('created_at')} AS at, created_at AS event_at, id AS source_id, * FROM thread_references WHERE thread_id = ?`)
    return this.read(rows, (row) => ({ id: eventId('reference_added', row.id), at: row.at, kind: 'reference_added', reference: toReference(row), _sourceId: row.id }));
  }

  private notes(threadId: number, limit: number, before: ActivityCursor | null): EventWithoutCursor[] {
    type Row = { at: string; source_id: number; version: number; updated_by_kind: 'operator' | 'session'; updated_by_id: number | null };
    const rows = this.select<Row>('note_updated', threadId, limit, before, `
      SELECT ${ISO('updated_at')} AS at, updated_at AS event_at, version AS source_id, version, updated_by_kind, updated_by_id
      FROM thread_note_versions WHERE thread_id = ?`);
    return this.read(rows, (row) => ({ id: eventId('note_updated', row.source_id), at: row.at, kind: 'note_updated', version: row.version, by: row.updated_by_kind === 'operator' ? { kind: 'operator' } : { kind: 'session', sessionId: row.updated_by_id! }, _sourceId: row.source_id }));
  }

  private subthreads(threadId: number, limit: number, before: ActivityCursor | null): EventWithoutCursor[] {
    type Row = { at: string; source_id: number; title: string };
    const rows = this.select<Row>('subthread_created', threadId, limit, before, `
      SELECT ${ISO('created_at')} AS at, created_at AS event_at, id AS source_id, title FROM tasks WHERE parent_id = ?`);
    return this.read(rows, (row) => ({ id: eventId('subthread_created', row.source_id), at: row.at, kind: 'subthread_created', threadId: row.source_id, title: row.title, _sourceId: row.source_id }));
  }

  private threadArchive(threadId: number, limit: number, before: ActivityCursor | null): EventWithoutCursor[] {
    type Row = { at: string; source_id: number; title: string };
    const rows = this.select<Row>('thread_archived', threadId, limit, before, `
      SELECT ${ISO('archived_at')} AS at, archived_at AS event_at, id AS source_id, title FROM tasks WHERE id = ? AND archived_at IS NOT NULL`);
    return this.read(rows, (row) => ({ id: eventId('thread_archived', row.source_id), at: row.at, kind: 'thread_archived', title: row.title, _sourceId: row.source_id }));
  }

  private wikiProposals(threadId: number, limit: number, before: ActivityCursor | null, proposalsOf: ProposalLookup): EventWithoutCursor[] {
    const sessions = this.db.prepare('SELECT id FROM sessions WHERE task_id = ?').all(threadId) as Array<{ id: number }>;
    if (sessions.length === 0) return [];
    const threadBySession = new Map(sessions.map(({ id }) => [id, threadId]));
    const proposals = proposalsOf(sessions.map(({ id }) => id), before, limit);
    const all = proposals.flatMap((proposal): EventWithoutCursor[] => {
      if ('unreadable' in proposal && proposal.unreadable) {
        return [{ id: eventId(proposal.activityKind, proposal.id), at: proposal.at, kind: proposal.activityKind, _sourceId: proposal.id, _unreadable: true } as EventWithoutCursor];
      }
      if (!threadBySession.has(proposal.sessionId)) return [];
      const common = { proposalId: proposal.id, scope: proposal.scope, pageId: proposal.pageId, title: proposal.title };
      if (proposal.activityKind && proposal.activityAt) {
        return [{ id: eventId(proposal.activityKind, proposal.id), at: proposal.activityAt, kind: proposal.activityKind, ...common, _sourceId: proposal.id } as EventWithoutCursor];
      }
      const result: EventWithoutCursor[] = [{ id: eventId('wiki_proposed', proposal.id), at: proposal.createdAt, kind: 'wiki_proposed', ...common, _sourceId: proposal.id }];
      if (proposal.status === 'applied' && proposal.decidedAt !== null) {
        result.push({ id: eventId('wiki_applied', proposal.id), at: proposal.decidedAt, kind: 'wiki_applied', ...common, _sourceId: proposal.id });
      }
      return result;
    });
    all.sort((a, b) => a.at === b.at ? (a.kind === b.kind ? b._sourceId - a._sourceId : (a.kind < b.kind ? 1 : -1)) : (a.at < b.at ? 1 : -1));
    return all;
  }
}
