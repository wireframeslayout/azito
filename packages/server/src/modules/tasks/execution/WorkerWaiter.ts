import { muxKindOfPaneHandle, type MuxDriverKind, type PaneHandle } from '@azito/shared';
import type { RunRef } from '../../runs/Run';
import { taskResourceName } from '../../../shared/resourceNames';
import type { IMuxClient } from '../../tmux/IMuxClient';
import type { MuxDriverRegistry } from '../../tmux/MuxDriverRegistry';
import type { ServerConfig } from '../../servers/Server';
import type { TransportFactory } from '../../servers/transport/TransportFactory';
import type { PaneClassifier, PaneClassification } from '../../llm/PaneClassifier';
import type { IContentExtractor } from '../../llm/ContentExtractor';
import type { IPaneStream, IPaneStreamFactory, PaneStreamGapEvent } from '../../tmux/PaneStream';
import type { LogType } from '../ExecutionLog';
import type { WorkerInputService } from './WorkerInputService';
import { removeCompletionSignalBlock, extractPlanMarkdown } from './PromptExpander';
import type { TaskTempServer } from '../../../shared/os/taskTempFiles';
import { FileOpsError } from '../../../shared/fs/fileOps';

export type AppendLogFn = (run: RunRef, unitId: number, type: LogType, content: unknown) => void;

export interface WaitResult {
  output: string;
  classification: PaneClassification;
}

/**
 * Seconds since last tmux window activity below which a worker pane is
 * considered actively running. Shared with AgentActivityMonitor
 * (modules/operations) so both use the same notion of "active".
 */
export const ACTIVITY_THRESHOLD_SEC = 30;

/** The largest output file the worker's result is read from. */
const PHASE_OUTPUT_MAX_BYTES = 10 * 1024 * 1024;

const CONFIRMATION_PATTERNS = [
  /\(y\/n\)/i,
  /\[y\/N\]/i,
  /\[Y\/n\]/i,
  /\(yes\/no\)/i,
  /Do you want to proceed/i,
  /Are you sure/i,
  /Press Enter to continue/i,
  /Continue\?/i,
  /Proceed\?/i,
  /\? \(Y\)es/i,
  /accept\?/i,
];

/** misao has no scrollback, so prefer the accumulated line-stream output; tmux keeps its scrollback capture. */
export function choosePlanExtractionSource(kind: MuxDriverKind, paneText: string, pipeOutput: string): string {
  return kind === 'misao' ? pipeOutput || paneText : paneText || pipeOutput;
}

/**
 * Manages the pane/signal stream lifecycle around a worker invocation:
 * starting pipe-pane capture, waiting for completion/question/stop markers
 * (with idle/heartbeat/auto-confirm handling), and reading back the phase
 * output file and plan content the worker produced.
 */
export class WorkerWaiter {
  /** Streams that reported 'stream_failed' (possibly before waitForWorker started listening). */
  private streamFailures = new WeakMap<IPaneStream, Error>();

  constructor(
    private muxDriverRegistry: MuxDriverRegistry,
    private transportFactory: TransportFactory,
    private paneClassifier: PaneClassifier,
    private contentExtractor: IContentExtractor,
    private paneStreamFactory: IPaneStreamFactory,
    private appendLog: AppendLogFn,
    private touchTask: (run: RunRef) => void,
    private workerInput: WorkerInputService,
  ) {}

  private resolveDriver(server: ServerConfig): IMuxClient {
    return this.muxDriverRegistry.resolve(server);
  }

  startPaneStream(
    server: ServerConfig,
    tempServer: TaskTempServer,
    handle: PaneHandle,
    run: RunRef,
    unitId: number,
  ): IPaneStream | null {
    const { taskId } = run;
    const paneId = `${taskResourceName(taskId)}-${Date.now()}`;
    const paneStream = this.paneStreamFactory.create(paneId, server, tempServer, handle);
    // Attached before start(): a subscribe failure is reported right away, before waitForWorker runs.
    paneStream.on('gap', ({ reason }: PaneStreamGapEvent) => {
      this.appendLog(run, unitId, 'command', { type: 'pane_stream_gap', reason });
    });
    paneStream.on('subscription_error', (err: Error) => {
      this.appendLog(run, unitId, 'command', { type: 'pane_stream_subscription_error', message: err.message });
    });
    this.watchStreamFailure(paneStream, run, unitId);
    paneStream.start();
    const filePath = paneStream.getFilePath();
    if (filePath) {
      const driver = this.resolveDriver(server);
      driver.startOutputStream(server, handle, filePath).catch((err) => {
        this.appendLog(run, unitId, 'command', { type: 'pipe_pane_error', message: (err as Error).message });
      });
    }
    return paneStream;
  }

  /** The failure a stream reported ('stream_failed'), if any. */
  streamFailure(stream: IPaneStream): Error | null {
    return this.streamFailures.get(stream) ?? null;
  }

  /** Subscribed before start(): a stream that can never work must fail its own task, not surface as an unhandled event. */
  private watchStreamFailure(stream: IPaneStream, run: RunRef, unitId: number): void {
    stream.on('stream_failed', (err: Error) => {
      this.streamFailures.set(stream, err);
      this.appendLog(run, unitId, 'command', { type: 'pane_stream_failed', message: err.message });
    });
  }

  startSignalStream(
    server: ServerConfig,
    tempServer: TaskTempServer,
    run: RunRef,
    unitId: number,
    doneMarker: string,
    questionsMarker: string,
  ): IPaneStream {
    const { taskId } = run;
    const stream = this.paneStreamFactory.create(`${taskResourceName(taskId)}-sig`, server, tempServer);
    this.watchStreamFailure(stream, run, unitId);
    stream.start();
    stream.setMarkers(doneMarker, questionsMarker);
    stream.enableMarkerDetection();
    return stream;
  }

  /**
   * The worker's output file, read (and then removed) through the host's file operations. null = the worker wrote nothing:
   * the file is not there, or it is empty. A file that is there but cannot be read (permission, too large, an unreachable
   * agent) is thrown, not reported as "no output".
   */
  /** The output as it is now, leaving the file on the host: null when there is none or it is empty. */
  async peekPhaseOutputFile(server: ServerConfig, outputFilePath: string): Promise<string | null> {
    return (await this.loadPhaseOutput(server, outputFilePath)) || null;
  }

  private async loadPhaseOutput(server: ServerConfig, outputFilePath: string): Promise<string | null> {
    try {
      const files = this.transportFactory.getFileOps(server);
      return (await files.read(outputFilePath, { maxBytes: PHASE_OUTPUT_MAX_BYTES })).data.toString('utf-8').trim();
    } catch (err) {
      if (err instanceof FileOpsError && err.code === 'NOT_FOUND') return null;
      throw err;
    }
  }

  async readPhaseOutputFile(
    server: ServerConfig,
    outputFilePath: string,
  ): Promise<string | null> {
    const content = await this.loadPhaseOutput(server, outputFilePath);
    if (content === null) return null;
    const files = this.transportFactory.getFileOps(server);
    // The content is already in hand, so a failed removal does not fail the phase; it is logged, as the file stays on the host
    // (TaskCleanupService removes a task's temp files for a local server only).
    await files.remove(outputFilePath).catch((err: unknown) => {
      console.warn(`[WorkerWaiter] could not remove the phase output file ${outputFilePath} on server "${server.name}"`, err);
    });
    return content.length > 0 ? content : null;
  }

  async capturePaneText(
    server: ServerConfig,
    handle: PaneHandle,
  ): Promise<string> {
    try {
      const driver = this.resolveDriver(server);
      const result = await driver.captureScreen(server, handle, -3000);
      return result.stdout;
    } catch {
      return '';
    }
  }

  async extractPlanWithFallback(
    server: ServerConfig,
    handle: PaneHandle,
    pipeOutput: string,
  ): Promise<string | null> {
    const kind = muxKindOfPaneHandle(handle);
    const cleanedPipeOutput = removeCompletionSignalBlock(pipeOutput);
    let paneText = '';
    if (kind !== 'misao') {
      const rawPaneText = await this.capturePaneText(server, handle);
      paneText = rawPaneText ? removeCompletionSignalBlock(rawPaneText) : '';
    }
    const source = choosePlanExtractionSource(kind, paneText, cleanedPipeOutput);
    if (source) {
      try {
        const { planMarkdown } = await this.contentExtractor.extractPlan(source);
        if (planMarkdown) return planMarkdown;
      } catch { /* fall through to programmatic */ }
    }
    return extractPlanMarkdown(source);
  }

  async waitForWorker(
    server: ServerConfig,
    handle: PaneHandle,
    run: RunRef,
    unitId: number,
    signal: AbortSignal,
    paneStream: IPaneStream,
    doneMarker?: string,
    signalStream?: IPaneStream,
    completionProbe?: () => Promise<boolean>,
    supervisorTarget?: string,
    options?: { stillWorkingLimit?: number; activitySource?: { isWorking(): boolean } },
  ): Promise<WaitResult> {
    const MAX_IDLE = 300_000;
    const { taskId } = run;
    const IDLE_TIMEOUT = 120_000;
    const HEARTBEAT_INTERVAL = 10_000;
    const MARKER_ENABLE_DELAY = 3_000;
    const MAX_PHASE_DURATION = 30 * 60_000;
    const MAX_PHASE_DURATION_EXTENDED = 60 * 60_000;
    const MAX_CONSECUTIVE_STILL_WORKING = options?.stillWorkingLimit ?? 5;
    const QUIESCENCE_MS = 2_000;
    const QUIESCENCE_MAX_WAIT_MS = 45_000;

    this.appendLog(run, unitId, 'command', {
      type: 'wait_start_pipe',
      filePath: paneStream.getFilePath(),
      ...(signalStream ? { signalFilePath: signalStream.getFilePath() } : {}),
    });

    return new Promise<WaitResult>((resolve) => {
      let resolved = false;
      let lastDataTime = Date.now();
      let lastPaneDataTime = Date.now();
      let lastClassifyTime = 0;
      let consecutiveStillWorking = 0;
      let heartbeatTimer: ReturnType<typeof setInterval> | null = null;
      let timeoutTimer: ReturnType<typeof setTimeout> | null = null;
      let autoConfirmTimer: ReturnType<typeof setInterval> | null = null;
      let phaseMaxTimer: ReturnType<typeof setTimeout> | null = null;
      let quiescenceTimer: ReturnType<typeof setInterval> | null = null;

      const phaseStartTime = Date.now();

      let enableTimer: ReturnType<typeof setTimeout> | null = null;
      if (!signalStream) {
        enableTimer = setTimeout(() => {
          if (!resolved) {
            paneStream.enableMarkerDetection();
            this.appendLog(run, unitId, 'command', { type: 'pipe_markers_enabled', lineCount: paneStream.getBuffer().split('\n').length });
          }
        }, MARKER_ENABLE_DELAY);
      }

      const cleanup = () => {
        if (enableTimer) clearTimeout(enableTimer);
        if (heartbeatTimer) clearInterval(heartbeatTimer);
        if (timeoutTimer) clearTimeout(timeoutTimer);
        if (autoConfirmTimer) clearInterval(autoConfirmTimer);
        if (phaseMaxTimer) clearTimeout(phaseMaxTimer);
        if (quiescenceTimer) clearInterval(quiescenceTimer);
        if (paneStream.getFilePath()) {
          try { this.resolveDriver(server).stopOutputStream(server, handle).catch(() => {}); } catch {}
        }
        paneStream.stop();
        if (signalStream) signalStream.stop();
      };

      const finish = (result: WaitResult) => {
        if (resolved) return;
        resolved = true;
        cleanup();
        resolve(result);
      };

      // Before giving up as stopped, check the completion probe (e.g. push/PR
      // already exist on the remote) — the worker may have finished without
      // the signal being captured
      const finishStoppedOrVerified = () => {
        if (!completionProbe) {
          finish({ output: paneStream.getBuffer(), classification: { status: 'stopped' } });
          return;
        }
        completionProbe().then((verified) => {
          if (resolved) return;
          if (verified) {
            this.appendLog(run, unitId, 'command', { type: 'completion_probe_verified' });
            finish({ output: paneStream.getBuffer(), classification: { status: 'phase_complete' } });
          } else {
            finish({ output: paneStream.getBuffer(), classification: { status: 'stopped' } });
          }
        }).catch(() => {
          finish({ output: paneStream.getBuffer(), classification: { status: 'stopped' } });
        });
      };

      // Wait for pane output to quiesce before finishing (used when signalStream is present)
      const finishAfterQuiescence = (makeResult: () => WaitResult) => {
        if (resolved) return;
        // Avoid starting multiple quiescence waits
        if (quiescenceTimer !== null) return;
        const quiescenceStart = Date.now();
        this.appendLog(run, unitId, 'command', { type: 'quiescence_wait_start' });
        quiescenceTimer = setInterval(() => {
          if (resolved) {
            if (quiescenceTimer) clearInterval(quiescenceTimer);
            quiescenceTimer = null;
            return;
          }
          const now = Date.now();
          const paneIdle = now - lastPaneDataTime;
          const elapsed = now - quiescenceStart;
          if (paneIdle >= QUIESCENCE_MS || elapsed >= QUIESCENCE_MAX_WAIT_MS) {
            if (quiescenceTimer) clearInterval(quiescenceTimer);
            quiescenceTimer = null;
            this.appendLog(run, unitId, 'command', { type: 'quiescence_wait_done', paneIdle, elapsed });
            finish(makeResult());
          }
        }, 500);
      };

      // A stream that can never deliver (e.g. the agent is too old) ends this wait as a stopped worker, which fails only this task.
      const onStreamFailed = (err: Error) => {
        this.appendLog(run, unitId, 'command', { type: 'wait_stream_failed', message: err.message });
        finish({ output: paneStream.getBuffer(), classification: { status: 'stopped', reason: err.message } });
      };
      for (const stream of signalStream ? [paneStream, signalStream] : [paneStream]) {
        const earlier = this.streamFailures.get(stream);
        // Deferred so the timers created below exist (and are cleared by finish's cleanup) when this ends the wait.
        if (earlier) { setImmediate(() => onStreamFailed(earlier)); break; }
        stream.on('stream_failed', onStreamFailed);
      }

      const markerSource = signalStream ?? paneStream;
      markerSource.on('marker', (type: string, raw: string) => {
        if (type === 'phase_complete') {
          this.appendLog(run, unitId, 'command', { type: 'pipe_marker', marker: 'phase_complete' });
          if (signalStream) {
            finishAfterQuiescence(() => ({ output: paneStream.getBuffer(), classification: { status: 'phase_complete' } }));
          } else {
            finish({ output: paneStream.getBuffer(), classification: { status: 'phase_complete' } });
          }
        } else if (type === 'questions_json') {
          this.appendLog(run, unitId, 'command', { type: 'pipe_marker', marker: 'questions_json' });
          // Parse the questions from raw at marker-receive time (signal file is stable)
          let classification: PaneClassification;
          try {
            const questions = JSON.parse(raw);
            classification = { status: 'question', questions };
          } catch {
            classification = { status: 'question' };
          }
          if (signalStream) {
            finishAfterQuiescence(() => ({ output: paneStream.getBuffer(), classification }));
          } else {
            finish({ output: paneStream.getBuffer(), classification });
          }
        }
      });

      paneStream.on('data', () => {
        lastDataTime = Date.now();
        lastPaneDataTime = Date.now();
        consecutiveStillWorking = 0;
      });

      if (signalStream) {
        signalStream.on('data', () => {
          lastDataTime = Date.now();
        });
      }

      autoConfirmTimer = setInterval(async () => {
        if (resolved) return;
        const buf = paneStream.getBuffer();
        const lastLines = buf.split('\n').slice(-5).join('\n');
        const needsConfirmation = CONFIRMATION_PATTERNS.some((p) => p.test(lastLines));
        if (needsConfirmation) {
          this.appendLog(run, unitId, 'command', { type: 'auto_approve', detected: lastLines.trim().split('\n').pop() });
          try { await this.workerInput.sendKeys(server, handle, ['y', 'Enter'], { run, unitId }, supervisorTarget); } catch {}
        }
      }, 3000);

      let phaseDeadline = phaseStartTime + MAX_PHASE_DURATION;

      heartbeatTimer = setInterval(async () => {
        if (resolved) return;
        try { this.touchTask(run); } catch {}

        let activity: number | null = null;
        const heartbeatDriver = this.resolveDriver(server);
        try {
          const paneInfo = await heartbeatDriver.refFromPaneHandle(server, handle);
          if (paneInfo) activity = await heartbeatDriver.windowActivity(server, paneInfo.ref);
        } catch { /* best effort */ }
        if (resolved) return;
        if (activity !== null) {
          const activityAgeSec = Math.floor(Date.now() / 1000) - activity;
          if (activityAgeSec < ACTIVITY_THRESHOLD_SEC) {
            lastDataTime = Date.now();
            consecutiveStillWorking = 0;
            const extendedDeadline = Date.now() + MAX_IDLE;
            if (extendedDeadline > phaseDeadline && extendedDeadline - phaseStartTime <= MAX_PHASE_DURATION_EXTENDED) {
              phaseDeadline = extendedDeadline;
              this.appendLog(run, unitId, 'command', {
                type: 'activity_extend',
                activityAgeSec,
                elapsedMs: Date.now() - phaseStartTime,
              });
            }
          }
        }

        const now = Date.now();
        if (now - lastDataTime > IDLE_TIMEOUT && now - lastClassifyTime > IDLE_TIMEOUT) {
          lastClassifyTime = now;
          this.appendLog(run, unitId, 'command', { type: 'pipe_idle_timeout', idleMs: now - lastDataTime });
          this.resolveDriver(server).captureScreen(server, handle, -200).then(async (result) => {
            if (resolved) return;
            const bl = { phaseComplete: 0, question: 0 };
            const classification = await this.paneClassifier.classify(result.stdout, bl, doneMarker);
            this.appendLog(run, unitId, 'command', { type: 'pipe_idle_classified', status: classification.status });
            if (classification.status === 'still_working') {
              if (completionProbe) {
                const verified = await completionProbe();
                if (verified) {
                  this.appendLog(run, unitId, 'command', { type: 'completion_probe_verified' });
                  finish({ output: paneStream.getBuffer(), classification: { status: 'phase_complete' } });
                  return;
                }
              }
              if (options?.activitySource?.isWorking()) {
                this.appendLog(run, unitId, 'command', { type: 'still_working_suppressed_by_activity' });
                consecutiveStillWorking = 0;
                lastDataTime = Date.now();
              } else {
                consecutiveStillWorking++;
                if (consecutiveStillWorking >= MAX_CONSECUTIVE_STILL_WORKING) {
                  this.appendLog(run, unitId, 'command', { type: 'still_working_limit', count: consecutiveStillWorking });
                  finishStoppedOrVerified();
                } else {
                  lastDataTime = Date.now();
                }
              }
            } else {
              const fullOutput = paneStream.getBuffer() || result.stdout;
              finish({ output: fullOutput, classification });
            }
          }).catch((err: unknown) => {
            console.warn(`[worker-wait] the idle pane of task ${taskId} could not be classified: ${err instanceof Error ? err.message : String(err)}`);
          });
        }
      }, HEARTBEAT_INTERVAL);

      const checkMaxIdle = () => {
        if (resolved) return;
        const idleMs = Date.now() - lastDataTime;
        if (idleMs >= MAX_IDLE) {
          this.appendLog(run, unitId, 'command', { type: 'pipe_timeout', idleMs });
          finishStoppedOrVerified();
        } else {
          timeoutTimer = setTimeout(checkMaxIdle, MAX_IDLE - idleMs + 1000);
        }
      };
      timeoutTimer = setTimeout(checkMaxIdle, MAX_IDLE);

      const checkPhaseMax = () => {
        if (resolved) return;
        const now = Date.now();
        if (now >= phaseDeadline) {
          const elapsedMs = now - phaseStartTime;
          this.appendLog(run, unitId, 'command', { type: 'phase_max_duration', elapsedMs });
          finishStoppedOrVerified();
        } else {
          phaseMaxTimer = setTimeout(checkPhaseMax, Math.min(phaseDeadline - now, 60_000));
        }
      };
      phaseMaxTimer = setTimeout(checkPhaseMax, MAX_PHASE_DURATION);

      const stopped = (): void => finish({ output: paneStream.getBuffer(), classification: { status: 'stopped' } });
      signal.addEventListener('abort', stopped, { once: true });
      // Stopped before the wait began: the event does not come again.
      if (signal.aborted) stopped();
    });
  }
}
