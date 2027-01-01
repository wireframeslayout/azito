// The list is read again on every word of a conversation: how many queries it takes does not grow with what waits.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { openDatabase, type SqliteDatabase } from '../../shared/db/Database';
import { createSecretFileGuard } from '../../shared/os/secretFileGuard';
import { ActionService } from '../actions/ActionService';
import { SqliteActionRepository } from '../actions/SqliteActionRepository';
import { actionSource } from '../held-answers/sources/actionSource';
import { sessionRequestSource } from '../held-answers/sources/sessionRequestSource';
import { wikiProposalSource } from '../held-answers/sources/wikiProposalSource';
import { runDecisionSource } from '../held-answers/sources/runDecisionSource';
import { executionApprovalSource } from '../held-answers/sources/executionApprovalSource';
import { SessionRequests } from '../sessions/requests/SessionRequests';
import { SqliteRequestRepository } from '../sessions/requests/SqliteRequestRepository';
import { SqliteSessionRepository } from '../sessions/SqliteSessionRepository';
import { SqliteThreadRepository } from '../threads/SqliteThreadRepository';
import { SqliteAutomationFireRepository } from '../automations/SqliteAutomationFireRepository';
import { SqliteAutomationRepository } from '../automations/SqliteAutomationRepository';
import { automationFireSource } from '../held-answers/sources/automationFireSource';
import { runItemSource } from '../held-answers/sources/runItemSource';
import { WaitingBatchItems } from '../workflows/batch/waitingBatchItems';
import { runStepSource } from '../held-answers/sources/runStepSource';
import { step } from '../workflows/steps/testing/snapshotSteps';
import { makeStepsRun } from '../workflows/steps/testing/stepRunFixture';
import { WaitingSteps } from '../workflows/steps/waitingSteps';
import { createFixture, createPage, OPERATOR, proposal, type WikiFixture } from '../wiki/testing/wikiFixture';
import { SqliteWaitingNamesRepository } from './SqliteWaitingNamesRepository';
import { WaitingItems } from './WaitingItems';

let fx: WikiFixture;
let db: SqliteDatabase;

beforeEach(() => {
  fx = createFixture();
  db = openDatabase(`${fx.dir}/data.db`, { secretFileGuard: createSecretFileGuard(process.platform, process.env) });
});

afterEach(async () => {
  vi.restoreAllMocks();
  db.close();
  await fx.dispose();
});

describe('reading the list', () => {
  it('takes as many queries for three of each as for one', async () => {
    db.prepare("INSERT INTO projects (id, name) VALUES (1, 'p')").run();
    const threads = new SqliteThreadRepository(db);
    const runTask = threads.create({ title: 'run decision', projectId: 1 });
    db.prepare("INSERT INTO runs (task_id, number, status, engine, started_at, pending_questions) VALUES (?, 1, 'waiting_input', 'legacy', datetime('now'), '[{\"text\":\"answer\"}]')").run(runTask.id);
    const addPendingApproval = (): void => {
      const { id } = threads.create({ title: 'approval', projectId: 1 });
      db.prepare("INSERT INTO runs (task_id, number, status, engine, pending_operation, pending_operation_prior_status) VALUES (?, 1, 'pending_approval', 'legacy', 'execute', 'open')").run(id);
    };
    addPendingApproval();
    const actions = new ActionService(new SqliteActionRepository(db), threads, () => {});
    const sessions = new SqliteSessionRepository(db);
    // As the hub reads it: the harness is the conversation's.
    const requests = new SessionRequests(new SqliteRequestRepository(db), (id) => sessions.find(id)!.harness);
    const warn = (message: string): void => { throw new Error(message); };
    const items = new WaitingItems({
      sources: {
        action: actionSource({ actions, threads, warn }),
        session_request: sessionRequestSource({ requests, sessions, warn, service: { answer: async () => { throw new Error('not used'); } } }),
        // The wiki keeps its own connection to the same file: its queries are counted all the same.
        wiki_proposal: wikiProposalSource({ wiki: fx.wiki, sessions, warn }),
        run_decision: runDecisionSource({
          db, taskRepo: {} as never, unitRepo: {} as never, projectRepo: {} as never,
          projectServerRepo: {} as never, serverRepo: {} as never, logRepo: {} as never,
          executeTaskUseCase: {} as never, warn,
        }),
        execution_approval: executionApprovalSource({ db, warn } as never),
        run_step: runStepSource({
          waiting: new WaitingSteps(db, warn),
          runner: {
            decide: async () => { throw new Error('not used'); }, takeAnswer: async () => { throw new Error('not used'); },
            stop: async () => { throw new Error('not used'); },
          },
        }),
        run_item: runItemSource({ waiting: new WaitingBatchItems(db), batch: {} as never }),
        automation_fire: automationFireSource({
          fires: new SqliteAutomationFireRepository(db), automations: new SqliteAutomationRepository(db), warn,
          approval: { decide: () => { throw new Error('not used'); } },
          preview: { look: async () => { throw new Error('not used'); } },
        }),
      },
      names: new SqliteWaitingNamesRepository(db), held: () => [], warn,
    });
    const pages: string[] = [];
    let decisionCount = 1;

    /** A workflow run of the thread with a step to confirm. */
    const addWaitingRun = (threadId: number, sessionId: number): void => {
      const run = makeStepsRun(db, threadId, [step('a', [], { confirm: true })]);
      db.prepare("UPDATE runs SET status = 'phase_review' WHERE id = ?").run(run.runId);
      db.prepare("INSERT INTO run_steps (run_id, step_id, attempt, lane, state, session_id, started_at) VALUES (?, 'a', 1, 0, 'confirm', ?, datetime('now'))")
        .run(run.runId, sessionId);
    };

    const addWaitingIssue = (n: number): void => {
      const automation = new SqliteAutomationRepository(db).insert(threads.create({ title: `a${n}`, projectId: 1 }).id, 1, {
        name: `a${n}`, workflow: 'w', defaultProfile: 'p', serverName: null, baseBranch: null, maxParallel: 1,
        trigger: { kind: 'issue' }, target: { kind: 'issues', repositoryId: 1, labels: ['ready'], allowedAuthors: [] },
      });
      new SqliteAutomationFireRepository(db).insertIssue({
        automationId: automation.id, number: 1, automationRev: 1, approvalNo: 1, dueAt: null, sourceKey: `issue:1#${n}`, unattendedAuthorId: null,
        input: {
          title: `#${n} t`, request: `#${n} t\n\nb`, author: 'x', fetchedAt: '2026-01-01T00:00:00Z',
          issue: { repositoryId: 1, repository: 'o/r', number: n, title: 't', body: 'b', url: 'https://example.test/1' },
        },
        startRequestId: crypto.randomUUID(),
      }, 'waiting_approval', null);
    };

    /** One more of each kind, each with a thread, a conversation and (for the proposal) a page with an unseen update. */
    const addOne = async (n: number): Promise<void> => {
      const threadId = threads.create({ title: `t${n}`, projectId: 1 }).id;
      const sessionId = Number(db.prepare(
        "INSERT INTO sessions (number, task_id, project_id, server_name, harness, harness_session_id, cwd, permission_mode) VALUES (?, ?, 1, 'local', 'claude', ?, '/w', 'default')",
      ).run(n, threadId, `h${n}`).lastInsertRowid);
      actions.create(threadId, {
        requestId: crypto.randomUUID(), kind: 'todo', title: 'do it', irreversible: false, evidence: [{ type: 'reason', text: 'why' }],
      }, { sessionId: null, runId: null });
      requests.receive({ sessionId, turnId: null, generation: 1, runnerInstance: 1 }, {
        kind: 'request', requestId: `r${n}`, requestKind: 'permission', tool: 'Bash', input: { command: 'ls' }, suggestions: [],
      });
      const pageId = `p${n}`;
      let { version } = await createPage(fx.wiki, { pageId, title: `Page ${n}`, body: 'a\n' });
      await fx.wiki.changes.propose(OPERATOR, proposal({ pageId, baseVersion: version, body: 'a\nbad\n' }));
      ({ version } = await fx.wiki.queries.readPage(OPERATOR, { type: 'project', projectId: 1 }, pageId));
      await fx.wiki.changes.propose(OPERATOR, proposal({
        pageId, baseVersion: version, body: 'b\nbad\n', conflict: 'unknown', provenance: { by: 'agent', source: 'chat', sessionId: String(sessionId) },
      }));
      addWaitingRun(threadId, sessionId);
      addWaitingIssue(n);
      pages.push(pageId);
    };

    const statement = Object.getPrototypeOf(db.prepare('SELECT 1')) as { all: () => unknown; get: () => unknown };
    const queriesOfOneRead = (): number => {
      const all = vi.spyOn(statement, 'all');
      const get = vi.spyOn(statement, 'get');
      expect(items.list().total).toBe(pages.length * 5 + decisionCount * 2);
      const count = all.mock.calls.length + get.mock.calls.length;
      vi.restoreAllMocks();
      return count;
    };

    await addOne(1);
    const one = queriesOfOneRead();
    await addOne(2);
    await addOne(3);
    for (const n of [2, 3]) {
      const threadId = threads.create({ title: `run decision ${n}`, projectId: 1 }).id;
      db.prepare("INSERT INTO runs (task_id, number, status, engine, started_at, pending_questions) VALUES (?, 1, 'waiting_input', 'legacy', datetime('now'), '[{\"text\":\"answer\"}]')").run(threadId);
      addPendingApproval();
    }
    decisionCount = 3;
    expect(queriesOfOneRead()).toBe(one);
    expect(one).toBeGreaterThan(0);
  }, 120_000);
});
