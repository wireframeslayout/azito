import { randomBytes, randomUUID } from 'crypto';
import type { SqliteDatabase } from '../../../../shared/db/Database';
import type { RunRef } from '../../../runs/Run';
import type { ITaskRepository } from '../../../tasks/Task';
import type { StepRuntime, StepStart } from '../StepRuntime';
import { SqliteStepsRunStore } from '../SqliteStepsRunStore';
import type { ConversationSettings, StepConversations } from './StepConversations';
import type { StepEndWatcher } from './StepEndWatcher';
import { answerMessage, stepPrompt, unknownVariables } from './stepPrompt';
import type { StepSender } from './StepSender';
import type { PreparedWorkspace, StepWorkspace } from './StepWorkspace';
import type { SqliteStepSessionRepository } from './SqliteStepSessionRepository';

export interface SessionStepRuntimeDeps {
  db: SqliteDatabase;
  conversations: StepConversations;
  rows: SqliteStepSessionRepository;
  sender: StepSender;
  watcher: StepEndWatcher;
  workspace: Pick<StepWorkspace, 'prepare'>;
  taskRepo: Pick<ITaskRepository, 'findById'>;
  /** How long a cancel waits for a conversation to stop. */
  stopMs: number;
}

/** What this build cannot carry out is refused before anything is made. */
function assertSupported(step: StepStart): void {
  const { profile, target } = step;
  if (profile.harness !== 'claude') throw new Error(`harness_unsupported: ${profile.harness} cannot carry out a step yet`);
  if (target.server.type !== 'local' || target.server.isolationIntent) {
    throw new Error('server_unsupported: steps run on the hub\'s own server only');
  }
  // A conversation takes no extra arguments: dropping them would start something else than the profile says.
  if (profile.extraArgs.length > 0) throw new Error(`extra_args_unsupported: the profile "${profile.name}" has extra arguments`);
  const unknown = unknownVariables(step);
  if (unknown.length > 0) throw new Error(`unknown_variables: ${unknown.join(', ')}`);
}

/** Carries the steps out as headless Claude Code conversations. */
export class SessionStepRuntime implements StepRuntime {
  private store: SqliteStepsRunStore;
  /** Kept here too: a row may be gone with its task while its conversation still works. */
  private sessions = new Map<number, number>();

  constructor(private deps: SessionStepRuntimeDeps) {
    this.store = new SqliteStepsRunStore(deps.db);
  }

  async start(step: StepStart): Promise<void> {
    assertSupported(step);
    const run = { taskId: step.taskId, runId: step.runId };
    const workspace = await this.deps.workspace.prepare(step);
    const sessionId = await this.conversationFor(step, run, workspace);
    const commandId = randomUUID();
    const code = randomBytes(4).toString('hex');
    if (!this.deps.rows.assign(run, step.stepRowId, sessionId, commandId, code)) return;
    this.sessions.set(step.stepRowId, sessionId);
    await this.deps.sender.send({ run, rowId: step.stepRowId, sessionId, commandId, text: stepPrompt(step, workspace, code) });
    this.deps.watcher.watch(step.stepRowId, sessionId);
  }

  async answer(stepRowId: number, questionId: string, answer: string): Promise<void> {
    const row = this.deps.rows.get(stepRowId);
    if (!row || row.sessionId === null || row.report?.questionId !== questionId) {
      throw new Error('no_question: the step has no such question in a conversation');
    }
    const commandId = randomUUID();
    const text = answerMessage(row.report.question!, answer, row.reportCode!);
    if (!this.deps.rows.nextCommand(row.run, stepRowId, commandId, false)) return;
    await this.deps.sender.send({ run: row.run, rowId: stepRowId, sessionId: row.sessionId, commandId, text });
    this.deps.watcher.watch(stepRowId, row.sessionId);
  }

  async cancel(stepRowId: number): Promise<void> {
    this.deps.sender.abort(stepRowId);
    this.deps.watcher.forget(stepRowId);
    const sessionId = this.sessions.get(stepRowId) ?? this.deps.rows.get(stepRowId)?.sessionId ?? null;
    if (sessionId === null) return;
    // A conversation another row has gone on with is that row's now.
    const other = this.deps.rows.running(sessionId);
    if (other && other.id !== stepRowId) return;
    await this.stopWithin(sessionId);
  }

  private async stopWithin(sessionId: number): Promise<void> {
    let timer: NodeJS.Timeout | undefined;
    const timedOut = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error('stop_timeout: the conversation did not stop in time')), this.deps.stopMs);
    });
    try {
      await Promise.race([this.deps.conversations.stop(sessionId), timedOut]);
    } finally {
      clearTimeout(timer);
    }
  }

  private async conversationFor(step: StepStart, run: RunRef, workspace: PreparedWorkspace): Promise<number> {
    const settings: ConversationSettings = {
      model: step.profile.model, effort: step.profile.effort, permissionMode: step.profile.permissionMode,
    };
    const previous = step.conversation === 'run' ? this.previousSession(step, run) : null;
    if (previous !== null) {
      if (this.deps.conversations.usable(previous)) {
        await this.deps.conversations.adjust(previous, settings);
        return previous;
      }
      this.deps.rows.setNote(run, step.stepRowId, `new_conversation: conversation ${previous} can take no message`);
    }
    const task = this.deps.taskRepo.findById(step.taskId);
    if (!task) throw new Error(`Task ${step.taskId} is gone`);
    const { sessionId } = await this.deps.conversations.create({
      ...settings,
      taskId: step.taskId,
      projectId: task.projectId,
      serverName: workspace.server.name,
      cwd: workspace.cwd,
      title: `${step.label}: ${step.target.task.title}`,
    });
    return sessionId;
  }

  private previousSession(step: StepStart, run: RunRef): number | null {
    const sameConversation = this.store.snapshot(run)!.steps.filter((s) => s.conversation === 'run').map((s) => s.id);
    return this.deps.rows.previousSession(run, sameConversation, step.stepRowId);
  }
}
