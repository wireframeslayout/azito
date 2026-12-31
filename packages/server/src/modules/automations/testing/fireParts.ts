// The hub's parts that run fires, over the workflow start harness, as `wiring.ts` puts them together.
import {
  execution, gate, harness, runs, starter, threads, whenRunChanges,
} from '../../../app/testing/workflowStartHarness';
import type { NotificationEvent } from '../../notifications/NotificationEvent';
import { ThreadArchiveService } from '../../threads/ThreadArchiveService';
import { SqliteRunStepRepository } from '../../workflows/steps/SqliteRunStepRepository';
import { SqliteStepsRunStore } from '../../workflows/steps/SqliteStepsRunStore';
import { AutomationFireRunner } from '../AutomationFireRunner';
import { AutomationFireThreads } from '../AutomationFireThreads';
import { AutomationOutcomes } from '../AutomationOutcomes';
import type { AutomationPreview } from '../AutomationPreview';
import { AutomationSchedule } from '../AutomationSchedule';
import { SqliteAutomationFireRepository } from '../SqliteAutomationFireRepository';
import { SqliteAutomationRepository } from '../SqliteAutomationRepository';

/** What the tests move: the gate of an upgrade and the clock. */
export interface FireWorld {
  blocked: boolean;
  now: number;
  announced: Array<[number, string | null]>;
  changedThreads: number[];
  events: NotificationEvent[];
  audited: unknown[];
  warnings: string[];
  /** The clock's timers not run yet. */
  timers: Array<{ work: () => void; ms: number }>;
}

export const newWorld = (): FireWorld => ({
  blocked: false, now: Date.parse('2026-01-01T00:00:00Z'), announced: [], changedThreads: [], events: [], audited: [], warnings: [], timers: [],
});

export function fireParts(world: FireWorld, preview: Pick<AutomationPreview, 'look'>) {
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
  const automations = new SqliteAutomationRepository(db);
  const notificationBus = {
    emit: (event: NotificationEvent) => {
      world.events.push(event);
      if (event.type === 'thread:updated') world.changedThreads.push(event.payload.threadId);
    },
  };
  const auditLog = { record: (entry: unknown) => world.audited.push(entry) };
  const store = new SqliteStepsRunStore(db);
  const warn = (message: string) => { world.warnings.push(message); };
  const runner = new AutomationFireRunner({
    fires,
    automations,
    threads,
    fireThreads: new AutomationFireThreads({ fires, threads, threadArchive, notificationBus, warn }),
    outcomes: new AutomationOutcomes({ automations, auditLog, notificationBus }),
    check: { automations, threads, threadArchive, preview, fires, store, isBlocked: () => world.blocked, now: () => world.now },
    starter,
    runs,
    store,
    rows: new SqliteRunStepRepository(db),
    announce: (threadId, status) => { world.announced.push([threadId, status]); },
    notificationBus,
    now: () => world.now,
    warn,
  });
  whenRunChanges((run) => runner.runChanged(run));
  const schedule = new AutomationSchedule({
    automations,
    fires,
    runner,
    isBlocked: () => world.blocked,
    notificationBus,
    clock: {
      now: () => world.now,
      setTimeout: (work, ms) => { const timer = { work, ms }; world.timers.push(timer); return timer; },
      clearTimeout: (timer) => { world.timers = world.timers.filter((other) => other !== timer); },
    },
    warn,
  });
  return { fires, runner, threadArchive, schedule, automations };
}
