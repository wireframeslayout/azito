import { constants as fsConstants } from 'node:fs';
import { access, realpath, stat } from 'node:fs/promises';
import * as path from 'node:path';
import { buildCommandSpec, CommandOutputLimitError, CommandSpawnError, CommandTimeoutError, type CommandResult, type CommandSpec } from '../../shared/exec/commandSpec';
import { buildCodexEnv } from '../../shared/os/codexEnv';
import { classifyCodexRolloutFile, isCodexSessionId } from '../transcripts/sources/CodexTranscriptSource';
import type { CodexWindowInspector, OpenCodexRollout } from './CodexWindowProbe';
import type { CarryOutcome } from './MessageDispatcher';
import type { TerminalWakeRequest, TerminalWaker } from './TerminalCarrier';

export interface CodexQueueWakerDeps {
  /** `CODEX_HOME` of the hub when set; null keeps it unset (codex uses `~/.codex`, as its window does). */
  codexHome: string | null;
  /** The hub's environment; only the codex allowlist is taken from it (never `AZITO_*` or hub secrets). */
  env: NodeJS.ProcessEnv;
  /** Finds the rollout file of a thread; the same lookup the transcript reader uses. */
  transcriptSource: { findSessionFile(sessionId: string): string | null };
  /** Finds the Codex process and the rollouts it holds open for a window (Linux local hub; tests replace it). */
  inspectWindow: CodexWindowInspector;
  /** Runs one spec without a shell (tests replace it with a fake codex). */
  run(spec: CommandSpec): Promise<CommandResult>;
  /** Only message IDs and exit codes or signals reach the log. */
  warn(message: string): void;
}

const HELP_TIMEOUT_MS = 5000;
const QUEUE_TIMEOUT_MS = 15_000;
const OUTPUT_LIMIT_BYTES = 64 * 1024;
/** An outdated (`queue --help` without the subcommand) answer is checked again after this long. */
const OUTDATED_RECHECK_MS = 5 * 60 * 1000;

/** What `codex queue --help` told us about one executable (its real path and mtime). */
type QueueSupport = { kind: 'available' } | { kind: 'outdated' } | { kind: 'failed'; reason: string };

type FoundCodex = { kind: 'ok'; candidate: string; realPath: string; mtimeMs: number };
type CodexProgram = FoundCodex | { kind: 'missing'; reason: string };

function failureReason(err: unknown): string {
  if (err instanceof CommandTimeoutError) return 'timeout';
  if (err instanceof CommandSpawnError) return err.code;
  if (err instanceof CommandOutputLimitError) return 'output_limit';
  const code = (err as { code?: unknown }).code;
  return typeof code === 'string' ? code : 'codex_error';
}

type RolloutPick =
  | { kind: 'found'; rollout: OpenCodexRollout }
  | { kind: 'none' }
  | { kind: 'unknown' };

/**
 * The rollout of the conversation written last among the open main conversations. Subagent and `exec` rollouts
 * are left out; if any candidate cannot be classified with certainty, nothing is picked (`unknown`).
 */
function currentRollout(rollouts: readonly OpenCodexRollout[]): RolloutPick {
  let current: OpenCodexRollout | null = null;
  for (const rollout of rollouts) {
    if (!isCodexSessionId(rollout.sessionId)) continue;
    const kind = classifyCodexRolloutFile(rollout.file);
    if (kind === 'unknown') return { kind: 'unknown' };
    if (kind === 'excluded') continue;
    if (current === null || rollout.mtimeMs > current.mtimeMs
      || (rollout.mtimeMs === current.mtimeMs && rollout.file > current.file)) {
      current = rollout;
    }
  }
  return current === null ? { kind: 'none' } : { kind: 'found', rollout: current };
}

/**
 * Delivers a notice to a terminal Codex conversation with `codex queue --thread <id> --message <notice>`: codex's own
 * queue keeps a draft in the input box and holds the notice for the next turn when the conversation is working. No launch
 * argument is needed. Whether the installed codex has `queue` is asked (`codex queue --help`) once per real executable
 * path and its mtime, so a symlink target that changes (nvm, a package update) is checked again; an "outdated" answer is
 * checked again after 5 minutes, while "available" stays remembered. The command is started by the path found on PATH
 * (a version manager dispatches on that name); only the cache key follows the link to its real path.
 *
 * The recipient is chosen last, after codex is found and `queue --help` is answered: for a running window's Codex the
 * open main rollout written last (not a subagent's or `exec`'s; anything unclassifiable is refused), else the recorded
 * `agent_session_id` when Codex is not running. The
 * window row, its messaging setting and duplicate records are read again then, so a conversation change while `--help`
 * was running never sends the notice to the previous conversation. Anything that cannot be known before the ledger is
 * committed leaves the message `pending` with a reason. After `commit()` the notice is treated as handed over whatever
 * the command does: it is not sent again (`delivered`, `terminal: true`), and the failure is logged by message id and
 * exit code or signal only — never stderr, the notice or the message body.
 */
export class CodexQueueWaker implements TerminalWaker {
  /**
   * `codex queue --help` results by `<realPath>\0<mtimeMs>`; only exit-code-0 answers are remembered here.
   * `available` stays remembered; `outdated` is remembered for `OUTDATED_RECHECK_MS` and then checked again.
   */
  private readonly support = new Map<string, { available: boolean; checkedAt: number }>();
  /** One help check at a time per executable path and mtime. */
  private readonly checking = new Map<string, Promise<QueueSupport>>();

  constructor(private readonly deps: CodexQueueWakerDeps) {}

  async wake(request: TerminalWakeRequest): Promise<CarryOutcome> {
    const window = request.window;
    if (window === null) throw new Error('CodexQueueWaker requires a window target');
    const env = buildCodexEnv(this.deps.env, { codexHome: this.deps.codexHome });
    const program = await this.findCodex(env);
    if (program.kind !== 'ok') {
      request.warnNotSent(program.reason);
      return { outcome: 'later', reason: program.reason };
    }
    const support = await this.checkQueue(program, env);
    if (support.kind !== 'available') {
      const reason = support.kind === 'outdated' ? 'agent_outdated' : support.reason;
      request.warnNotSent(reason);
      return { outcome: 'later', reason };
    }

    const inspection = await this.deps.inspectWindow(window.id);
    if (inspection.kind === 'unverified') {
      request.warnNotSent('agent_not_verified');
      return { outcome: 'later', reason: 'agent_not_verified' };
    }
    let foundConversationId: string | null = null;
    if (inspection.kind === 'running') {
      const pick = currentRollout(inspection.rollouts);
      if (pick.kind === 'unknown') {
        request.warnNotSent('agent_not_verified');
        return { outcome: 'later', reason: 'agent_not_verified' };
      }
      if (pick.kind === 'none') {
        request.warnNotSent('agent_not_running');
        return { outcome: 'later', reason: 'agent_not_running' };
      }
      foundConversationId = pick.rollout.sessionId;
    }
    const resolution = window.resolve(foundConversationId);
    if (resolution.kind === 'refused') {
      request.warnNotSent(resolution.outcome.reason);
      return resolution.outcome;
    }
    if (foundConversationId === null) {
      if (!isCodexSessionId(resolution.conversationId)
        || this.deps.transcriptSource.findSessionFile(resolution.conversationId) === null) {
        request.warnNotSent('agent_not_running');
        return { outcome: 'later', reason: 'agent_not_running' };
      }
    }
    if (!request.commit()) return { outcome: 'later', reason: 'ledger_error' };
    try {
      const result = await this.deps.run(buildCommandSpec(
        program.candidate,
        ['queue', '--thread', resolution.conversationId, '--message', request.text],
        { env, timeoutMs: QUEUE_TIMEOUT_MS, maxOutputBytes: OUTPUT_LIMIT_BYTES },
      ));
      if (result.exitCode !== 0 || result.signal !== null) {
        const detail = result.signal !== null ? `signal ${result.signal}` : `exit ${result.exitCode}`;
        this.deps.warn(`[messages] codex queue for message ${request.message.id} failed: ${detail}`);
      }
    } catch (err) {
      this.deps.warn(`[messages] codex queue for message ${request.message.id} failed: ${failureReason(err)}`);
    }
    return { outcome: 'delivered', terminal: true };
  }

  /** The first `codex` executable on the minimal PATH, followed through links to its real path and modification time. */
  private async findCodex(env: Record<string, string>): Promise<CodexProgram> {
    const pathValue = env.PATH;
    if (!pathValue) return { kind: 'missing', reason: 'ENOENT' };
    let failure = 'ENOENT';
    for (const dir of pathValue.split(path.delimiter)) {
      if (dir === '') continue;
      const candidate = path.join(dir, 'codex');
      try {
        const file = await stat(candidate);
        if (!file.isFile()) continue;
        await access(candidate, fsConstants.X_OK);
        const realPath = await realpath(candidate);
        const target = await stat(realPath);
        if (!target.isFile()) continue;
        return { kind: 'ok', candidate, realPath, mtimeMs: target.mtimeMs };
      } catch (err) {
        const code = (err as NodeJS.ErrnoException).code;
        if (typeof code === 'string' && code !== 'ENOENT' && code !== 'ENOTDIR') failure = code;
      }
    }
    return { kind: 'missing', reason: failure };
  }

  private checkQueue(program: FoundCodex, env: Record<string, string>): Promise<QueueSupport> {
    const key = `${program.realPath}\0${program.mtimeMs}`;
    const known = this.support.get(key);
    if (known !== undefined) {
      if (known.available) return Promise.resolve({ kind: 'available' });
      if (Date.now() - known.checkedAt < OUTDATED_RECHECK_MS) return Promise.resolve({ kind: 'outdated' });
      this.support.delete(key);
    }
    const running = this.checking.get(key);
    if (running !== undefined) return running;
    const check = this.runSupportCheck(program.candidate, key, env).finally(() => { this.checking.delete(key); });
    this.checking.set(key, check);
    return check;
  }

  private async runSupportCheck(candidate: string, key: string, env: Record<string, string>): Promise<QueueSupport> {
    try {
      const result = await this.deps.run(buildCommandSpec(candidate, ['queue', '--help'], {
        env, timeoutMs: HELP_TIMEOUT_MS, maxOutputBytes: OUTPUT_LIMIT_BYTES,
      }));
      if (result.exitCode !== 0 || result.signal !== null) {
        // A check cut short or failing says nothing about this codex; ask again next time.
        return { kind: 'failed', reason: 'codex_error' };
      }
      // A codex without the subcommand takes `queue` as a prompt and prints its general help, also with exit code 0.
      const available = result.stdout.includes('--thread');
      this.support.set(key, { available, checkedAt: Date.now() });
      return available ? { kind: 'available' } : { kind: 'outdated' };
    } catch (err) {
      return { kind: 'failed', reason: failureReason(err) };
    }
  }
}
