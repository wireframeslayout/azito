import { randomBytes, randomUUID } from 'crypto';
import type { SqliteDatabase } from '../../../../shared/db/Database';
import type { TreeState } from '../../../git/readTreeState';
import type { RunRef } from '../../../runs/Run';
import type { ITaskRepository } from '../../../tasks/Task';
import { laneName } from '../laneName';
import type { PushLack, PushVerdict } from '../pushVerdict';
import { decideStepRecovery } from '../recovery/decideStepRecovery';
import type { StepPartner } from '../KindStepRuntime';
import type { RestoredStep, StepRecoveryDecision, StepRecoveryFacts, StepRecoveryRow, StepRuntime, StepStart, TreeReport, PushAsked } from '../StepRuntime';
import { SqliteStepsRunStore } from '../SqliteStepsRunStore';
import type { ReadOnlyGuard } from './ReadOnlyGuard';
import type { ConversationSettings, StepConversations } from './StepConversations';
import type { StepEndWatcher } from './StepEndWatcher';
import type { PushCheck } from './PushCheck';
import { answerMessage, pushMissingMessage, stepPrompt } from './stepPrompt';
import type { StepSender } from './StepSender';
import { stopWithin } from './stopWithin';
import type { PreparedWorkspace, StepWorkspace } from './StepWorkspace';
import type { SqliteStepSessionRepository } from './SqliteStepSessionRepository';
import { unsupportedStep } from './unsupportedStep';

export interface SessionStepRuntimeDeps {
  db: SqliteDatabase;
  conversations: StepConversations;
  rows: SqliteStepSessionRepository;
  sender: StepSender;
  watcher: StepEndWatcher;
  workspace: Pick<StepWorkspace, 'prepare' | 'assertPlace'>;
  guard: Pick<ReadOnlyGuard, 'capture' | 'compare' | 'treeNow'>;
  push: Pick<PushCheck, 'check' | 'head'>;
  taskRepo: Pick<ITaskRepository, 'findById'>;
  /** How long a cancel waits for a conversation to stop. */
  stopMs: number;
}

/** What this build cannot carry out is refused before anything is made. */
function assertSupported(step: StepStart): void {
  const unsupported = unsupportedStep(step);
  if (unsupported) throw new Error(`${unsupported.code}: ${unsupported.message}`);
}

/** Carries the steps out as headless Claude Code conversations. */
export class SessionStepRuntime implements StepPartner, Pick<StepRuntime, 'treeChanges' | 'treeNow' | 'checkPush' | 'tellMissing'> {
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
    // Before anything of this step can touch it.
    if (!step.writes) await this.deps.guard.capture(run, workspace.server.name, workspace.cwd);
    const sessionId = await this.conversationFor(step, run, workspace);
    const commandId = randomUUID();
    const code = randomBytes(4).toString('hex');
    const text = stepPrompt(step, workspace, code);
    await this.deps.workspace.assertPlace(run, step.target);
    const pushBase = step.verify === 'push' ? await this.deps.push.head(workspace.server.name, workspace.cwd) : null;
    if (pushBase !== null) this.deps.rows.setPushBase(run, step.stepRowId, pushBase);
    if (!this.deps.rows.assign(run, step.stepRowId, sessionId, commandId, code, text)) return;
    this.sessions.set(step.stepRowId, sessionId);
    this.deps.watcher.expect(step.stepRowId, sessionId);
    await this.deps.sender.send({ run, rowId: step.stepRowId, sessionId, commandId, text });
    this.deps.watcher.watch(step.stepRowId, sessionId);
  }

  async answer(stepRowId: number, questionId: string, answer: string): Promise<void> {
    const row = this.deps.rows.get(stepRowId);
    if (!row || row.sessionId === null || row.report?.questionId !== questionId) {
      throw new Error('no_question: the step has no such question in a conversation');
    }
    const commandId = randomUUID();
    const text = answerMessage(row.report.question!, answer, row.reportCode!);
    await this.assertPlaceOf(row.run);
    if (!this.deps.rows.nextCommand(row.run, stepRowId, commandId, false, text)) return;
    await this.deps.sender.send({ run: row.run, rowId: stepRowId, sessionId: row.sessionId, commandId, text });
    this.deps.watcher.watch(stepRowId, row.sessionId);
  }

  checkPush(run: RunRef, calledOff: AbortSignal, asked: PushAsked): Promise<PushVerdict> {
    return this.deps.push.check(run, calledOff, asked);
  }

  async tellMissing(stepRowId: number, lacks: PushLack[]): Promise<void> {
    const row = this.deps.rows.get(stepRowId);
    if (!row || row.sessionId === null) throw new Error('conversation_gone: the step has no conversation to be told in');
    const commandId = randomUUID();
    const text = pushMissingMessage(lacks, row.reportCode!);
    await this.assertPlaceOf(row.run);
    if (!this.deps.rows.tellMissing(row.run, stepRowId, commandId, text)) return;
    this.sessions.set(stepRowId, row.sessionId);
    await this.deps.sender.send({ run: row.run, rowId: stepRowId, sessionId: row.sessionId, commandId, text });
    this.deps.watcher.watch(stepRowId, row.sessionId);
  }

  treeChanges(run: RunRef, stepRowId: number, calledOff: AbortSignal): Promise<TreeReport | null> {
    return this.deps.guard.compare(run, stepRowId, calledOff);
  }

  treeNow(run: RunRef, calledOff: AbortSignal): Promise<TreeState | null> {
    return this.deps.guard.treeNow(run, calledOff);
  }

  decideRecovery(found: StepRecoveryRow): StepRecoveryDecision {
    return decideStepRecovery({ ...found, facts: this.inspect(found.row.id) });
  }

  isBusy(stepRowId: number): boolean {
    return this.inspect(stepRowId).busy;
  }

  private inspect(stepRowId: number): StepRecoveryFacts {
    const row = this.deps.rows.get(stepRowId)!;
    const { sessionId, commandId } = row;
    const absence = sessionId === null ? null : this.deps.conversations.absence(sessionId);
    return {
      sessionId,
      commandId,
      hasText: row.commandText !== null,
      recorded: row.turnState !== null,
      toldQuestionId: row.toldQuestionId,
      reportQuestionId: row.report?.questionId ?? null,
      answer: row.deliveringAnswer === null ? null : (JSON.parse(row.deliveringAnswer) as { answer: string }).answer,
      absence,
      busy: sessionId !== null && commandId !== null && absence === null && this.atStepWork(sessionId, commandId, row.lastTurnKind),
    };
  }

  async resume(stepRowId: number, { told, requestId, answer }: RestoredStep): Promise<void> {
    const row = this.deps.rows.get(stepRowId);
    // Its message is on its way already: whoever sends it goes on from there.
    if (!row || row.state !== 'running' || this.deps.sender.isSending(stepRowId)) return;
    const sessionId = row.sessionId!;
    this.sessions.set(stepRowId, sessionId);
    this.deps.watcher.restore(stepRowId, sessionId, { told, requestId });
    if (answer) return this.answer(stepRowId, answer.questionId, answer.text);
    if (row.turnState === null) {
      await this.assertPlaceOf(row.run);
      await this.deps.sender.send({ run: row.run, rowId: stepRowId, sessionId, commandId: row.commandId!, text: row.commandText! });
    } else {
      this.deps.rows.clearRecordedText(row.run, stepRowId);
      this.deps.rows.setWaitingForPlace(row.run, stepRowId, false);
    }
    this.deps.watcher.watch(stepRowId, sessionId);
  }

  private async assertPlaceOf(run: RunRef): Promise<void> {
    const snapshot = this.store.snapshot(run);
    if (!snapshot) throw new Error('snapshot_mismatch: the run cannot be trusted');
    await this.deps.workspace.assertPlace(run, snapshot.target);
  }

  /** What a person typed into the conversation since is not the step's to stop. */
  private atStepWork(sessionId: number, commandId: string, lastTurnKind: string | null): boolean {
    if (lastTurnKind !== 'step') return false;
    const { working, background, scheduled } = this.deps.conversations.look(sessionId, commandId);
    return working || background || scheduled;
  }

  async release(stepRowId: number): Promise<void> {
    const row = this.deps.rows.get(stepRowId);
    const sessionId = this.sessions.get(stepRowId) ?? row?.sessionId ?? null;
    if (sessionId !== null) await this.deps.conversations.release(sessionId);
  }

  async letGoAtRest(stepRowId: number): Promise<boolean> {
    const row = this.deps.rows.get(stepRowId);
    const sessionId = this.sessions.get(stepRowId) ?? row?.sessionId ?? null;
    if (sessionId === null) return true;
    const absence = this.deps.conversations.absence(sessionId);
    if (absence !== null) return absence !== 'in_terminal';
    const commandId = row?.commandId ?? null;
    const atRest = (): boolean => {
      if (commandId === null) return true;
      const { working, background, scheduled, requestId } = this.deps.conversations.look(sessionId, commandId);
      return !working && !background && !scheduled && requestId === null;
    };
    if (!atRest()) return false;
    await this.deps.conversations.release(sessionId);
    // A message that came while it was being ended keeps the process.
    return atRest();
  }

  async releaseAfterStep(stepRowId: number): Promise<void> {
    const row = this.deps.rows.get(stepRowId);
    const sessionId = this.sessions.get(stepRowId) ?? row?.sessionId ?? null;
    if (!row || row.state === 'running' || row.state === 'confirm' || sessionId === null) return;
    if (this.deps.rows.running(sessionId) !== null || row.commandText !== null || row.deliveringAnswer !== null) return;
    if (row.commandId !== null) {
      const turn = this.deps.conversations.look(sessionId, row.commandId);
      if (turn.working || turn.background || turn.scheduled || turn.requestId !== null) return;
    }
    await this.deps.conversations.releaseAfterStep(sessionId);
  }

  async cancel(stepRowId: number): Promise<void> {
    this.deps.sender.abort(stepRowId);
    this.deps.watcher.forget(stepRowId);
    const sessionId = this.sessions.get(stepRowId) ?? this.deps.rows.get(stepRowId)?.sessionId ?? null;
    if (sessionId === null) return;
    // A conversation another row has gone on with is that row's now.
    const other = this.deps.rows.running(sessionId);
    if (other && other.id !== stepRowId) return;
    if (this.deps.conversations.absence(sessionId) === 'in_terminal') {
      throw new Error('in_terminal: its conversation is open in a terminal: close it there or take it back into the chat');
    }
    await stopWithin(this.deps.conversations, sessionId, this.deps.stopMs);
  }

  private async conversationFor(step: StepStart, run: RunRef, workspace: PreparedWorkspace): Promise<number> {
    const settings: ConversationSettings = {
      model: step.profile.model, effort: step.profile.effort, permissionMode: step.profile.permissionMode, writes: step.writes,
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
      title: `${laneName({ ...step, profile: step.profile.name }) ?? step.label}: ${step.target.task.title}`,
    });
    return sessionId;
  }

  /** A run has one conversation: it is gone on with also after going back gave another answer and so another route. */
  private previousSession(step: StepStart, run: RunRef): number | null {
    const sameConversation = this.store.snapshot(run)!.steps.filter((s) => (s.kind === undefined || s.kind === 'agent') && s.conversation === 'run').map((s) => s.id);
    return this.deps.rows.previousSession(run, sameConversation, step.stepRowId);
  }
}
