// The hub's parts that run fires, over the workflow start harness, as `wiring.ts` puts them together.
import {
  execution, gate, harness, runs, starter, threads, whenRunChanges,
} from '../../../app/testing/workflowStartHarness';
import { ThreadArchiveService } from '../../threads/ThreadArchiveService';
import { SqliteRunStepRepository } from '../../workflows/steps/SqliteRunStepRepository';
import { SqliteStepsRunStore } from '../../workflows/steps/SqliteStepsRunStore';
import { AutomationFireRunner } from '../AutomationFireRunner';
import { SqliteAutomationFireRepository } from '../SqliteAutomationFireRepository';
import { SqliteAutomationRepository } from '../SqliteAutomationRepository';

/** What the tests move: the gate of an upgrade and the clock. */
export interface FireWorld {
  blocked: boolean;
  now: number;
  announced: Array<[number, string | null]>;
  changedThreads: number[];
}

export const newWorld = (): FireWorld => ({ blocked: false, now: Date.parse('2026-01-01T00:00:00Z'), announced: [], changedThreads: [] });

export function fireParts(world: FireWorld) {
  const { db } = harness;
  const fires = new SqliteAutomationFireRepository(db);
  const threadArchive = new ThreadArchiveService(threads, {
    holdsBatch: () => false,
    assertCloseable: () => undefined,
    stopSteps: (threadId) => execution.runner.stopTask(threadId),
    close: async (threadId) => { db.prepare("UPDATE runs SET status = 'archived' WHERE task_id = ?").run(threadId); },
    reopen: () => undefined,
  }, {
    assertIdle: () => undefined,
    close: async (threadId) => { db.prepare("UPDATE sessions SET archived_at = datetime('now') WHERE task_id = ? AND archived_at IS NULL").run(threadId); },
    reopened: () => undefined,
  }, gate);
  const runner = new AutomationFireRunner({
    fires,
    automations: new SqliteAutomationRepository(db),
    threads,
    threadArchive,
    starter,
    runs,
    store: new SqliteStepsRunStore(db),
    rows: new SqliteRunStepRepository(db),
    isBlocked: () => world.blocked,
    announce: (threadId, status) => { world.announced.push([threadId, status]); },
    notificationBus: { emit: (event) => { if (event.type === 'thread:updated') world.changedThreads.push(event.payload.threadId); } },
    now: () => world.now,
    warn: () => undefined,
  });
  whenRunChanges((run) => runner.runChanged(run));
  return { fires, runner, threadArchive };
}
