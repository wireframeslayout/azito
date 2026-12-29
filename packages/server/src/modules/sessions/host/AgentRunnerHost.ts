import type { Duplex } from 'stream';
import { AgentUnreachableError } from '../../servers/transport/AgentUnreachableError';
import type { LedgerPhase } from '../../../shared/sessionRunner/ledgerFile';
import type { OutputRecord } from '../../../shared/sessionRunner/protocol';
import type { RunnerDirRef } from '../../../shared/sessionRunner/sessionFiles';
import type { RunnerOp, RunnerRelayQuery, RunnerRequest } from '../../../shared/sessionRunner/agentWire';
import { SessionError } from '../Session';
import type { IRunnerHost, LaunchRequest } from './IRunnerHost';
import type { RunnerTiming } from './LocalRunnerHost';
import type { LaunchId, Running, RunnerState } from './RunnerDirectory';
import { RunnerLink, RunnerUnreachableError, type RunnerLinkHandlers, type Welcome } from './RunnerLink';

/** What the host needs of the agent's transport. */
export interface RunnerAgent {
  /** The status and body of the agent's answer; rejects when the agent cannot be reached. */
  runnerCall(op: RunnerOp, body: unknown): Promise<{ status: number; body: unknown }>;
  /** A byte pipe to where the runner of that start listens. */
  connectRunnerRelay(query: RunnerRelayQuery): Promise<Duplex>;
}

/** What the host needs to know of the harness of a conversation. */
export interface AgentHarness {
  name: string;
  everyAgentRunsIt: boolean;
}

export interface AgentRunnerHostOptions {
  serverName: string;
  agent: RunnerAgent;
  hubId: string;
  dbGeneration: number;
  timing: RunnerTiming;
  conversationIds(sessionId: number): string[];
  /** Null when the hub has no record of the conversation any more. */
  harnessOf(sessionId: number): AgentHarness | null;
}

/** As long as a start is waited for (`SessionRunners`): what was started need not listen yet. */
const STOP_TIMEOUT_MS = 30_000;
const STOP_POLL_MS = 100;

/**
 * The runners of an agent server (`IRunnerHost`): the same files and processes, reached through the agent. Whatever cannot be
 * asked rejects, as the interface requires.
 */
export class AgentRunnerHost implements IRunnerHost {
  constructor(private readonly options: AgentRunnerHostOptions) {}

  /** Rejects with the reason when nothing could be started on this server now (an old agent, no lingering). */
  async assertReady(): Promise<void> {
    await this.call('ready', this.scope());
  }

  /** Rejects when the agent cannot run the harness of that name: `agent_outdated` for one from before the question. */
  async assertHarness(name: string): Promise<void> {
    await this.call('harness-home', { harness: name });
  }

  async launch(request: LaunchRequest): Promise<void> {
    const harness = this.options.harnessOf(request.ref.sessionId);
    if (!harness) throw new Error(`Conversation ${request.ref.sessionId} has no record: nothing was started`);
    const { toolsUnavailable, ...sent } = request;
    // The agent takes no environment with the tools (the key is in the config file), and refuses a request that has one.
    const mcp = sent.mcp && { ...sent.mcp, env: sent.mcp.env as Record<string, never> };
    const answer = await this.call('launch', { ...this.scope(), ...sent, harness: harness.name, mcp, timing: this.options.timing });
    // The agent may have been put back to an earlier version since it was asked.
    if (!harness.everyAgentRunsIt && answer.harness !== harness.name) await this.refuseStarted(request.ref.sessionId, harness.name, answer.harness);
    if (typeof answer.toolsUnavailable === 'string') toolsUnavailable(answer.toolsUnavailable);
  }

  async connect(ref: RunnerDirRef, instance: number, afterSeq: number, handlers: RunnerLinkHandlers): Promise<{ link: RunnerLink; welcome: Welcome }> {
    const { key } = await this.call('key', { ...this.scope(), ref });
    if (typeof key !== 'string') throw new RunnerUnreachableError('No runner was started for this conversation');
    const auth = { key, dbGeneration: this.options.dbGeneration, sessionGeneration: ref.sessionGeneration, afterSeq };
    // A relay that cannot be opened is a runner that cannot be reached, whatever the reason.
    const stream = await this.options.agent.connectRunnerRelay({ ...this.scope(), ...ref, instance }).catch((err: unknown) => {
      if (err instanceof AgentUnreachableError) throw err;
      throw new RunnerUnreachableError(err instanceof Error ? err.message : String(err));
    });
    return RunnerLink.over(stream, auth, handlers);
  }

  async isRunning(sessionId: number): Promise<boolean> {
    return (await this.whatRuns(sessionId)) !== null;
  }

  async whatRuns(sessionId: number): Promise<Running | null> {
    return (await this.call('what-runs', this.about(sessionId))).running as Running | null;
  }

  async openElsewhere(sessionId: number): Promise<Running | null> {
    return (await this.call('open-elsewhere', this.about(sessionId))).running as Running | null;
  }

  async confirmStopped(sessionId: number, launches: LaunchId[]): Promise<boolean> {
    return (await this.call('confirm-stopped', { ...this.about(sessionId), launches })).confirmed === true;
  }

  async endOrphans(sessionId: number): Promise<boolean> {
    return (await this.call('end-orphans', this.about(sessionId))).ended === true;
  }

  async hasStarted(ref: RunnerDirRef, instance: number): Promise<boolean> {
    return (await this.call('started', { ...this.scope(), ref, instance })).started === true;
  }

  async readOutput(ref: RunnerDirRef, afterSeq: number): Promise<OutputRecord[]> {
    return (await this.call('output', { ...this.scope(), ref, afterSeq })).records as OutputRecord[];
  }

  async readLedger(ref: RunnerDirRef): Promise<Map<string, LedgerPhase>> {
    return new Map((await this.call('ledger', { ...this.scope(), ref })).entries as [string, LedgerPhase][]);
  }

  async errorText(ref: RunnerDirRef): Promise<string> {
    return String((await this.call('error-text', { ...this.scope(), ref })).text);
  }

  async probe(sessionId: number): Promise<RunnerState | null> {
    return (await this.call('probe', { ...this.scope(), sessionId })).state as RunnerState | null;
  }

  async stop(sessionId: number, ifIdle = false): Promise<void> {
    await this.call('stop', { ...this.scope(), sessionId, ifIdle });
  }

  async remove(sessionId: number): Promise<void> {
    await this.call('remove', { ...this.scope(), sessionId });
  }

  async storedSessionIds(): Promise<number[]> {
    return (await this.call('stored', this.scope())).sessionIds as number[];
  }

  private scope(): { hubId: string; dbGeneration: number } {
    const { hubId, dbGeneration } = this.options;
    return { hubId, dbGeneration };
  }

  private about(sessionId: number) {
    const harness = this.options.harnessOf(sessionId);
    return { ...this.scope(), sessionId, ...(harness && { harness: harness.name }), conversationIds: this.options.conversationIds(sessionId) };
  }

  /** Ends what the agent started as another harness than asked, then fails the start. */
  private async refuseStarted(sessionId: number, wanted: string, started: unknown): Promise<never> {
    const deadline = Date.now() + STOP_TIMEOUT_MS;
    let running = true;
    while (running && Date.now() < deadline) {
      await this.stop(sessionId);
      running = await this.isRunning(sessionId);
      if (running) await new Promise((resolve) => setTimeout(resolve, STOP_POLL_MS));
    }
    const outcome = running ? 'what it started is still running' : 'what it started was ended';
    throw new SessionError(
      409, started === undefined ? 'agent_outdated' : 'harness_unsupported',
      `The agent on ${this.options.serverName} did not start this conversation as "${wanted}": ${outcome}`,
    );
  }

  private async call<K extends RunnerOp>(op: K, request: RunnerRequest<K>): Promise<Record<string, unknown>> {
    const { status, body } = await this.options.agent.runnerCall(op, request);
    if (status === 200) return body as Record<string, unknown>;
    // An agent from before these routes: it is told apart from a conversation that is not there.
    if (status === 404) {
      throw new SessionError(409, 'agent_outdated', `The agent on ${this.options.serverName} is too old for chat: update it`);
    }
    const refusal = body as { error?: string; code?: string };
    if (refusal.code) throw new SessionError(status === 502 ? 502 : 409, refusal.code, refusal.error ?? refusal.code);
    throw new Error(`The agent on ${this.options.serverName} could not ${op} (${status}): ${refusal.error ?? 'no reason'}`);
  }
}
