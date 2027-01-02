import { execFileSync } from 'child_process';
import { SqliteRunStepRepository } from '../SqliteRunStepRepository';
import { OPERATOR_PRINCIPAL } from '../../../../shared/auth/Principal';
import { createHash, randomUUID } from 'crypto';
import fs from 'fs';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createStepExecution, type StepExecution } from '../../../../app/createStepExecution';
import { DEFAULT_BATCH_TIMING } from '../../../workflows/batch/BatchCoordinator';
import { uiTokenEnv } from '../../../../shared/auth/uiTokenEnv';
import { HeldAnswerService } from '../../../held-answers/HeldAnswerService';
import { runStepSource } from '../../../held-answers/sources/runStepSource';
import { SqliteHeldAnswerRepository } from '../../../held-answers/SqliteHeldAnswerRepository';
import { FakeClock } from '../../../held-answers/testing/fakeClock';
import { GitDiffService } from '../../../git/GitDiffService';
import { WorktreeServiceFactory } from '../../../git/WorktreeServiceFactory';
import type { IContentExtractor } from '../../../llm/ContentExtractor';
import type { RunRef } from '../../../runs/Run';
import { SqliteRunRepository } from '../../../runs/SqliteRunRepository';
import {
  createFixture, deliveries, destroyFixture, fakeLog, runnerRecord, runningClaudes, startHarness, isAlive, killRunnerAndClaude, liveClaudes, until, type Fixture, type Harness, type HarnessOptions,
} from '../../../sessions/testing/sessionHarness';
import { RunnerSlots } from '../../../sessions/RunnerSlots';
import { SqliteTaskRepository } from '../../../tasks/SqliteTaskRepository';
import { SessionRunners } from '../../../sessions/SessionRunners';
import { hashRunSnapshot } from '../../snapshot/fingerprint';
import { SqliteStepsRunStore } from '../SqliteStepsRunStore';
import type { SnapshotStep, WorkflowRunSnapshot } from '../../snapshot/RunSnapshotContent';
import { StepRunner } from '../StepRunner';
import { FakeStepRuntime } from '../testing/fakeStepRuntime';
import { evaluate, step } from '../testing/snapshotSteps';
import { WaitingSteps } from '../waitingSteps';
import { SqliteStepSessionRepository } from './SqliteStepSessionRepository';
import { StepWorkspace } from './StepWorkspace';
import { StepReports, type StepReportInput } from './StepReports';

let fixture: Fixture;
let harness: Harness;
let execution: StepExecution;
let reports: StepReports;
let warnings: string[];

const git = (...args: string[]): void => {
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...args], { cwd: fixture.project, stdio: 'ignore' });
};

beforeEach(() => {
  fixture = createFixture();
  git('init', '-b', 'main');
  git('commit', '--allow-empty', '-m', 'init');
  warnings = [];
});

afterEach(async () => {
  vi.restoreAllMocks();
  execution?.close();
  // Waited for: nothing the conversations are still doing runs into the next test.
  await harness?.sessions.stop();
  harness?.db.close();
  await destroyFixture(fixture);
});

function attachExecution(timing: { quietMs?: number; haltMs?: number } = {}): void {
  execution = createStepExecution({
    pullRequests: { projectRepo: { findRepositoryById: () => null, findById: () => null }, gitProvider: { findPullRequestByBranch: async () => null, createPullRequest: async () => { throw new Error('unused'); }, getBranchHeadSha: async () => null, getDefaultBranch: async () => 'main', updatePullRequestBody: async () => {}, hasCredential: () => false } },
    folders: { assertStays: () => {} },
    // No workflow here has a `threads` step.
    batch: { merge: {} as never, gate: {} as never, starter: () => ({}) as never, timing: DEFAULT_BATCH_TIMING },
    db: harness.db,
    sessions: harness.sessions,
    taskRepo: new SqliteTaskRepository(harness.db, null as never),
    serverRepo: harness.serverRepo,
    transportFactory: harness.transportFactory,
    worktreeServiceFactory: new WorktreeServiceFactory(),
    git: new GitDiffService(harness.transportFactory),
    hubGitIdentity: null,
    localHomes: { claudeConfigDir: null, codexHome: null },
    contentExtractor: { generateSlug: async () => 'slug' } as unknown as IContentExtractor,
    dataDir: fixture.dataDir,
    warn: (message) => warnings.push(message),
    changed: () => undefined,
    // Letting go of a conversation takes more than 2 s on the Windows CI: waited for there as long as the hub waits.
    timing: { quietMs: 300, scheduleMs: 60_000, retryMs: 200, haltMs: process.platform === 'win32' ? 10_000 : 2000, stopMs: 40_000, ...timing },
  });
  reports = new StepReports(new SqliteStepSessionRepository(harness.db), new SqliteStepsRunStore(harness.db));
}

async function start(options: HarnessOptions = {}, timing: { quietMs?: number; haltMs?: number } = {}): Promise<void> {
  harness = await startHarness(fixture, options);
  await harness.sessions.service.trust(1, 'local', fixture.project);
  attachExecution(timing);
}

/** A file the fake claude is told to wait for, or to be released by. */
const flag = (name: string): string => path.join(fixture.root, name);
const release = (name: string): void => fs.writeFileSync(flag(name), '');

/** A run whose steps each have a skill of their own; `bodies` are what the fake claude is told to do. */
function makeRun(
  steps: SnapshotStep[], bodies: Record<string, string>, permissionMode: 'bypassPermissions' | 'default' = 'bypassPermissions', workBranch = 'task/steps',
): RunRef {
  const profile = { harness: 'claude' as const, model: null, effort: null, permissionMode, extraArgs: [], id: 1, rev: 1 };
  /** `deep` differs in a setting that needs claude to be started again. */
  const profileOf = (name: string) => (name === 'deep' ? { ...profile, effort: 'high' as const } : profile);
  const snapshot: WorkflowRunSnapshot = {
    format: 'steps/1',
    workflow: { name: 'w', layer: 'builtin', version: createHash('sha256').update('w').digest('hex'), label: 'w' },
    steps: steps.map((s) => (s.kind === 'evaluate' ? { ...s, question: bodies[s.id] } : { ...s, skill: s.id })),
    profiles: Object.fromEntries(steps.flatMap((s) => s.profiles ?? []).map((name) => [name, profileOf(name)])),
    skills: Object.fromEntries(steps.filter((s) => s.kind !== 'evaluate').map((s) => [s.id, { layer: 'builtin', body: bodies[s.id], files: [] }])),
    modules: {},
    target: {
      server: {
        name: 'local', workingDirectory: fixture.project, branch: 'main', type: 'local', host: null, agentPort: null, sshHost: null,
        isolationIntent: false, distributeCode: false, distributionRepositoryId: null,
      },
      branches: { base: 'main', target: '', work: workBranch },
      task: { title: 't', description: '', workingDirectory: null, skipPr: false, selfReviewMaxAttempts: null },
      project: { sidekickPrompt: null },
      repository: null,
      secrets: { namesDigest: 'a'.repeat(64) },
    },
  };
  const db = harness.db;
  const taskId = Number(db.prepare("INSERT INTO tasks (project_id, title) VALUES (1, 't')").run().lastInsertRowid);
  const run = new SqliteRunRepository(db).current(taskId);
  db.prepare("INSERT INTO run_snapshots (run_id, kind, content, fingerprint) VALUES (?, 'execution', ?, ?)")
    .run(run.runId, JSON.stringify(snapshot), hashRunSnapshot(snapshot));
  db.prepare("UPDATE runs SET engine = 'steps' WHERE id = ?").run(run.runId);
  return run;
}

interface Row {
  id: number;
  stepId: string;
  lane: number;
  attempt: number;
  state: string;
  reason: string | null;
  summary: string | null;
  note: string | null;
  askedAgain: number;
  sessionId: number | null;
  commandId: string | null;
  code: string | null;
}

const rows = (): Row[] => harness.db.prepare(`SELECT id, step_id AS stepId, lane, attempt, state, reason, summary, note,
  asked_again AS askedAgain, session_id AS sessionId, command_id AS commandId, report_code AS code FROM run_steps ORDER BY id`).all() as Row[];
const rowOf = (stepId: string, lane = 0): Row | undefined => rows().filter((r) => r.stepId === stepId && r.lane === lane).at(-1);
const sessionTotal = (): number => (harness.db.prepare('SELECT COUNT(*) AS n FROM sessions').get() as { n: number }).n;
const runStatus = (run: RunRef): string => (harness.db.prepare('SELECT status FROM runs WHERE id = ?').get(run.runId) as { status: string }).status;
const texts = (commandId: string): string => String(fakeLog(fixture).find((entry) => entry.user === commandId)?.text);

/** A part of the description that cannot be read says why, and does not take the others with it. */
function readable(part: () => unknown): unknown {
  try {
    return part();
  } catch (err) {
    return `unreadable: ${err instanceof Error ? err.message : String(err)}`;
  }
}

/** How the run, its rows, their conversations and the processes stand: what a wait that timed out says. */
function describeSteps(): string {
  const conversationOf = ({ sessionId, commandId }: Row): unknown => {
    if (sessionId === null || commandId === null) return null;
    return { ...harness.sessions.service.progress(sessionId, commandId), delivered: deliveries(fixture, commandId) };
  };
  const runnersRoot = path.join(fixture.dataDir, 'sessions');
  return JSON.stringify({
    runs: readable(() => harness.db.prepare('SELECT id, status FROM runs').all()),
    rows: readable(() => rows().map((row) => ({ ...row, code: undefined, conversation: readable(() => conversationOf(row)) }))),
    runners: readable(() => (fs.existsSync(runnersRoot) ? fs.readdirSync(runnersRoot, { recursive: true, encoding: 'utf8' }) : [])
      .filter((file) => /runner-\d+\.json$/.test(file))
      .map((file) => {
        const { pid, claudePid } = JSON.parse(fs.readFileSync(path.join(runnersRoot, file), 'utf8')) as { pid: number | null; claudePid: number | null };
        return { file, pid, runnerAlive: pid !== null && isAlive(pid), claudePid, claudeAlive: claudePid !== null && isAlive(claudePid) };
      })),
    claudes: readable(() => fakeLog(fixture).filter((entry) => entry.start).map((entry) => ({ pid: entry.pid, alive: isAlive(Number(entry.pid)) }))),
    warnings,
  });
}

const stepsUntil = (condition: () => boolean, what: string, timeoutMs?: number): Promise<void> =>
  until(condition, () => `${what}\n${describeSteps()}`, timeoutMs);

/** Starting and ending processes takes several times as long on the Windows CI, whatever the step is. */
const HANDED_OVER_MS = process.platform === 'win32' ? 75_000 : 30_000;

/** The row once claude has begun on its message. */
async function handedOver(stepId: string, lane = 0, attempt = 1, timeoutMs?: number): Promise<Row> {
  await stepsUntil(() => {
    const row = rowOf(stepId, lane);
    if (row?.attempt !== attempt || row.commandId === null || deliveries(fixture, row.commandId) !== 1) return false;
    const state = harness.sessions.service.progress(row.sessionId!, row.commandId).turn?.state;
    return state === 'running' || state === 'completed';
  }, `${stepId} to be handed over`, timeoutMs ?? HANDED_OVER_MS);
  return rowOf(stepId, lane)!;
}

const report = (row: Row, more: Partial<StepReportInput> = {}): void => {
  reports.report(row.sessionId!, { code: row.code!, outcome: 'done', summary: `${row.stepId} is done`, ...more });
};
const stateIs = (stepId: string, state: string): Promise<void> => stepsUntil(() => rowOf(stepId)?.state === state, `${stepId} to be ${state}`);

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => { resolve = done; });
  return { promise, resolve };
}

describe('SessionStepRuntime', { timeout: 120_000 }, () => {
  it('runs one step after the other in one conversation, in the run\'s worktree, and keeps it out of the list', async () => {
    await start();
    const run = makeRun(
      [step('a', [], { conversation: 'run' }), step('b', ['a'], { conversation: 'run' })],
      { a: `hold:${flag('a')}`, b: `hold:${flag('b')}` },
    );
    await execution.runner.begin(run);
    const a = await handedOver('a');
    report(a);
    release('a');
    const b = await handedOver('b');
    expect(b.sessionId).toBe(a.sessionId);
    expect(liveClaudes(fixture)).toHaveLength(1);
    expect(texts(b.commandId!)).toContain('a is done');
    // What is left of step a in the same conversation cannot speak for step b.
    expect(b.code).not.toBe(a.code);
    expect(texts(b.commandId!)).toContain(b.code!);
    expect(() => report(b, { code: a.code! })).toThrow('No step waits for this report');
    report(b);
    release('b');
    await stepsUntil(() => runStatus(run) === 'review', 'the run to end');
    await stepsUntil(() => liveClaudes(fixture).length === 0, 'the idle conversation process to end');

    const session = harness.db.prepare('SELECT cwd, for_step AS forStep FROM sessions WHERE id = ?').get(a.sessionId) as { cwd: string; forStep: number };
    expect(session.forStep).toBe(1);
    expect(session.cwd).toContain(`${path.sep}.worktrees${path.sep}`);
    expect(harness.sessions.service.list({ archived: false })).toEqual([]);
    expect(harness.sessions.service.detail(a.sessionId!).turns.map((turn) => turn.kind)).toEqual(['step', 'step']);
    const [started] = fakeLog(fixture).filter((entry) => entry.start) as Array<{ start: string[] }>;
    expect(started.start[started.start.indexOf('--disallowed-tools') + 1]).toBe('AskUserQuestion,Edit,Write,NotebookEdit');
    expect(warnings.filter((warning) => warning.includes('could not'))).toEqual([]);
  });

  it('gives each partner of a step its own conversation, and goes back on a failure', async () => {
    await start();
    const run = makeRun(
      [step('a', [], { profiles: ['p1', 'p2'] }), step('b', ['a'], { onFail: 'a', maxRetries: 1 })],
      { a: `hold:${flag('a')}{{selfReview.attempt}}`, b: `hold:${flag('b')}{{selfReview.attempt}}` },
    );
    await execution.runner.begin(run);
    const first = await handedOver('a', 0);
    const second = await handedOver('a', 1);
    expect(first.sessionId).not.toBe(second.sessionId);
    report(first);
    report(second);
    release('a1');
    const b = await handedOver('b');
    report(b, { outcome: 'failed', reason: 'broke' });
    release('b1');
    const again = await handedOver('a', 0, 2);
    // Its second partner too: nothing is still being started when the test is over.
    await handedOver('a', 1, 2);
    expect(texts(again.commandId!)).toContain('Step b failed: broke');
    expect(rowOf('b')!.state).toBe('failed');
  });

  it('runs two partners of one profile, and goes back once with both reasons under their names', async () => {
    await start();
    const run = makeRun(
      [step('a', []), step('b', ['a'], { onFail: 'a', maxRetries: 1, profiles: ['p1', 'p1'] })],
      { a: `hold:${flag('a')}{{selfReview.attempt}}`, b: `hold:${flag('b')}{{selfReview.attempt}}` },
    );
    await execution.runner.begin(run);
    const a = await handedOver('a');
    report(a);
    release('a1');
    const first = await handedOver('b', 0);
    const second = await handedOver('b', 1);
    expect(second.sessionId).not.toBe(first.sessionId);
    expect([first, second].map((row) => harness.sessions.service.summary(row.sessionId!).title)).toEqual(['b 1/2 [p1]: t', 'b 2/2 [p1]: t']);
    expect(texts(first.commandId!)).toContain('reading this same folder');
    report(first, { outcome: 'failed', reason: 'first broke' });
    await stateIs('b', 'running');
    expect(rowOf('a', 0)!.attempt).toBe(1);
    report(second, { outcome: 'failed', reason: 'second broke' });
    release('b1');
    const again = await handedOver('a', 0, 2);
    expect(texts(again.commandId!)).toContain('Step b 1/2 [p1] failed: first broke');
    expect(texts(again.commandId!)).toContain('Step b 2/2 [p1] failed: second broke');
    expect(rows().filter((row) => row.stepId === 'a')).toHaveLength(2);
  });

  it('keeps the question of one partner while the other is done', async () => {
    await start();
    const run = makeRun([step('a', [], { profiles: ['p1', 'p1'] })], { a: `hold:${flag('a')}` });
    await execution.runner.begin(run);
    const first = await handedOver('a', 0);
    const second = await handedOver('a', 1);
    report(first, { outcome: 'question', question: 'which one?' });
    report(second);
    release('a');
    await stepsUntil(() => runStatus(run) === 'waiting_input' && rowOf('a', 1)!.state === 'done', 'one question and one end');
    expect(rowOf('a', 0)!.state).toBe('running');
  });

  it('lets the other partner end when one gives no report', async () => {
    await start();
    const run = makeRun([step('a', [], { profiles: ['p1', 'p1'] })], { a: `hold:${flag('a')}` });
    await execution.runner.begin(run);
    await handedOver('a', 0);
    const second = await handedOver('a', 1);
    report(second);
    release('a');
    await stepsUntil(() => rowOf('a', 0)!.state === 'confirm' && rowOf('a', 1)!.state === 'done', 'both partners to end');
    expect(rowOf('a', 0)!.reason).toBe('no_report: done');
  });

  const routes = () => [
    evaluate('size', ['small', 'large']),
    step('small', ['size'], { when: { size: 'small' } }),
    step('large', ['size'], { when: { size: 'large' } }),
  ];

  it('leaves an evaluation that reports nothing to a person, who approves it with an answer', async () => {
    await start();
    const run = makeRun(routes(), { size: `hold:${flag('size')}`, small: `hold:${flag('small')}`, large: `hold:${flag('large')}` });
    await execution.runner.begin(run);
    await handedOver('size');
    release('size');
    await stateIs('size', 'confirm');
    const target = { stepId: 'size', attempt: 1, rowIds: [rowOf('size')!.id] };
    await expect(execution.runner.confirm(run, target, { type: 'approve' })).rejects.toMatchObject({ code: 'choice_required' });
    await execution.runner.confirm(run, target, { type: 'approve', choice: 'small' });
    await handedOver('small');
    expect(rowOf('large')).toBeUndefined();
    expect(sessionTotal()).toBe(2);
  });

  it('asks once more when a turn ends without a report, then leaves it to a person', async () => {
    await start();
    const run = makeRun([step('a')], { a: `hold:${flag('a')}` });
    await execution.runner.begin(run);
    await handedOver('a');
    release('a');
    await stateIs('a', 'confirm');
    expect(rowOf('a')).toMatchObject({ askedAgain: 1, reason: 'no_report: done' });
    expect(texts(rowOf('a')!.commandId!)).toContain('without a report');
    expect(runStatus(run)).toBe('phase_review');
  });

  it('waits for background work and for the turn claude starts when it ends', async () => {
    await start();
    const run = makeRun([step('a')], { a: `bg:${flag('a')}` });
    await execution.runner.begin(run);
    const a = await handedOver('a');
    await stepsUntil(() => harness.sessions.service.progress(a.sessionId!, a.commandId!).turn?.state === 'completed', 'the first turn to end');
    await new Promise((resolve) => setTimeout(resolve, 600));
    expect(rowOf('a')).toMatchObject({ state: 'running', askedAgain: 0 });
    release('a');
    await stepsUntil(() => harness.sessions.service.progress(a.sessionId!, a.commandId!).working, 'the turn of its own');
    report(a);
    release('a.done');
    await stateIs('a', 'done');
    expect(rowOf('a')!.askedAgain).toBe(0);
  });

  it('puts a question to the run and hands the answer to the same conversation', async () => {
    await start();
    const run = makeRun([step('a')], { a: `hold:${flag('a')}` });
    await execution.runner.begin(run);
    const a = await handedOver('a');
    report(a, { outcome: 'question', question: 'Which color?' });
    release('a');
    await stepsUntil(() => runStatus(run) === 'waiting_input', 'the question');
    const [question] = JSON.parse((harness.db.prepare('SELECT pending_questions AS q FROM runs WHERE id = ?').get(run.runId) as { q: string }).q) as
      Array<{ questionId: string; text: string }>;
    expect(question.text).toBe('Which color?');
    expect(() => report(a)).toThrow('waits for the user');
    const answered = execution.runner.answer(a.id, question.questionId, `hold:${flag('second')}`);
    await answered;
    await stepsUntil(() => {
      const { sessionId, commandId } = rowOf('a')!;
      const state = harness.sessions.service.progress(sessionId!, commandId!).turn?.state;
      return commandId !== a.commandId && (state === 'running' || state === 'completed');
    }, 'claude to begin on the answer');
    expect(rowOf('a')!.sessionId).toBe(a.sessionId);
    report(rowOf('a')!);
    release('second');
    await stateIs('a', 'done');
  });

  it('releases the conversation before worktree cleanup when handing a question answer fails', async () => {
    await start();
    const run = makeRun([step('a')], { a: `hold:${flag('a')}` });
    await execution.runner.begin(run);
    const a = await handedOver('a');
    report(a, { outcome: 'question', question: 'Which color?' });
    release('a');
    await stepsUntil(() => runStatus(run) === 'waiting_input', 'the question');
    const [question] = JSON.parse((harness.db.prepare('SELECT pending_questions AS q FROM runs WHERE id = ?').get(run.runId) as { q: string }).q) as
      Array<{ questionId: string }>;
    const task = harness.db.prepare('SELECT worktree_path AS path FROM runs WHERE id = ?').get(run.runId) as { path: string };

    git('-C', task.path, 'checkout', '-q', '--detach');
    await execution.runner.answer(a.id, question.questionId, 'continue');
    await stateIs('a', 'confirm');
    expect(rowOf('a')!.reason).toContain('branch_changed');
    expect((harness.db.prepare('SELECT delivering_answer AS answer FROM run_steps WHERE id = ?').get(a.id) as { answer: string | null }).answer)
      .toContain('continue');
    git('-C', task.path, 'checkout', '-q', 'task/steps');

    expect(await execution.runner.stopAndLetGo(run.taskId)).toEqual([]);
    await stepsUntil(() => liveClaudes(fixture).length === 0, 'the conversation process to end before worktree cleanup');
  });

  it('tells of a permission request and takes it back once it is answered in the conversation', async () => {
    await start();
    const run = makeRun([step('a')], { a: 'permit:ls' }, 'default');
    await execution.runner.begin(run);
    await stepsUntil(() => runStatus(run) === 'waiting_input', 'the request to reach the run');
    const a = rowOf('a')!;
    const [question] = JSON.parse((harness.db.prepare('SELECT pending_questions AS q FROM runs WHERE id = ?').get(run.runId) as { q: string }).q) as
      Array<{ questionId: string; text: string }>;
    const number = harness.sessions.service.detail(a.sessionId!).session.number;
    expect(question.text).toBe(`許可を求めています。W-${number} を開いて答えてください`);
    await expect(execution.runner.answer(a.id, question.questionId, 'yes')).rejects.toMatchObject({ code: 'answer_in_conversation' });
    const [request] = harness.sessions.service.detail(a.sessionId!).requests;
    await harness.sessions.service.answer(a.sessionId!, request.id, { action: 'allow', scope: 'once' }, null);
    await stepsUntil(() => runStatus(run) === 'running', 'the question to be taken back');
    // Answered, and no report after it: asked once more, then left to a person.
    await stateIs('a', 'confirm');
    expect(runStatus(run)).toBe('phase_review');
  });

  it('stops the turn of a stopped run, and takes no report after it', async () => {
    await start();
    const run = makeRun([step('a')], { a: `hold:${flag('a')}` });
    await execution.runner.begin(run);
    const a = await handedOver('a');
    await execution.runner.stop(run);
    await stepsUntil(() => harness.sessions.service.detail(a.sessionId!).turns[0].state === 'interrupted', 'the turn to be interrupted');
    expect(rowOf('a')).toMatchObject({ state: 'cancelled', reason: 'stopped_by_user' });
    expect(() => report(a)).toThrow('No step waits for this report');
  });

  it('ends the processes of a stopped step once it has stopped, keeps its record, and starts one again for what is said next', async () => {
    await start();
    const run = makeRun([step('a')], { a: `hold:${flag('a')}` });
    await execution.runner.begin(run);
    const a = await handedOver('a');
    await execution.runner.stop(run);
    await stepsUntil(() => liveClaudes(fixture).length === 0, 'the process of the stopped step to end');
    expect(rowOf('a')).toMatchObject({ state: 'cancelled', reason: 'stopped_by_user' });
    const { session, turns } = harness.sessions.service.detail(a.sessionId!);
    expect([session.id, turns.length]).toEqual([a.sessionId, 1]);

    const id = randomUUID();
    await harness.sessions.service.send(a.sessionId!, { id, text: 'and now?', kind: 'typed' });
    await stepsUntil(() => harness.sessions.service.commandState(id) !== null && deliveries(fixture, id) === 1, 'the next message to be handed over');
    expect(liveClaudes(fixture)).toHaveLength(1);
  });

  it('ends the process behind a confirmation that is stopped', async () => {
    await start();
    const run = makeRun([step('a', [], { confirm: true })], { a: '' });
    await execution.runner.begin(run);
    const a = await handedOver('a');
    report(a);
    await stateIs('a', 'confirm');
    expect(liveClaudes(fixture)).toHaveLength(1);
    await execution.runner.stop(run);
    await stepsUntil(() => liveClaudes(fixture).length === 0, 'the process to end');
  });

  it('waits for a place instead of failing', async () => {
    await start({ maxChatsOf: () => 1 });
    const run = makeRun([step('a', [], { profiles: ['p1', 'p2'] })], { a: `hold:${flag('a')}{{selfReview.attempt}}` });
    void execution.runner.begin(run);
    await stepsUntil(() => rows().some((row) => row.reason === 'waiting_for_place'), 'one partner to wait');
    const waiting = rows().find((row) => row.reason === 'waiting_for_place')!;
    expect(waiting.state).toBe('running');
    // The hub's own word: not to be shown as what an agent wrote.
    expect(new SqliteRunStepRepository(harness.db).reasonParts(waiting.id)).toEqual([{ hub: 'waiting_for_place', agent: null }]);
    const other = rows().find((row) => row.id !== waiting.id)!;
    await handedOver('a', other.lane);
    report(rowOf('a', other.lane)!);
    release('a1');
    const second = await handedOver('a', waiting.lane);
    await stepsUntil(() => rowOf('a', waiting.lane)!.reason === null, 'the wait to be over');
    expect(second.state).toBe('running');
  });

  it('starts a new conversation when the earlier one can take no message, and says so on the row', async () => {
    await start();
    const run = makeRun(
      [step('a', [], { conversation: 'run', confirm: true }), step('b', ['a'], { conversation: 'run' })],
      { a: `hold:${flag('a')}`, b: `hold:${flag('b')}` },
    );
    await execution.runner.begin(run);
    const a = await handedOver('a');
    report(a);
    release('a');
    await stateIs('a', 'confirm');
    await harness.sessions.service.archive(a.sessionId!, false);
    void execution.runner.confirm(run, { stepId: 'a', attempt: 1, rowIds: [a.id] }, { type: 'approve' });
    const b = await handedOver('b');
    expect(b.sessionId).not.toBe(a.sessionId);
    expect(b.note).toBe(`new_conversation: conversation ${a.sessionId} can take no message`);
    expect(b.reason).toBeNull();
  });

  it('stops what is left behind a question before the run waits for the answer', async () => {
    await start();
    const run = makeRun([step('a')], { a: `bg:${flag('task')} hold:${flag('a')}` });
    await execution.runner.begin(run);
    const a = await handedOver('a');
    report(a, { outcome: 'question', question: 'Which?' });
    release('a');
    await stepsUntil(() => runStatus(run) === 'waiting_input', 'the question');
    expect(harness.sessions.service.progress(a.sessionId!, a.commandId!)).toMatchObject({ background: false, working: false });
  });

  it('ends claude when it does not stop, so that the next step with other settings starts', async () => {
    await start();
    const run = makeRun(
      [step('a', [], { conversation: 'run' }), step('b', ['a'], { conversation: 'run', profiles: ['deep'] })],
      { a: `bg:${flag('task')} deaf hold:${flag('a')}`, b: `hold:${flag('b')}` },
    );
    await execution.runner.begin(run);
    const a = await handedOver('a');
    report(a);
    release('a');
    // Ending a claude that does not listen takes about 30 s on the Windows CI.
    const b = await handedOver('b', 0, 1, 60_000);
    expect(rowOf('a')!.state).toBe('done');
    expect(b.sessionId).toBe(a.sessionId);
    const [first, second] = fakeLog(fixture).filter((entry) => entry.start) as Array<{ pid: number }>;
    expect(isAlive(first.pid)).toBe(false);
    expect(second).toBeDefined();
  });

  /** Lets the task of `bg:task` end once the message's own turn is over, and waits for the turn that follows. */
  async function beginOwnTurn(row: Row): Promise<void> {
    await stepsUntil(() => harness.sessions.service.progress(row.sessionId!, row.commandId!).turn?.state === 'completed', 'the turn to end');
    release('task');
    await stepsUntil(() => harness.sessions.service.progress(row.sessionId!, row.commandId!).working, 'the turn of its own');
  }

  it('does not take a report for a step whose runner was lost in work of its own', async () => {
    await start();
    const run = makeRun([step('a')], { a: `bg:${flag('task')}` });
    await execution.runner.begin(run);
    const a = await handedOver('a');
    await beginOwnTurn(a);
    report(a);
    const { pid, claudePid } = runnerRecord(fixture, a.sessionId!);
    killRunnerAndClaude({ pid, claudePid });
    await stateIs('a', 'confirm');
    expect(rowOf('a')!.reason).toBe('error: broken: runner_lost');
  });

  it('leaves it to a person when the runner is lost while only background work ran', async () => {
    // Letting go of the lost runner takes more than 2 s on the Windows CI: waited for as long as the hub waits.
    await start({}, { haltMs: 10_000 });
    const run = makeRun([step('a')], { a: `bg:${flag('task')}` });
    await execution.runner.begin(run);
    const a = await handedOver('a');
    await stepsUntil(() => harness.sessions.service.progress(a.sessionId!, a.commandId!).turn?.state === 'completed', 'the turn to end');
    const { pid, claudePid } = runnerRecord(fixture, a.sessionId!);
    killRunnerAndClaude({ pid, claudePid });
    await stateIs('a', 'confirm');
    expect(rowOf('a')).toMatchObject({ reason: 'error: broken: runner_lost', askedAgain: 0 });
  });

  it('refuses a skill that asks for what there is no value for', async () => {
    await start();
    const run = makeRun([step('a')], { a: 'Do {{task.issue}}' });
    await execution.runner.begin(run);
    expect(rowOf('a')).toMatchObject({ state: 'confirm', reason: 'start_failed: unknown_variables: task.issue', sessionId: null });
  });

  /** The turn the fake claude began by itself after the task of \`later:<name>\` ended. */
  const ownTurnBegan = (name: string): boolean => fakeLog(fixture).some((entry) => entry.ownTurn === flag(name));

  it('stops the turn claude is about to start when a run is stopped just after background work ends', async () => {
    await start();
    const run = makeRun([step('a')], { a: `later:${flag('task')}` });
    await execution.runner.begin(run);
    const a = await handedOver('a');
    await stepsUntil(() => harness.sessions.service.progress(a.sessionId!, a.commandId!).turn?.state === 'completed', 'the turn to end');
    // Stopped from inside the change that says the work is over: before the turn that follows it.
    const stopped = new Promise<void>((resolve, reject) => {
      const off = harness.sessions.events.subscribe((id) => {
        if (id !== a.sessionId || harness.sessions.service.hasBackground(id)) return;
        off();
        execution.runner.stop(run).then(() => resolve(), reject);
      });
    });
    release('task');
    await stopped;
    await stepsUntil(() => ownTurnBegan('task'), 'the turn of its own');
    expect(harness.sessions.service.progress(a.sessionId!, a.commandId!).working).toBe(false);
  });

  it('does not go on while the turn that follows background work ended before the reply was', async () => {
    await start();
    const run = makeRun([step('a')], { a: `later:${flag('task')} hold:${flag('a')}` });
    await execution.runner.begin(run);
    const a = await handedOver('a');
    report(a);
    release('task');
    await stepsUntil(() => !harness.sessions.service.hasBackground(a.sessionId!), 'the background work to end');
    release('a');
    await stateIs('a', 'done');
    expect(ownTurnBegan('task')).toBe(true);
    expect(harness.sessions.service.progress(a.sessionId!, a.commandId!).working).toBe(false);
  });

  it('takes a question put again in a turn of the agent\'s own, before the run is told of it', async () => {
    await start();
    const run = makeRun([step('a')], { a: `bg:${flag('task')}` });
    await execution.runner.begin(run);
    const a = await handedOver('a');
    await beginOwnTurn(a);
    report(a, { outcome: 'question', question: 'first' });
    report(a, { outcome: 'question', question: 'second' });
    release('task.done');
    await stepsUntil(() => runStatus(run) === 'waiting_input', 'the question');
    expect((harness.db.prepare('SELECT pending_questions AS q FROM runs WHERE id = ?').get(run.runId) as { q: string }).q).toContain('second');
    expect(() => report(a)).toThrow('waits for the user');
  });

  it('sends nothing more when a run is stopped while asking again waits for claude to start', async () => {
    let held = false;
    let waiting = false;
    let letStart = (): void => {};
    const gate = new Promise<void>((resolve) => { letStart = resolve; });
    // The idle runner ends before the step is asked again, so that asking starts claude anew.
    await start({
      timing: { idleMs: 300 },
      duringStartCheck: () => {
        if (!held) return undefined;
        waiting = true;
        return gate;
      },
    }, { quietMs: 3000 });
    const run = makeRun([step('a')], { a: `hold:${flag('a')}` });
    await execution.runner.begin(run);
    const a = await handedOver('a');
    release('a');
    await stepsUntil(() => liveClaudes(fixture).length === 0, 'the idle runner to end');
    held = true;
    // What is sent next is worked on until this file is gone.
    fs.writeFileSync(path.join(fixture.fakeStore, 'hold-all'), '');
    await stepsUntil(() => waiting, 'the start that asking again needs');
    const again = rowOf('a')!.commandId!;
    expect(again).not.toBe(a.commandId);
    const stopped = execution.runner.stop(run);
    await stepsUntil(() => rowOf('a')?.state === 'cancelled', 'the run to be stopped');
    letStart();
    await stopped;
    // What was on its way is through once another message of the conversation could go.
    await harness.sessions.service.halt(a.sessionId!, 10_000);
    expect(deliveries(fixture, again)).toBe(0);
    expect(harness.sessions.service.turnOfCommand(again)).toBeNull();
    await stepsUntil(() => !harness.sessions.service.progress(a.sessionId!, rowOf('a')!.commandId!).working, 'nothing to be left');
    expect(rowOf('a')!.state).toBe('cancelled');
  });

  const inOneConversation = [step('a', [], { conversation: 'run' }), step('b', ['a'], { conversation: 'run' })];
  const startedClaudes = () => fakeLog(fixture).filter((entry) => entry.start) as Array<{ pid: number; start: string[] }>;

  const firstClaudeIsGone = () => expect.poll(async () => (await runningClaudes(fixture)).filter(({ pid }) => pid === startedClaudes()[0].pid), { timeout: 30_000, interval: 500 }).toEqual([])
    .catch((err: Error) => { throw new Error(`${err.message}\n${describeSteps()}`, { cause: err }); });

  it('stops what a step left scheduled before going on, and does not resume the conversation that would bring it back', async () => {
    await start();
    const run = makeRun(inOneConversation, { a: `cron:600000 hold:${flag('a')}`, b: `hold:${flag('b')}` });
    await execution.runner.begin(run);
    const a = await handedOver('a');
    await stepsUntil(() => harness.sessions.service.summary(a.sessionId!).schedules.length === 1, 'the schedule');
    report(a);
    release('a');
    const b = await handedOver('b');
    expect(rowOf('a')!.state).toBe('done');
    await firstClaudeIsGone();
    expect(b.sessionId).not.toBe(a.sessionId);
    expect(b.note).toBe(`new_conversation: conversation ${a.sessionId} can take no message`);
    expect(harness.sessions.service.summary(b.sessionId!).schedules).toEqual([]);
  });

  it('goes on with a conversation whose schedule ends with its process', async () => {
    await start();
    const run = makeRun(inOneConversation, { a: `wakeup:600000 hold:${flag('a')}`, b: `hold:${flag('b')}` });
    await execution.runner.begin(run);
    const a = await handedOver('a');
    await stepsUntil(() => harness.sessions.service.summary(a.sessionId!).schedules.length === 1, 'the schedule');
    expect((await runningClaudes(fixture)).map(({ pid }) => pid)).toEqual([startedClaudes()[0].pid]);
    report(a);
    release('a');
    const b = await handedOver('b');
    expect(b.sessionId).toBe(a.sessionId);
    await firstClaudeIsGone();
  });

  it('lets go of a scheduled conversation before its task worktree is removed', async () => {
    await start();
    const run = makeRun([step('a')], { a: `cron:600000 hold:${flag('a')}` });
    await execution.runner.begin(run);
    const a = await handedOver('a');
    await stepsUntil(() => harness.sessions.service.summary(a.sessionId!).schedules.length === 1, 'the schedule');
    report(a);
    release('a');
    await stateIs('a', 'done');

    expect(await execution.runner.stopAndLetGo(run.taskId)).toEqual([]);
    await stepsUntil(() => liveClaudes(fixture).length === 0, 'the scheduled conversation process to end');
    expect(harness.sessions.service.summary(a.sessionId!).schedules).toEqual([]);
  });

  it('keeps a typed message queued during step release and delivers it to the same conversation', async () => {
    await start();
    const run = makeRun([step('a')], { a: `hold:${flag('a')}` });
    await execution.runner.begin(run);
    const a = await handedOver('a');
    const entered = deferred();
    const continueRelease = deferred();
    const original = SessionRunners.prototype.endForRestart;
    const endForRestart = vi.spyOn(SessionRunners.prototype, 'endForRestart').mockImplementation(async function (this: SessionRunners, sessionId) {
      entered.resolve();
      await continueRelease.promise;
      return original.call(this, sessionId);
    });
    report(a);
    release('a');
    await stateIs('a', 'done');
    await entered.promise;

    const messageId = randomUUID();
    const sent = harness.sessions.service.send(a.sessionId!, { id: messageId, text: 'continue after cleanup', kind: 'typed' });
    continueRelease.resolve();
    await sent;
    await stepsUntil(() => deliveries(fixture, messageId) === 1, 'the queued message to be delivered');
    await stepsUntil(() => liveClaudes(fixture).length === 1, 'the same conversation to start again');
    expect(harness.sessions.service.turnOfCommand(messageId)?.sessionId).toBe(a.sessionId);
    expect(sessionTotal()).toBe(1);
    endForRestart.mockRestore();
  });

  it('forks a step\'s conversation into an ordinary chat', async () => {
    await start();
    const run = makeRun([step('a')], { a: `hold:${flag('a')}` });
    await execution.runner.begin(run);
    const a = await handedOver('a');
    report(a);
    release('a');
    await stateIs('a', 'done');
    const source = harness.sessions.service.summary(a.sessionId!);
    const reply = fs.readFileSync(path.join(fixture.fakeStore, `${source.harnessSessionId}.jsonl`), 'utf8').split('\n').filter(Boolean)
      .map((line) => JSON.parse(line) as { type: string; uuid?: string }).find((line) => line.type === 'assistant')!.uuid!;
    const fork = await harness.sessions.forks.create(a.sessionId!, { requestId: randomUUID(), entryUuid: reply, title: null, cwd: null });
    expect(fork.forStep).toBe(false);
    expect(harness.sessions.service.list({ archived: false }).map((session) => session.id)).toEqual([fork.id]);
    await harness.sessions.service.send(fork.id, { id: randomUUID(), text: 'go on', kind: 'typed' });
    // The message is taken before claude has written that it started.
    await stepsUntil(() => startedClaudes().length === 2, 'claude of the fork to start');
    expect(startedClaudes().at(-1)!.start).not.toContain('--disallowed-tools');
  });

  it('starts the merge once after both parallel branches finish and includes both summaries', async () => {
    await start();
    const run = makeRun(
      [step('a'), step('b', ['a']), step('c', ['a']), step('d', ['b', 'c'])],
      { a: `hold:${flag('a')}`, b: `hold:${flag('b')}`, c: `hold:${flag('c')}`, d: `hold:${flag('d')}` },
    );
    await execution.runner.begin(run);
    const a = await handedOver('a');
    report(a);
    release('a');
    const b = await handedOver('b');
    const c = await handedOver('c');
    expect(b.sessionId).not.toBe(c.sessionId);
    expect(texts(b.commandId!)).toContain('reading this same folder');
    expect(texts(c.commandId!)).toContain('reading this same folder');
    report(b, { summary: 'branch B' });
    report(c, { summary: 'branch C' });
    release('b');
    release('c');
    const d = await handedOver('d');
    expect(texts(d.commandId!)).toContain('branch B');
    expect(texts(d.commandId!)).toContain('branch C');
    expect(rows().filter((row) => row.stepId === 'd')).toHaveLength(1);
  });

  it('lets C finish while B asks a question and keeps D behind both branches', async () => {
    await start();
    const run = makeRun(
      [step('a'), step('b', ['a']), step('c', ['a']), step('d', ['b', 'c'])],
      { a: `hold:${flag('a')}`, b: `hold:${flag('b')}`, c: `hold:${flag('c')}`, d: 'done' },
    );
    await execution.runner.begin(run);
    const a = await handedOver('a');
    report(a);
    release('a');
    const b = await handedOver('b');
    const c = await handedOver('c');
    report(b, { outcome: 'question', question: 'Need a choice' });
    report(c);
    release('b');
    release('c');
    await stepsUntil(() => runStatus(run) === 'waiting_input' && rowOf('c')?.state === 'done', 'B question and C completion');
    expect(rowOf('b')?.state).toBe('running');
    expect(rowOf('d')).toBeUndefined();
  });

  it('waits for C before returning to A after B fails, then retries both branches', async () => {
    await start();
    const run = makeRun(
      [step('a'), step('b', ['a'], { onFail: 'a', maxRetries: 1 }), step('c', ['a'], { onFail: 'a', maxRetries: 1 })],
      { a: `hold:${flag('a')}{{selfReview.attempt}}`, b: `hold:${flag('b')}{{selfReview.attempt}}`, c: `hold:${flag('c')}{{selfReview.attempt}}` },
    );
    await execution.runner.begin(run);
    const a1 = await handedOver('a');
    report(a1);
    release('a1');
    const b1 = await handedOver('b');
    const c1 = await handedOver('c');
    report(b1, { outcome: 'failed', reason: 'B failed' });
    release('b1');
    await stateIs('b', 'failed');
    expect(rows().filter((row) => row.stepId === 'a')).toHaveLength(1);
    report(c1);
    release('c1');
    const a2 = await handedOver('a', 0, 2);
    expect(texts(a2.commandId!)).toContain('Step b failed: B failed');
    report(a2);
    release('a2');
    await handedOver('b', 0, 2);
    await handedOver('c', 0, 2);
    expect(rows().filter((row) => row.stepId === 'b' && row.attempt === 2)).toHaveLength(1);
    expect(rows().filter((row) => row.stepId === 'c' && row.attempt === 2)).toHaveLength(1);
  });

  it('resolves B confirmation before returning to A for C failure', async () => {
    await start();
    const run = makeRun(
      [step('a'), step('b', ['a'], { confirm: true }), step('c', ['a'], { onFail: 'a', maxRetries: 1 })],
      { a: `hold:${flag('a')}{{selfReview.attempt}}`, b: `hold:${flag('b')}`, c: `hold:${flag('c')}` },
    );
    await execution.runner.begin(run);
    const a = await handedOver('a');
    report(a);
    release('a1');
    const b = await handedOver('b');
    const c = await handedOver('c');
    report(b);
    report(c, { outcome: 'failed', reason: 'C failed' });
    release('b');
    release('c');
    await stepsUntil(() => rowOf('b')?.state === 'confirm' && rowOf('c')?.state === 'failed', 'confirmation and branch failure');
    expect(rows().filter((row) => row.stepId === 'a')).toHaveLength(1);
    await execution.runner.confirm(run, { stepId: 'b', attempt: 1, rowIds: [b.id] }, { type: 'approve' });
    await handedOver('a', 0, 2);
  });

  it('waits for C and B approval after B exhausts retries, then starts D', async () => {
    await start();
    const run = makeRun(
      [step('a'), step('b', ['a'], { onFail: 'a', maxRetries: 1 }), step('c', ['a']), step('d', ['b', 'c'])],
      { a: `hold:${flag('a')}{{selfReview.attempt}}`, b: `hold:${flag('b')}{{selfReview.attempt}}`, c: `hold:${flag('c')}{{selfReview.attempt}}`, d: `hold:${flag('d')}` },
    );
    await execution.runner.begin(run);
    const a1 = await handedOver('a');
    report(a1);
    release('a1');
    const b1 = await handedOver('b');
    const c1 = await handedOver('c');
    report(b1, { outcome: 'failed', reason: 'first failure' });
    report(c1);
    release('b1');
    release('c1');
    const a2 = await handedOver('a', 0, 2);
    report(a2);
    release('a2');
    const b2 = await handedOver('b', 0, 2);
    const c2 = await handedOver('c', 0, 2);
    report(b2, { outcome: 'failed', reason: 'last failure' });
    release('b2');
    await stateIs('b', 'confirm');
    expect(rowOf('c')?.state).toBe('running');
    expect(rowOf('d')).toBeUndefined();
    report(c2);
    release('c2');
    await stateIs('c', 'done');
    expect(rowOf('d')).toBeUndefined();
    await execution.runner.confirm(run, { stepId: 'b', attempt: 2, rowIds: [b2.id] }, { type: 'approve' });
    await handedOver('d');
  });

  it('stopping a parallel run twice leaves rows and deliveries unchanged', async () => {
    await start();
    const run = makeRun([step('a'), step('b', ['a']), step('c', ['a'])], { a: `hold:${flag('a')}`, b: `hold:${flag('b')}`, c: `hold:${flag('c')}` });
    await execution.runner.begin(run);
    const a = await handedOver('a');
    report(a);
    release('a');
    const b = await handedOver('b');
    const c = await handedOver('c');
    await execution.runner.stop(run);
    const stoppedRows = rows();
    const stoppedDeliveries = [deliveries(fixture, b.commandId!), deliveries(fixture, c.commandId!)];
    await execution.runner.stop(run);
    expect(rows()).toEqual(stoppedRows);
    expect([deliveries(fixture, b.commandId!), deliveries(fixture, c.commandId!)]).toEqual(stoppedDeliveries);
    expect(stoppedRows.filter((row) => row.stepId === 'b' || row.stepId === 'c').every((row) => row.state === 'cancelled')).toBe(true);
  });

  it('gives the conversation of a step no key to the hub, unlike any other', async () => {
    await start({ claudeEnv: () => uiTokenEnv('the-token') });
    const run = makeRun([step('a')], { a: `hold:${flag('a')}` });
    await execution.runner.begin(run);
    await handedOver('a');
    const session = await harness.sessions.service.create({
      projectId: 1, serverName: 'local', cwd: null, taskId: null, model: null, effort: null, permissionMode: 'bypassPermissions',
    });
    await harness.sessions.service.send(session.id, { id: randomUUID(), text: 'hi', kind: 'typed' });
    await stepsUntil(() => fakeLog(fixture).filter((entry) => entry.start).length === 2, 'the other claude to start');
    const [ofStep, ofChat] = fakeLog(fixture).filter((entry) => entry.start);
    // Set, and empty: nothing the conversation inherits can stand in for it.
    expect(ofStep.uiHash).toBe('');
    expect(ofChat.uiHash).toBe(createHash('sha256').update('the-token').digest('hex'));
    release('a');
  });

  describe('a step that is not to change files', () => {
    const inTree = (cwd: string, ...args: string[]): void => {
      execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...args], { cwd, stdio: 'ignore' });
    };
    const cwdOf = (sessionId: number): string =>
      (harness.db.prepare('SELECT cwd FROM sessions WHERE id = ?').get(sessionId) as { cwd: string }).cwd;

    beforeEach(() => {
      fs.writeFileSync(path.join(fixture.project, '.gitignore'), 'build/\n');
      fs.writeFileSync(path.join(fixture.project, 'kept.txt'), 'one\n');
      git('add', '.gitignore', 'kept.txt');
      git('commit', '-m', 'files');
    });

    /** What the latest row of the step says was changed: its files, and where the branch and the commit went. */
    const changedIn = (stepId: string): string => JSON.stringify(
      (harness.db.prepare('SELECT files FROM run_steps WHERE step_id = ? ORDER BY id DESC').get(stepId) as { files: string }).files,
    );

    /** Step a, held while `act` is done in its worktree, then reported done. */
    async function runActing(act: (cwd: string) => void): Promise<RunRef> {
      const run = makeRun([step('a')], { a: `hold:${flag('a')}` });
      await execution.runner.begin(run);
      const a = await handedOver('a');
      act(cwdOf(a.sessionId!));
      report(a);
      release('a');
      return run;
    }

    it.each([
      ['edits a file', (cwd: string) => fs.writeFileSync(path.join(cwd, 'kept.txt'), 'two\n'), 'kept.txt'],
      ['commits', (cwd: string) => {
        fs.writeFileSync(path.join(cwd, 'added.txt'), 'x\n');
        inTree(cwd, 'add', 'added.txt');
        inTree(cwd, 'commit', '-m', 'by the step');
      }, 'added.txt'],
      ['switches the branch', (cwd: string) => inTree(cwd, 'checkout', '-b', 'elsewhere'), 'elsewhere'],
    ])('stops for a person when it %s', async (_name, act, named) => {
      await start();
      const run = await runActing(act);
      await stateIs('a', 'confirm');
      expect(rowOf('a')!.reason).toBe('read_only_changed');
      expect(changedIn('a')).toContain(named);
      expect(runStatus(run)).toBe('phase_review');
    });

    it('is stopped again when what it changed is left after it was sent back, and goes on when it was taken back', async () => {
      await start();
      // As git checked it out: with CRLF where `core.autocrlf` is on.
      let original = '';
      const run = await runActing((cwd) => {
        original = fs.readFileSync(path.join(cwd, 'kept.txt'), 'utf8');
        fs.writeFileSync(path.join(cwd, 'kept.txt'), 'two\n');
      });
      const sendBack = async (row: Row): Promise<void> => {
        await execution.runner.confirm(run, { stepId: 'a', attempt: row.attempt, rowIds: [row.id] }, { type: 'reject', comment: 'undo' });
      };
      await stateIs('a', 'confirm');
      const first = rowOf('a')!;
      fs.rmSync(flag('a'));
      await sendBack(first);
      const second = await handedOver('a', 0, 2);
      report(second);
      release('a');
      await stepsUntil(() => rowOf('a')!.attempt === 2 && rowOf('a')!.state === 'confirm', 'the second look');
      expect(changedIn('a')).toContain('kept.txt');

      fs.rmSync(flag('a'));
      await sendBack(rowOf('a')!);
      const third = await handedOver('a', 0, 3);
      fs.writeFileSync(path.join(cwdOf(third.sessionId!), 'kept.txt'), original);
      report(third);
      release('a');
      await stepsUntil(() => runStatus(run) === 'review', 'the run to end');
    });

    it('finds what was written after one step ended and before the next began', async () => {
      await start();
      const prepare = StepWorkspace.prototype.prepare;
      vi.spyOn(StepWorkspace.prototype, 'prepare').mockImplementation(async function (this: StepWorkspace, asked) {
        const place = await prepare.call(this, asked);
        if (asked.stepId === 'b') fs.writeFileSync(path.join(place.cwd, 'kept.txt'), 'by a process left behind\n');
        return place;
      });
      const run = makeRun([step('a'), step('b', ['a'])], { a: `hold:${flag('a')}`, b: `hold:${flag('b')}` });
      await execution.runner.begin(run);
      report(await handedOver('a'));
      release('a');
      report(await handedOver('b'));
      release('b');
      await stateIs('b', 'confirm');
      expect(changedIn('b')).toContain('kept.txt');
    });

    it('goes on when only ignored output was made', async () => {
      await start();
      const run = await runActing((cwd) => {
        fs.mkdirSync(path.join(cwd, 'build'));
        fs.writeFileSync(path.join(cwd, 'build', 'out.js'), 'x\n');
      });
      await stepsUntil(() => runStatus(run) === 'review', 'the run to end');
      expect(rowOf('a')!.reason).toBeNull();
    });

    it('has what the worktree was before, also after the hub was started again', async () => {
      await start();
      const run = makeRun([step('a')], { a: `hold:${flag('a')}` });
      await execution.runner.begin(run);
      const a = await handedOver('a');
      fs.writeFileSync(path.join(cwdOf(a.sessionId!), 'kept.txt'), 'two\n');
      execution.close();
      await harness.sessions.stop();
      harness.db.close();
      await start();
      await execution.recover();
      report(rowOf('a')!);
      release('a');
      await stateIs('a', 'confirm');
      expect(changedIn('a')).toContain('kept.txt');
    });

    it('takes the tools that write files from the conversation for as long as its step does not write', async () => {
      await start();
      const run = makeRun(
        [
          step('a', [], { conversation: 'run', confirm: true }),
          step('b', ['a'], { conversation: 'run', writes: true }),
          step('c', ['b'], { conversation: 'run' }),
        ],
        { a: `hold:${flag('a')}`, b: `hold:${flag('b')}`, c: `hold:${flag('c')}` },
      );
      const disallowed = (): string => {
        const { start: args } = (fakeLog(fixture).filter((entry) => entry.start) as Array<{ start: string[] }>).at(-1)!;
        return args[args.indexOf('--disallowed-tools') + 1];
      };
      await execution.runner.begin(run);
      const a = await handedOver('a');
      expect(disallowed()).toBe('AskUserQuestion,Edit,Write,NotebookEdit');
      report(a);
      release('a');
      await stateIs('a', 'confirm');
      await execution.runner.confirm(run, { stepId: 'a', attempt: 1, rowIds: [a.id] }, { type: 'approve' });
      const b = await handedOver('b');
      expect(b.sessionId).toBe(a.sessionId);
      expect(disallowed()).toBe('AskUserQuestion');
      report(b);
      release('b');
      const c = await handedOver('c');
      expect(c.sessionId).toBe(a.sessionId);
      expect(disallowed()).toBe('AskUserQuestion,Edit,Write,NotebookEdit');
      report(c);
      release('c');
      await stepsUntil(() => runStatus(run) === 'review', 'the run to end');
    });
  });

  describe('after a restart of the hub', () => {
    /** The hub goes away (its runners stay) and is put together again, picking the conversations up. */
    async function restartHub(options: HarnessOptions = {}): Promise<void> {
      execution.close();
      await harness.sessions.stop();
      harness.db.close();
      await start(options);
    }
    /** Twice, as nothing may come of the second. */
    const recover = async (): Promise<void> => {
      await execution.recover();
      await execution.recover();
    };
    const commandText = (id: number): string | null =>
      (harness.db.prepare('SELECT command_text AS text FROM run_steps WHERE id = ?').get(id) as { text: string | null }).text;

    describe('answered through the list', () => {
      let clock: FakeClock;
      let held: HeldAnswerService;
      let source: ReturnType<typeof runStepSource>;

      /** Made again after a restart, on the database and the runner of the hub as it is then. */
      function heldAnswers(): void {
        source = runStepSource({ waiting: new WaitingSteps(harness.db, () => {}), runner: execution.runner });
        held = new HeldAnswerService({
          repo: new SqliteHeldAnswerRepository(harness.db), sources: { action: source, session_request: source, wiki_proposal: source, run_decision: source, run_step: source, run_item: source, automation_fire: source, execution_approval: source },
          blocked: () => null, clock, delayMs: 5000, changed: () => {}, warn: (message) => warnings.push(message),
        });
      }
      beforeEach(() => { clock = new FakeClock(); });
      afterEach(() => held?.stop());

      const hold = (answer: Record<string, unknown>): string => {
        const [item] = source.list();
        const id = randomUUID() as string;
        held.hold({ id, source: 'run_step', itemId: item.itemId, rev: item.rev, answer, openedDetail: true }, OPERATOR_PRINCIPAL);
        return id;
      };
      const heldState = (id: string): string =>
        (harness.db.prepare('SELECT state FROM held_answers WHERE id = ?').get(id) as { state: string }).state;

      /** A plan to confirm, then the implementation, which asks. */
      const planAndImplement = (): RunRef => makeRun(
        [step('plan', [], { confirm: true }), step('implement', ['plan'])],
        { plan: `hold:${flag('plan')}`, implement: `hold:${flag('implement')}` },
      );

      async function toConfirmation(run: RunRef): Promise<void> {
        await execution.runner.begin(run);
        const plan = await handedOver('plan');
        report(plan);
        release('plan');
        await stateIs('plan', 'confirm');
        heldAnswers();
      }

      async function toQuestion(run: RunRef): Promise<Row> {
        const implement = await handedOver('implement');
        report(implement, { outcome: 'question', question: 'Which color?' });
        release('implement');
        await stepsUntil(() => runStatus(run) === 'waiting_input', 'the question');
        return implement;
      }

      const begunOnAnswer = (asked: Row) => stepsUntil(() => {
        const { sessionId, commandId } = rowOf('implement')!;
        const state = harness.sessions.service.progress(sessionId!, commandId!).turn?.state;
        return commandId !== asked.commandId && (state === 'running' || state === 'completed');
      }, 'claude to begin on the answer', HANDED_OVER_MS);

      it('goes from the plan to the end, each answer given after it could be taken back', async () => {
        await start();
        const run = planAndImplement();
        await toConfirmation(run);
        const approval = hold({ action: 'approve' });
        expect(rows().map((row) => row.stepId)).toEqual(['plan']);
        await clock.advance(5000);
        expect(heldState(approval)).toBe('sent');
        const asked = await toQuestion(run);
        const answer = hold({ action: 'answer', text: `hold:${flag('second')}` });
        await clock.advance(5000);
        expect(heldState(answer)).toBe('sent');
        await begunOnAnswer(asked);
        report(rowOf('implement')!);
        release('second');
        await stepsUntil(() => runStatus(run) === 'review', 'the run to end');
        expect(source.list()).toEqual([]);
      });

      it.each(['the held answer first', 'the recovery first'])(
        'hands a confirmation and an answer the stopping hub did not write over once after it: %s',
        async (order) => {
          await start();
          const run = planAndImplement();
          await toConfirmation(run);

          /** The hub goes down with the answer on its way, and comes up again. */
          const restartWhileSending = async (id: string): Promise<void> => {
            const spied = [execution.runner.decide.bind(execution.runner), execution.runner.takeAnswer.bind(execution.runner)] as const;
            const stopping = (): void => {
              held.stop();
              execution.close();
            };
            vi.spyOn(execution.runner, 'decide').mockImplementation((...args) => { stopping(); return spied[0](...args); });
            vi.spyOn(execution.runner, 'takeAnswer').mockImplementation((...args) => { stopping(); return spied[1](...args); });
            await clock.advance(5000);
            expect(heldState(id)).toBe('sending');
            await restartHub();
            heldAnswers();
            if (order === 'the recovery first') await execution.recover();
            held.start();
            const sent = clock.advance(0);
            if (order === 'the held answer first') await execution.recover();
            await sent;
            await stepsUntil(() => heldState(id) === 'sent', 'the answer to be sent');
          };

          await restartWhileSending(hold({ action: 'approve' }));
          const asked = await toQuestion(run);
          expect(sessionTotal()).toBe(2);
          expect(deliveries(fixture, asked.commandId!)).toBe(1);
          await restartWhileSending(hold({ action: 'answer', text: `hold:${flag('second')}` }));
          await begunOnAnswer(asked);
          expect(deliveries(fixture, rowOf('implement')!.commandId!)).toBe(1);
          expect(sessionTotal()).toBe(2);
          report(rowOf('implement')!);
          release('second');
          await stepsUntil(() => runStatus(run) === 'review', 'the run to end');
        },
      );
    });

    it('recovers both running branches without handing either message over twice', async () => {
      await start();
      const run = makeRun([step('a'), step('b', ['a']), step('c', ['a']), step('d', ['b', 'c'])],
        { a: `hold:${flag('a')}`, b: `hold:${flag('b')}`, c: `hold:${flag('c')}`, d: `hold:${flag('d')}` });
      await execution.runner.begin(run);
      const a = await handedOver('a');
      report(a);
      release('a');
      const b = await handedOver('b');
      const c = await handedOver('c');
      await restartHub();
      await recover();
      expect(rowOf('b')).toMatchObject({ state: 'running', commandId: b.commandId, askedAgain: 0 });
      expect(rowOf('c')).toMatchObject({ state: 'running', commandId: c.commandId, askedAgain: 0 });
      expect(deliveries(fixture, b.commandId!)).toBe(1);
      expect(deliveries(fixture, c.commandId!)).toBe(1);
      report(rowOf('b')!);
      report(rowOf('c')!);
      release('b');
      release('c');
      await handedOver('d');
    });

    it('resumes C after a restart when its conversation had not been assigned', async () => {
      await start();
      const run = makeRun([
        step('a'),
        step('b', ['a']),
        step('c', ['a']),
        step('d', ['b', 'c']),
      ],
        { a: `hold:${flag('a')}`, b: `hold:${flag('b')}`, c: `hold:${flag('c')}`, d: `hold:${flag('d')}` });
      const originalCreate = harness.sessions.service.create.bind(harness.sessions.service);
      let cCreateStarted!: () => void;
      let rejectCCreate!: (reason: Error) => void;
      const cCreate = new Promise<void>((resolve) => { cCreateStarted = resolve; });
      harness.sessions.service.create = async (input) => {
        if (input.step?.title.toLowerCase().startsWith('c')) {
          cCreateStarted();
          return new Promise((_, reject) => { rejectCCreate = reject; });
        }
        return originalCreate(input);
      };
      await execution.runner.begin(run);
      const a = await handedOver('a');
      report(a);
      release('a');
      const b = await handedOver('b');
      expect(b.sessionId).not.toBeNull();
      await cCreate;
      expect(rowOf('c')).toMatchObject({ state: 'running', sessionId: null });
      expect(deliveries(fixture, b.commandId!)).toBe(1);
      execution.close();
      rejectCCreate(new Error('hub stopped'));
      await harness.sessions.stop();
      harness.db.close();
      await start();
      await recover();
      expect(rowOf('b')).toMatchObject({ state: 'running', commandId: b.commandId, sessionId: b.sessionId, askedAgain: 0 });
      expect(deliveries(fixture, b.commandId!)).toBe(1);
      const c = await handedOver('c');
      expect(deliveries(fixture, c.commandId!)).toBe(1);
      expect(sessionTotal()).toBe(3);
      report(rowOf('b')!);
      release('b');
      report(c);
      release('c');
      const d = await handedOver('d');
      expect(deliveries(fixture, d.commandId!)).toBe(1);
      expect(rows().filter((row) => row.stepId === 'c')).toHaveLength(1);
      expect(rows().filter((row) => row.stepId === 'd')).toHaveLength(1);
    });

    it('does not send the branch that the conversation limit has left waiting when the run is stopped', async () => {
      await start({ maxChatsOf: () => 1 });
      const run = makeRun([step('a'), step('b', ['a']), step('c', ['a'])],
        { a: `hold:${flag('a')}`, b: `hold:${flag('b')}`, c: `hold:${flag('c')}` });
      await execution.runner.begin(run);
      const a = await handedOver('a');
      report(a);
      release('a');
      // Both ask for the only place, which the first step has until its conversation is ended: either may get it.
      const given = (id: string) => rowOf(id)?.commandId != null && deliveries(fixture, rowOf(id)!.commandId!) === 1;
      await stepsUntil(() => given('b') || given('c'), 'one of the branches to be given the place', HANDED_OVER_MS);
      const [first, second] = given('b') ? ['b', 'c'] : ['c', 'b'];
      const going = await handedOver(first);
      await stepsUntil(() => rowOf(second)?.reason === 'waiting_for_place', 'the other branch to wait for a place');
      const waiting = rowOf(second)!;
      await execution.runner.stop(run);
      expect(rowOf(second)?.state).toBe('cancelled');
      expect(deliveries(fixture, going.commandId!)).toBe(1);
      expect(waiting.commandId).not.toBeNull();
      expect(deliveries(fixture, waiting.commandId!)).toBe(0);
    });

    it('does not send it either when a place is being looked for in the moment the run is stopped', async () => {
      let places: number | null = 1;
      await start({ maxChatsOf: () => places });
      const run = makeRun([step('a'), step('b', ['a']), step('c', ['a'])],
        { a: `hold:${flag('a')}`, b: `hold:${flag('b')}`, c: `hold:${flag('c')}` });
      await execution.runner.begin(run);
      report(await handedOver('a'));
      release('a');
      const given = (id: string) => rowOf(id)?.commandId != null && deliveries(fixture, rowOf(id)!.commandId!) === 1;
      await stepsUntil(() => given('b') || given('c'), 'one of the branches to be given the place', HANDED_OVER_MS);
      const second = given('b') ? 'c' : 'b';
      await stepsUntil(() => rowOf(second)?.reason === 'waiting_for_place', 'the other branch to wait for a place');
      const waiting = rowOf(second)!;
      const { reserve } = RunnerSlots.prototype;
      let looking = false;
      let goOn!: () => void;
      const gate = new Promise<void>((resolve) => { goOn = resolve; });
      vi.spyOn(RunnerSlots.prototype, 'reserve').mockImplementation(async function (this: RunnerSlots, id) {
        if (id === waiting.sessionId) { looking = true; await gate; }
        return reserve.call(this, id);
      });
      await stepsUntil(() => looking, 'the waiting branch to look for a place');
      const stopped = execution.runner.stop(run);
      await stepsUntil(() => rowOf(second)?.state === 'cancelled', 'the run to be stopped');
      places = null;
      goOn();
      await stopped;
      expect(deliveries(fixture, waiting.commandId!)).toBe(0);
      expect(harness.sessions.service.turnOfCommand(waiting.commandId!)).toBeNull();
    });

    it('watches a turn that is still going, and takes a report made before the steps are taken up', async () => {
      await start();
      const run = makeRun([step('a')], { a: `hold:${flag('a')}` });
      await execution.runner.begin(run);
      const a = await handedOver('a');
      expect(commandText(a.id)).toBeNull();
      await restartHub();
      report(a);
      await recover();
      release('a');
      await stateIs('a', 'done');
      expect(deliveries(fixture, a.commandId!)).toBe(1);
      expect(rowOf('a')).toMatchObject({ commandId: a.commandId, askedAgain: 0 });
      expect(runStatus(run)).toBe('review');
    });

    it('goes on with the route of an answer reported before the hub stopped, without asking again', async () => {
      await start();
      const run = makeRun(routes(), { size: `hold:${flag('size')}`, small: `hold:${flag('small')}`, large: `hold:${flag('large')}` });
      await execution.runner.begin(run);
      const size = await handedOver('size');
      report(size, { choice: 'large' });
      execution.close();
      release('size');
      await stepsUntil(() => harness.sessions.service.progress(size.sessionId!, size.commandId!).turn?.state === 'completed', 'the turn to end');
      await restartHub();
      await recover();
      const large = await handedOver('large');
      expect(rowOf('size')!.state).toBe('done');
      expect(deliveries(fixture, large.commandId!)).toBe(1);
      expect(rows()).toHaveLength(2);
      expect(sessionTotal()).toBe(2);
    });

    it('uses a report made before the hub stopped', async () => {
      await start();
      const run = makeRun([step('a'), step('b', ['a'])], { a: `hold:${flag('a')}`, b: `hold:${flag('b')}` });
      await execution.runner.begin(run);
      const a = await handedOver('a');
      report(a);
      execution.close();
      release('a');
      await stepsUntil(() => harness.sessions.service.progress(a.sessionId!, a.commandId!).turn?.state === 'completed', 'the turn to end');
      await restartHub();
      await recover();
      const b = await handedOver('b');
      expect(rowOf('a')!.state).toBe('done');
      expect(deliveries(fixture, b.commandId!)).toBe(1);
      expect(rows()).toHaveLength(2);
    });

    it('waits for background work that a turn left behind', async () => {
      await start();
      const run = makeRun([step('a')], { a: `bg:${flag('a')}` });
      await execution.runner.begin(run);
      const a = await handedOver('a');
      await stepsUntil(() => harness.sessions.service.progress(a.sessionId!, a.commandId!).turn?.state === 'completed', 'the first turn to end');
      await restartHub();
      await recover();
      expect(rowOf('a')).toMatchObject({ state: 'running', askedAgain: 0 });
      release('a');
      await stepsUntil(() => harness.sessions.service.progress(a.sessionId!, a.commandId!).working, 'the turn of its own');
      report(a);
      release('a.done');
      await stateIs('a', 'done');
      expect(deliveries(fixture, a.commandId!)).toBe(1);
    });

    // Windows has no SIGSTOP to hold a runner with.
    it.skipIf(process.platform === 'win32')('asks nothing again while the runner cannot be reached', async () => {
      await start();
      const run = makeRun([step('a')], { a: `bg:${flag('a')}` });
      await execution.runner.begin(run);
      const a = await handedOver('a');
      await stepsUntil(() => harness.sessions.service.progress(a.sessionId!, a.commandId!).turn?.state === 'completed', 'the first turn to end');
      execution.close();
      const { pid } = runnerRecord(fixture, a.sessionId!);
      process.kill(pid, 'SIGSTOP');
      try {
        await restartHub();
        await recover();
        expect(harness.sessions.service.progress(a.sessionId!, a.commandId!).working).toBe(true);
        // Longer than the quiet that leads to asking again.
        await new Promise((resolve) => setTimeout(resolve, 900));
        expect(rowOf('a')).toMatchObject({ state: 'running', askedAgain: 0, commandId: a.commandId });
      } finally {
        process.kill(pid, 'SIGCONT');
      }
    });

    it('hands over an answer that had not reached the conversation', async () => {
      await start();
      const run = makeRun([step('a')], { a: `hold:${flag('a')}` });
      await execution.runner.begin(run);
      const a = await handedOver('a');
      report(a, { outcome: 'question', question: 'Which color?' });
      release('a');
      await stepsUntil(() => runStatus(run) === 'waiting_input', 'the question');
      const [question] = JSON.parse((harness.db.prepare('SELECT pending_questions AS q FROM runs WHERE id = ?').get(run.runId) as { q: string }).q) as
        Array<{ questionId: string }>;
      execution.close();
      // As `answer` leaves it when the hub goes away before the answer is handed over.
      harness.db.prepare('UPDATE run_steps SET answered_question_id = ?, delivering_answer = ? WHERE id = ?')
        .run(question.questionId, JSON.stringify({ question: 'Which color?', answer: `hold:${flag('second')}` }), a.id);
      harness.db.prepare("UPDATE runs SET pending_questions = NULL, status = 'running' WHERE id = ?").run(run.runId);
      await restartHub();
      await recover();
      await stepsUntil(() => rowOf('a')!.commandId !== a.commandId, 'the answer to be made');
      report(await handedOver('a'));
      release('second');
      await stateIs('a', 'done');
      expect(deliveries(fixture, rowOf('a')!.commandId!)).toBe(1);
      expect(harness.db.prepare('SELECT delivering_answer AS d FROM run_steps WHERE id = ?').get(a.id)).toEqual({ d: null });
    });

    it('does not tell of a question the run holds already', async () => {
      await start();
      const run = makeRun([step('a')], { a: `hold:${flag('a')}` });
      await execution.runner.begin(run);
      const a = await handedOver('a');
      report(a, { outcome: 'question', question: 'Which?' });
      release('a');
      await stepsUntil(() => runStatus(run) === 'waiting_input', 'the question');
      const questions = () => (harness.db.prepare('SELECT pending_questions AS q FROM runs WHERE id = ?').get(run.runId) as { q: string }).q;
      const before = questions();
      await restartHub();
      await recover();
      expect(questions()).toBe(before);
      expect(rowOf('a')).toMatchObject({ state: 'running', commandId: a.commandId });
    });

    it('keeps a permission request the run was told of, and takes it back once answered', async () => {
      await start();
      const run = makeRun([step('a')], { a: 'permit:ls' }, 'default');
      await execution.runner.begin(run);
      await stepsUntil(() => runStatus(run) === 'waiting_input', 'the request to reach the run');
      const a = rowOf('a')!;
      const questions = () => (harness.db.prepare('SELECT pending_questions AS q FROM runs WHERE id = ?').get(run.runId) as { q: string }).q;
      const before = questions();
      await restartHub();
      await recover();
      expect(questions()).toBe(before);
      const [request] = harness.sessions.service.detail(a.sessionId!).requests;
      expect(request.state).toBe('open');
      await harness.sessions.service.answer(a.sessionId!, request.id, { action: 'allow', scope: 'once' }, null);
      await stepsUntil(() => runStatus(run) !== 'waiting_input', 'the question to be taken back');
      expect(deliveries(fixture, a.commandId!)).toBe(1);
    });

    it('sends the kept message once when a place is free, to a row that was waiting for one', async () => {
      await start({ maxChatsOf: () => 1 });
      const run = makeRun([step('a', [], { profiles: ['p1', 'p2'] })], { a: `hold:${flag('a')}{{selfReview.attempt}}` });
      void execution.runner.begin(run);
      await stepsUntil(() => rows().some((row) => row.reason === 'waiting_for_place'), 'one partner to wait');
      const waiting = rows().find((row) => row.reason === 'waiting_for_place')!;
      const other = rows().find((row) => row.id !== waiting.id)!;
      await handedOver('a', other.lane);
      await restartHub({ maxChatsOf: () => 1 });
      expect(commandText(waiting.id)).toContain('step_report');
      await recover();
      report(rowOf('a', other.lane)!);
      release('a1');
      const second = await handedOver('a', waiting.lane);
      await stepsUntil(() => commandText(waiting.id) === null, 'the message to be dropped');
      expect(second.commandId).toBe(waiting.commandId);
      expect(deliveries(fixture, second.commandId!)).toBe(1);
      expect(sessionTotal()).toBe(2);
    });

    it('stops the turn of a run that was stopped just before', async () => {
      await start();
      const run = makeRun([step('a')], { a: `hold:${flag('a')}` });
      await execution.runner.begin(run);
      const a = await handedOver('a');
      execution.close();
      // As `stop` leaves it when the hub goes away before the conversation is stopped.
      harness.db.prepare("UPDATE run_steps SET state = 'cancelled' WHERE id = ?").run(a.id);
      harness.db.prepare("UPDATE runs SET status = 'failed' WHERE id = ?").run(run.runId);
      await restartHub();
      await recover();
      await stepsUntil(() => harness.sessions.service.detail(a.sessionId!).turns[0].state === 'interrupted', 'the turn to be interrupted');
      expect(deliveries(fixture, a.commandId!)).toBe(1);
    });

    it('asks a row that was given no conversation from the start, once', async () => {
      await start();
      const run = makeRun([step('a')], { a: `hold:${flag('a')}` });
      // A partner that never gets to it: the row is recorded and nothing else.
      const silent = new FakeStepRuntime();
      silent.onStart = () => new Promise<void>(() => {});
      void new StepRunner(harness.db, silent, () => undefined).begin(run);
      await stepsUntil(() => rows().length === 1, 'the row');
      await restartHub();
      await recover();
      const a = await handedOver('a');
      expect(sessionTotal()).toBe(1);
      expect(deliveries(fixture, a.commandId!)).toBe(1);
    });

    it('leaves a row to a person whose conversation was archived meanwhile', async () => {
      await start();
      const run = makeRun([step('a')], { a: `hold:${flag('a')}` });
      await execution.runner.begin(run);
      const a = await handedOver('a');
      report(a);
      execution.close();
      release('a');
      await stepsUntil(() => harness.sessions.service.progress(a.sessionId!, a.commandId!).turn?.state === 'completed', 'the turn to end');
      await harness.sessions.service.archive(a.sessionId!, false);
      await restartHub();
      await recover();
      await stateIs('a', 'confirm');
      expect(rowOf('a')!.reason).toBe('conversation_archived');
    });

    // As the hub writes it down: on Windows the temp folder has a short name too, which git does not list.
    const plannedWorktree = (run: RunRef): string => path.join(fs.realpathSync.native(fixture.project), '.worktrees', `g2-${run.taskId}`);
    const recordedPath = (run: RunRef): string | null =>
      (harness.db.prepare('SELECT worktree_path AS p FROM runs WHERE id = ?').get(run.runId) as { p: string | null }).p;

    /** As the hub leaves a run when it stops between writing down where the worktree goes and writing down that it is made. */
    const writeClaim = (run: RunRef, branch = 'task/steps'): void => {
      harness.db.prepare('UPDATE runs SET worktree_path = ?, worktree_planned_branch = ? WHERE id = ?').run(plannedWorktree(run), branch, run.runId);
    };
    const madeBranch = (run: RunRef): string | null =>
      (harness.db.prepare('SELECT worktree_branch AS b FROM runs WHERE id = ?').get(run.runId) as { b: string | null }).b;
    const branchOf = (dir: string): string => execFileSync('git', ['-C', dir, 'branch', '--show-current'], { encoding: 'utf8' }).trim();
    const uncommitted = (run: RunRef): string => path.join(plannedWorktree(run), 'not-committed.txt');

    async function claimedRun(workBranch?: string): Promise<RunRef> {
      await start();
      return makeRun([step('a')], { a: `hold:${flag('a')}` }, 'bypassPermissions', workBranch);
    }

    it('makes the worktree when nothing is at the place written down', async () => {
      const run = await claimedRun();
      writeClaim(run);
      await execution.runner.begin(run);
      await handedOver('a');
      expect(branchOf(plannedWorktree(run))).toBe('task/steps');
      expect(madeBranch(run)).toBe('task/steps');
    });

    it('makes it on the branch name written down with the place', async () => {
      const run = await claimedRun('');
      const branch = `task/g2-${run.taskId}-written-before`;
      writeClaim(run, branch);
      await execution.runner.begin(run);
      await handedOver('a');
      expect(branchOf(plannedWorktree(run))).toBe(branch);
    });

    it('goes on in the worktree a stop left unrecorded, with what was not committed in it', async () => {
      const run = await claimedRun();
      git('worktree', 'add', '-b', 'task/steps', plannedWorktree(run), 'main');
      fs.writeFileSync(uncommitted(run), 'kept');
      writeClaim(run);
      await execution.runner.begin(run);
      await handedOver('a');
      expect(fs.readFileSync(uncommitted(run), 'utf8')).toBe('kept');
      expect(madeBranch(run)).toBe('task/steps');
    });

    it('makes again a worktree git was still making, which holds no file', async () => {
      const run = await claimedRun();
      // What is there when git is cut off before it checks anything out: registered, locked, and only its own pointer.
      git('worktree', 'add', '--no-checkout', '--lock', '-b', 'task/steps', plannedWorktree(run), 'main');
      writeClaim(run);
      await execution.runner.begin(run);
      await handedOver('a');
      expect(madeBranch(run)).toBe('task/steps');
    });

    it('does not remove a repository put where the worktree was being made, though it holds nothing but its .git', async () => {
      const run = await claimedRun();
      const place = plannedWorktree(run);
      git('worktree', 'add', '--no-checkout', '--lock', '-b', 'task/steps', place, 'main');
      fs.rmSync(place, { recursive: true });
      execFileSync('git', ['init', '-q', '-b', 'task/steps', place]);
      writeClaim(run);
      await execution.runner.begin(run);
      expect(rowOf('a')!.state).toBe('confirm');
      expect(fs.existsSync(path.join(place, '.git', 'HEAD'))).toBe(true);
    });

    it.each([
      ['a worktree on another branch, made there meanwhile', (dir: string) => git('worktree', 'add', '-b', 'someone-else', dir, 'main')],
      ['a repository of its own', (dir: string) => execFileSync('git', ['init', '-q', '-b', 'task/steps', dir])],
      ['a folder git does not know', (dir: string) => fs.mkdirSync(dir, { recursive: true })],
      ['a worktree git was still making, with a file in it',
        (dir: string) => git('worktree', 'add', '--no-checkout', '--lock', '-b', 'task/steps', dir, 'main')],
    ])('leaves alone %s, and puts the row to a person', async (_name, make) => {
      const run = await claimedRun();
      make(plannedWorktree(run));
      fs.writeFileSync(uncommitted(run), 'kept');
      writeClaim(run);
      await execution.runner.begin(run);
      expect(rowOf('a')!.state).toBe('confirm');
      expect(rowOf('a')!.reason).toContain('start_failed: worktree_not_taken: ');
      expect(fs.readFileSync(uncommitted(run), 'utf8')).toBe('kept');
      // Not called this run's any more: nothing that clears up the run removes it.
      expect(recordedPath(run)).toBeNull();
    });

    it('drops the wait for a place from a row whose message the conversation has', async () => {
      await start();
      const run = makeRun([step('a')], { a: `hold:${flag('a')}` });
      await execution.runner.begin(run);
      const a = await handedOver('a');
      execution.close();
      // As a hub leaves it that stops between the conversation taking the message and the wait being cleared.
      harness.db.prepare("UPDATE run_steps SET reason = 'waiting_for_place', command_text = 'x' WHERE id = ?").run(a.id);
      await restartHub();
      await recover();
      await stepsUntil(() => rowOf('a')!.reason === null, 'the wait to be over');
      expect(commandText(a.id)).toBeNull();
      expect(deliveries(fixture, a.commandId!)).toBe(1);
    });

    it('does not take a folder that was there before anything was written down', async () => {
      await start();
      const run = makeRun([step('a')], { a: `hold:${flag('a')}` });
      git('worktree', 'add', '-b', 'someone-else', plannedWorktree(run), 'main');
      await execution.runner.begin(run);
      expect(rowOf('a')!.state).toBe('confirm');
      expect(rowOf('a')!.reason).toContain('is not recorded as the worktree');
      expect(recordedPath(run)).toBeNull();
      expect(fs.existsSync(plannedWorktree(run))).toBe(true);
    });

    it('lets go of the place when nothing could be made there', async () => {
      await start();
      const run = makeRun([step('a')], { a: `hold:${flag('a')}` });
      // The branch the run is to work from is gone.
      git('branch', '-m', 'main', 'renamed');
      await execution.runner.begin(run);
      expect(rowOf('a')!.state).toBe('confirm');
      expect(recordedPath(run)).toBeNull();
    });
  });
});
