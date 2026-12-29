import Database from 'better-sqlite3';
import { performance } from 'node:perf_hooks';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { applyMigrations, type SqliteDatabase } from '../../../shared/db/Database';
import { SqliteThreadActivityRepository } from './SqliteThreadActivityRepository';
import { ThreadActivity } from './ThreadActivity';
import { SqliteWikiRepository } from '../../wiki/SqliteWikiRepository';

const databases: Database.Database[] = [];
afterEach(() => { while (databases.length) databases.pop()!.close(); });

function setup() {
  const db = new Database(':memory:');
  databases.push(db);
  db.pragma('foreign_keys = ON');
  applyMigrations(db, {});
  db.prepare("INSERT INTO projects (id, name, slug) VALUES (1, 'p', 'p')").run();
  db.prepare("INSERT INTO tasks (id, project_id, title, parent_id) VALUES (1, 1, 'Thread now', NULL), (2, 1, 'Child now', 1), (3, 1, 'Other', NULL)").run();
  const repo = new SqliteThreadActivityRepository(db as SqliteDatabase);
  const activity = new ThreadActivity(repo, () => []);
  const addSession = (id: number, taskId: number, forStep = 0) => db.prepare(`
    INSERT INTO sessions (id, number, task_id, project_id, server_name, harness, harness_session_id, cwd, permission_mode, for_step, title, created_at)
    VALUES (?, ?, ?, 1, 'local', 'claude', ?, '/', 'default', ?, ?, '2026-01-02 03:04:05')`).run(id, id, taskId, `h-${id}`, forStep, `Conversation ${id}`);
  return { db, repo, activity, addSession };
}

describe('SqliteThreadActivityRepository', () => {
  it('reads each record kind for the thread and omits private transcript, permission and answer text', () => {
    const { db, activity, addSession } = setup();
    addSession(11, 1);
    addSession(12, 1, 1);
    addSession(13, 3);
    db.prepare("UPDATE sessions SET archived_at = '2026-01-02 03:04:06' WHERE id = 11").run();
    db.prepare("INSERT INTO session_commands (id, session_id, generation, kind, state) VALUES ('c1', 11, 1, 'chat', 'done')").run();
    db.prepare("INSERT INTO session_turns (session_id, command_id, state, created_at, started_at, ended_at, resolution) VALUES (11, 'c1', 'completed', '2026-01-02 03:04:05', '2026-01-02 03:04:05', '2026-01-02 03:04:07', 'PRIVATE_TURN_TEXT')").run();
    db.prepare(`INSERT INTO pending_requests (session_id, generation, runner_instance, request_id, kind, tool_name, input, response, state, created_at, answered_at)
      VALUES (11, 1, 1, 'q1', 'question', 'AskUserQuestion', 'PRIVATE_QUESTION_TEXT', 'PRIVATE_FREE_TEXT_ANSWER', 'answered', '2026-01-02 03:04:05', '2026-01-02 03:04:08'),
             (11, 1, 1, 'p1', 'permission', 'Bash', 'PRIVATE_PERMISSION_TEXT', 'yes', 'answered', '2026-01-02 03:04:05', '2026-01-02 03:04:09')`).run();
    db.prepare("INSERT INTO runs (id, task_id, number, status, started_at, ended_at, end_reason) VALUES (21, 1, 2, 'failed', '2026-01-02 03:04:10', '2026-01-02 03:04:11', 'superseded')").run();
    db.prepare("INSERT INTO run_steps (id, run_id, step_id, attempt, lane, state, summary, comment, started_at, ended_at, session_id) VALUES (31, 21, 'test', 1, 1, 'failed', 'safe summary', 'PRIVATE_STEP_COMMENT', '2026-01-02 03:04:10', '2026-01-02 03:04:12', 12)").run();
    db.prepare("INSERT INTO run_steps (id, run_id, step_id, attempt, lane, state, started_at, ended_at) VALUES (32, 21, 'waiting', 1, 0, 'confirm', '2026-01-02 03:04:10', '2026-01-02 03:04:12')").run();
    db.prepare("INSERT INTO run_steps (id, run_id, step_id, attempt, lane, state, started_at, ended_at) VALUES (33, 21, 'lane-zero', 1, 0, 'failed', '2026-01-02 03:04:10', '2026-01-02 03:04:12')").run();
    db.prepare(`INSERT INTO actions (id, request_id, thread_id, kind, title, detail, options, recommended, evidence, irreversible, state, answer, answered_at, updated_at, created_at)
      VALUES (41, 'a1', 1, 'confirm', 'Confirm title', 'PRIVATE_ACTION_DETAIL', '[{"id":"allow","label":"Allow option"}]', 'allow', '[]', 0, 'answered', '{"action":"choose","optionId":"allow","comment":"PRIVATE_ACTION_ANSWER"}', '2026-01-02 03:04:13', '2026-01-02 03:04:13', '2026-01-02 03:04:12'),
             (42, 'a2', 1, 'todo', 'Done title', 'PRIVATE_DONE_DETAIL', '[]', NULL, '[]', 0, 'done', NULL, NULL, '2026-01-02 03:04:13', '2026-01-02 03:04:12'),
             (43, 'a3', 1, 'confirm', 'Withdrawn title', 'PRIVATE_WITHDRAW_DETAIL', '[]', NULL, '[]', 0, 'withdrawn', NULL, NULL, '2026-01-02 03:04:13', '2026-01-02 03:04:12'),
             (44, 'a4', 1, 'confirm', 'Answered once', '', '[]', NULL, '[]', 0, 'done', '{"action":"approve"}', '2026-01-02 03:04:13', '2026-01-02 03:04:13', '2026-01-02 03:04:12')`).run();
    db.prepare(`INSERT INTO thread_references (id, thread_id, kind, target, target_key, title, automatic, created_by_kind, created_at)
      VALUES (51, 1, 'url', '{"url":"https://example.test"}', 'u', 'Ref', 0, 'operator', '2026-01-02 03:04:14')`).run();
    db.prepare("INSERT INTO thread_note_versions (thread_id, version, body, updated_by_kind, updated_at) VALUES (1, 1, 'PRIVATE_NOTE_BODY', 'operator', '2026-01-02T03:04:15.000Z')").run();
    db.prepare("UPDATE tasks SET archived_at = '2026-01-02 03:04:16' WHERE id = 1").run();

    const { events } = activity.list(1, {});
    const kinds = events.map((item) => item.kind);
    expect(kinds).toEqual(expect.arrayContaining([
      'conversation_started', 'conversation_archived', 'turn_ended', 'question_answered', 'run_started', 'run_ended',
      'step_ended', 'action_created', 'action_answered', 'action_done', 'action_withdrawn', 'reference_added', 'note_updated', 'subthread_created', 'thread_archived',
    ]));
    expect(kinds).not.toContain('wiki_proposed');
    expect(events.some((item) => item.id === 'step_ended:32')).toBe(false);
    expect(events.find((item) => item.id === 'step_ended:33')).toMatchObject({ lane: 0 });
    expect(events.some((item) => item.id === 'action_done:44')).toBe(false);
    expect(events.find((item) => item.kind === 'turn_ended')).toMatchObject({ sessionId: 11, title: 'Conversation 11' });
    expect(events.find((item) => item.id === 'action_answered:41')).toMatchObject({ choice: 'Allow option' });
    expect(events.find((item) => item.kind === 'run_ended')).toMatchObject({ endReason: 'superseded' });
    const body = JSON.stringify(events);
    for (const secret of ['PRIVATE_TURN_TEXT', 'PRIVATE_QUESTION_TEXT', 'PRIVATE_FREE_TEXT_ANSWER', 'PRIVATE_PERMISSION_TEXT', 'PRIVATE_ACTION_DETAIL', 'PRIVATE_ACTION_ANSWER', 'PRIVATE_DONE_DETAIL', 'PRIVATE_WITHDRAW_DETAIL', 'PRIVATE_NOTE_BODY', 'PRIVATE_STEP_COMMENT']) {
      expect(body).not.toContain(secret);
    }
    expect(events.filter((item) => item.kind === 'conversation_started').map((item) => item.sessionId)).toEqual([11]);
    expect(events.filter((item) => item.kind === 'question_answered')).toHaveLength(1);
    expect(events.filter((item) => item.kind === 'subthread_created')).toEqual([expect.objectContaining({ threadId: 2, title: 'Child now' })]);
  });

  it('pages mixed records at the same instant with numeric source ids and no gaps', () => {
    const { db, activity } = setup();
    for (let id = 1; id <= 60; id += 1) {
      db.prepare(`INSERT INTO actions (id, request_id, thread_id, kind, title, detail, options, recommended, evidence, irreversible, created_at)
        VALUES (?, ?, 1, 'todo', ?, '', '[]', NULL, '[]', 0, '2026-01-02 03:04:05')`).run(id, `a-${id}`, `Action ${id}`);
    }
    db.prepare("INSERT INTO tasks (id, project_id, title, parent_id, created_at) VALUES (4, 1, 'Child 4', 1, '2026-01-02 03:04:05'), (5, 1, 'Child 5', 1, '2026-01-02 03:04:05')").run();
    db.prepare(`INSERT INTO thread_references (id, thread_id, kind, target, target_key, title, automatic, created_by_kind, created_at)
      VALUES (51, 1, 'url', '{"url":"https://one.test"}', 'one', 'One', 0, 'operator', '2026-01-02 03:04:05'),
             (52, 1, 'url', '{"url":"https://two.test"}', 'two', 'Two', 0, 'operator', '2026-01-02 03:04:05')`).run();
    const all: string[] = [];
    let before: string | undefined;
    for (let count = 0; count < 20; count += 1) {
      const page = activity.list(1, { limit: 7, before });
      all.push(...page.events.map(({ id }) => id));
      before = page.next ?? undefined;
      if (!before) break;
    }
    expect(all).toHaveLength(65);
    expect(new Set(all).size).toBe(65);
    expect(all).toContain('action_created:9');
    expect(all).toContain('action_created:10');
    expect(all).toContain('subthread_created:4');
    expect(all).toContain('subthread_created:5');
    expect(all).toContain('reference_added:51');
    expect(all).toContain('reference_added:52');
    expect(before).toBeUndefined();
  });

  it('keeps unreadable wiki proposals in their page positions so later proposals remain reachable', () => {
    const { repo, addSession } = setup();
    addSession(11, 1);
    const proposals = [
      { id: 1000, activityKind: 'wiki_proposed' as const, at: '2026-01-02T03:05:02.000Z', unreadable: true as const },
      { id: 999, activityKind: 'wiki_proposed' as const, at: '2026-01-02T03:05:01.000Z', unreadable: true as const },
      ...Array.from({ length: 60 }, (_, index) => ({ id: 998 - index, sessionId: 11, scope: { type: 'global' as const }, pageId: `p-${index}`, title: 'Proposal', status: 'pending' as const,
        createdAt: `2026-01-02T03:04:${String(59 - index).padStart(2, '0')}.000Z`, decidedAt: null, activityKind: 'wiki_proposed' as const,
        activityAt: `2026-01-02T03:04:${String(59 - index).padStart(2, '0')}.000Z` })),
    ];
    const atOf = (proposal: typeof proposals[number]): string => ('unreadable' in proposal ? proposal.at! : proposal.activityAt!);
    const activity = new ThreadActivity(repo, (_sessionIds, before, limit) => proposals
      .filter((proposal) => before === null || [atOf(proposal), proposal.activityKind, proposal.id].join('|') < [before.at, before.kind, before.sourceId].join('|'))
      .sort((a, b) => atOf(a) === atOf(b) ? (a.activityKind === b.activityKind ? b.id - a.id : a.activityKind < b.activityKind ? 1 : -1) : atOf(a) < atOf(b) ? 1 : -1)
      .slice(0, limit + 1));
    const ids: string[] = [];
    let before: string | undefined;
    for (let pageNo = 0; pageNo < 10; pageNo += 1) {
      const page = activity.list(1, { limit: 50, before });
      ids.push(...page.events.map(({ id }) => id));
      before = page.next ?? undefined;
      if (!before) break;
    }
    const wikiIds = ids.filter((id) => id.startsWith('wiki_'));
    expect(wikiIds).toHaveLength(60);
    expect(wikiIds).toContain('wiki_proposed:939');
    expect(wikiIds).not.toContain('wiki_proposed:999');
    expect(wikiIds).not.toContain('wiki_proposed:1000');
    expect(before).toBeUndefined();
  });

  it('returns the same seeded mixed wiki events for every requested page size', () => {
    const { db, repo, addSession } = setup();
    db.prepare("UPDATE tasks SET created_at = '2026-01-01 00:00:00'").run();
    addSession(11, 1);
    let random = 0x644;
    const nextRandom = () => { random = (random * 1664525 + 1013904223) >>> 0; return random; };
    const proposals = Array.from({ length: 140 }, (_, index) => {
      const id = index + 1;
      const activityKind = nextRandom() % 2 ? 'wiki_proposed' as const : 'wiki_applied' as const;
      const minute = String(Math.floor(index / 60)).padStart(2, '0');
      const second = String(index % 60).padStart(2, '0');
      const activityAt = `2026-01-02T03:${minute}:${second}.000Z`;
      if (nextRandom() % 5 === 0) return { id, activityKind, at: activityAt, unreadable: true as const };
      return { id, sessionId: 11, scope: { type: 'global' as const }, pageId: `p-${id}`, title: 'Proposal', status: 'pending' as const,
        createdAt: activityAt, decidedAt: null, activityKind, activityAt };
    });
    const atOf = (proposal: typeof proposals[number]): string => ('unreadable' in proposal ? proposal.at! : proposal.activityAt!);
    const activity = new ThreadActivity(repo, (_sessionIds, before, limit) => {
      const older = proposals.filter((proposal) => before === null || atOf(proposal) < before.at ||
        (atOf(proposal) === before.at && (proposal.activityKind < before.kind || (proposal.activityKind === before.kind && proposal.id < before.sourceId))));
      older.sort((a, b) => atOf(a) === atOf(b) ? (a.activityKind === b.activityKind ? b.id - a.id : a.activityKind < b.activityKind ? 1 : -1) : atOf(a) < atOf(b) ? 1 : -1);
      return older.slice(0, limit + 1);
    });
    const expected = activity.list(1, { limit: 200 }).events.map(({ id }) => id).filter((id) => id.startsWith('wiki_'));
    for (const limit of [1, 2, 3, 7, 50]) {
      const actual: string[] = [];
      let before: string | undefined;
      for (let pageNo = 0; pageNo < 200; pageNo += 1) {
        const page = activity.list(1, { limit, before });
        actual.push(...page.events.map(({ id }) => id).filter((id) => id.startsWith('wiki_')));
        before = page.next ?? undefined;
        if (!before) break;
      }
      expect(actual.length, `count limit=${limit}`).toBe(expected.length);
      expect(actual, `limit=${limit}`).toEqual(expected);
    }
  });

  it('keeps a prior cursor stable when newer rows are added and works after its source row is deleted', () => {
    const { db, activity } = setup();
    for (let id = 1; id <= 10; id += 1) {
      db.prepare(`INSERT INTO actions (id, request_id, thread_id, kind, title, detail, options, recommended, evidence, irreversible, created_at)
        VALUES (?, ?, 1, 'todo', ?, '', '[]', NULL, '[]', 0, ? )`).run(id, `a-${id}`, `Action ${id}`, `2026-01-02 03:04:${String(id).padStart(2, '0')}`);
    }
    const first = activity.list(1, { limit: 3 });
    db.prepare("INSERT INTO actions (id, request_id, thread_id, kind, title, detail, options, recommended, evidence, irreversible, created_at) VALUES (20, 'new', 1, 'todo', 'New', '', '[]', NULL, '[]', 0, '2026-01-02 03:05:00')").run();
    const initialSecond = activity.list(1, { limit: 3, before: first.next! });
    db.prepare('DELETE FROM actions WHERE id = 9').run();
    const afterDelete = activity.list(1, { limit: 3, before: first.next! });
    expect(initialSecond.events.map(({ id }) => id)).toEqual(afterDelete.events.map(({ id }) => id));
    expect(initialSecond.events.map(({ id }) => id)).not.toContain('action_created:20');
  });

  it('normalizes SQLite 24:00 timestamps before returning a continuation cursor', () => {
    const { db, activity } = setup();
    db.prepare("UPDATE tasks SET created_at = '2026-01-01 00:00:00'").run();
    db.prepare(`INSERT INTO actions (id, request_id, thread_id, kind, title, detail, options, evidence, irreversible, created_at)
      VALUES (1, 'late', 1, 'todo', 'Late', '', '[]', '[]', 0, '2026-01-02 24:00:00'),
             (2, 'midnight', 1, 'todo', 'Midnight', '', '[]', '[]', 0, '2026-01-03 00:00:00')`).run();
    const first = activity.list(1, { limit: 1 });
    expect(first.events[0]?.at).toBe('2026-01-03T00:00:00.000Z');
    expect(first.next).not.toBeNull();
    expect(activity.list(1, { limit: 1, before: first.next! }).events).toHaveLength(1);
  });

  it('emits separate proposal and application events through the supplied wiki reader', () => {
    const { addSession, repo } = setup();
    addSession(11, 1);
    addSession(12, 1, 1);
    const activity = new ThreadActivity(repo, () => [
      { id: 71, sessionId: 11, scope: { type: 'global' }, pageId: 'guide', title: 'Guide', status: 'applied', createdAt: '2026-01-02T03:04:05.000Z', decidedAt: '2026-01-02T03:04:08.000Z' },
      { id: 72, sessionId: 11, scope: { type: 'project', projectId: 1 }, pageId: 'other', title: 'Other', status: 'rejected', createdAt: '2026-01-02T03:04:06.000Z', decidedAt: '2026-01-02T03:04:09.000Z' },
      { id: 73, sessionId: 12, scope: { type: 'global' }, pageId: 'stale', title: 'Stale', status: 'stale', createdAt: '2026-01-02T03:04:07.000Z', decidedAt: null },
    ]);
    const result = activity.list(1, {});
    expect(result.events).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 'wiki_proposed:71', kind: 'wiki_proposed', at: '2026-01-02T03:04:05.000Z' }),
      expect.objectContaining({ id: 'wiki_applied:71', kind: 'wiki_applied', at: '2026-01-02T03:04:08.000Z' }),
      expect.objectContaining({ id: 'wiki_proposed:72', kind: 'wiki_proposed', at: '2026-01-02T03:04:06.000Z' }),
      expect.objectContaining({ id: 'wiki_proposed:73', kind: 'wiki_proposed', at: '2026-01-02T03:04:07.000Z' }),
    ]));
    expect(result.events.some((item) => item.id === 'wiki_applied:72')).toBe(false);
  });

  it('omits only an unreadable answer and never logs its text', () => {
    const { db, activity } = setup();
    db.prepare(`INSERT INTO actions (id, request_id, thread_id, kind, title, detail, options, recommended, evidence, irreversible, state, answer, answered_at)
      VALUES (1, 'bad-choice', 1, 'confirm', 'Confirm', '', '[{"id":"ok","label":"Ok"}]', NULL, '[]', 0, 'answered', '{"action":"choose","optionId":"missing","comment":"PRIVATE_BAD_CHOICE"}', '2026-01-02 03:04:05'),
             (2, 'good-choice', 1, 'confirm', 'Good', '', '[{"id":"ok","label":"Ok"}]', NULL, '[]', 0, 'answered', '{"action":"choose","optionId":"ok"}', '2026-01-02 03:04:06')`).run();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const { events } = activity.list(1, {});
    expect(events.map(({ id }) => id)).toContain('action_answered:2');
    expect(events.map(({ id }) => id)).not.toContain('action_answered:1');
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0]?.[0]).not.toContain('PRIVATE_BAD_CHOICE');
    warn.mockRestore();
  });

  it('keeps query count constant and returns a page under 200ms for 1,000 conversations and 10,000 turns', () => {
    const { db, repo, addSession } = setup();
    db.transaction(() => {
      const command = db.prepare("INSERT INTO session_commands (id, session_id, generation, kind, state) VALUES (?, ?, 1, 'chat', 'done')");
      const turn = db.prepare(`INSERT INTO session_turns (session_id, command_id, state, created_at, started_at, ended_at)
        VALUES (?, ?, 'completed', '2026-01-02 03:04:05', '2026-01-02 03:04:05', '2026-01-02 03:04:06')`);
      for (let session = 1; session <= 1000; session += 1) {
        addSession(session, 1);
        for (let n = 0; n < 10; n += 1) {
          const id = `perf-${session}-${n}`;
          command.run(id, session);
          turn.run(session, id);
        }
      }
    })();
    const hugeText = 'x'.repeat(5_000);
    const action = db.prepare("INSERT INTO actions (thread_id, request_id, kind, title, detail, options, evidence, irreversible, created_at) VALUES (1, ?, 'confirm', 'Confirm', ?, '[]', '[]', 0, '2026-01-02 03:04:04')");
    const proposal = db.prepare("INSERT INTO wiki_proposals (folder, page_id, content, provenance_by, provenance_source, session_id, external, manual_reasons, conflict, secret_findings, status, created_at) VALUES ('global', ?, ?, 'session', 'chat', ?, 1, '[]', 'none', '[]', 'pending', '2026-01-02 03:04:04')");
    db.transaction(() => {
      for (let id = 1; id <= 2_000; id += 1) action.run(`action-${id}`, hugeText);
      for (let id = 1; id <= 1_000; id += 1) proposal.run(`page-${id}`, hugeText, String(id));
    })();
    const wiki = new SqliteWikiRepository(db);
    const activity = new ThreadActivity(repo, (sessionIds, before, limit) => wiki.activityRowsOfSessions(sessionIds.map(String), before, limit).map((row) => ({
      id: row.id, sessionId: Number(row.session_id), scope: { type: 'global' as const }, pageId: row.page_id, title: 'Proposal', status: row.status,
      createdAt: row.activity_at!, decidedAt: null, activityKind: row.activity_kind as 'wiki_proposed' | 'wiki_applied', activityAt: row.activity_at!,
    })));
    let queryCount = 0;
    const prepare = db.prepare.bind(db);
    db.prepare = ((...args: Parameters<Database.Database['prepare']>) => {
      queryCount += 1;
      return prepare(...args);
    }) as Database.Database['prepare'];
    const start = performance.now();
    const result = activity.list(1, { limit: 50 });
    const durationMs = performance.now() - start;
    expect(result.events).toHaveLength(50);
    expect(result.next).not.toBeNull();
    expect(queryCount).toBeLessThanOrEqual(20);
    expect(durationMs).toBeLessThan(200);
  });
});
