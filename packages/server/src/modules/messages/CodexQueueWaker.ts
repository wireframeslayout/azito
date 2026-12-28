import { constants as fsConstants } from 'node:fs';
import { access, realpath, stat } from 'node:fs/promises';
import * as path from 'node:path';
import { buildCommandSpec, CommandOutputLimitError, CommandSpawnError, CommandTimeoutError, type CommandResult, type CommandSpec } from '../../shared/exec/commandSpec';
import { buildCodexEnv } from '../../shared/os/codexEnv';
import { isCodexSessionId } from '../transcripts/sources/CodexTranscriptSource';
import type { CarryOutcome } from './MessageDispatcher';
import type { TerminalWakeRequest, TerminalWaker } from './TerminalCarrier';

export interface CodexQueueWakerDeps {
  /** `CODEX_HOME` of the hub when set; null keeps it unset (codex uses `~/.codex`, as its window does). */
  codexHome: string | null;
  /** The hub's environment; only the codex allowlist is taken from it (never `AZITO_*` or hub secrets). */
  env: NodeJS.ProcessEnv;
  /** Finds the rollout file of a thread; the same lookup the transcript reader uses. */
  transcriptSource: { findSessionFile(sessionId: string): string | null };
  /** Runs one spec without a shell (tests replace it with a fake codex). */
  run(spec: CommandSpec): Promise<CommandResult>;
  /** Only message IDs and exit codes or signals reach the log. */
  warn(message: string): void;
}

const HELP_TIMEOUT_MS = 5000;
const QUEUE_TIMEOUT_MS = 15_000;
const OUTPUT_LIMIT_BYTES = 64 * 1024;

/** What `codex queue --help` told us about one executable (its real path and mtime). */
type QueueSupport = { kind: 'available' } | { kind: 'outdated' } | { kind: 'failed'; reason: string };

type CodexProgram = { kind: 'ok'; realPath: string; mtimeMs: number } | { kind: 'missing'; reason: string };

function failureReason(err: unknown): string {
  if (err instanceof CommandTimeoutError) return 'timeout';
  if (err instanceof CommandSpawnError) return err.code;
  if (err instanceof CommandOutputLimitError) return 'output_limit';
  const code = (err as { code?: unknown }).code;
  return typeof code === 'string' ? code : 'codex_error';
}

/**
 * Delivers a notice to a terminal Codex conversation with `codex queue --thread <id> --message <notice>`: codex's own
 * queue keeps a draft in the input box and holds the notice for the next turn when the conversation is working. No launch
 * argument is needed. Whether the installed codex has `queue` is asked once (`codex queue --help`) per real executable path
 * and its mtime, so a symlink target that changes (nvm, a package update) is checked again.
 *
 * Everything that can be known before the ledger is committed (the conversation's rollout file, an old codex without
 * `queue`, a missing executable) leaves the message `pending` with a reason. After `commit()` the notice is treated as
 * handed over whatever the command does: it is not sent again (`delivered`, `terminal: true`), and the failure is logged by
 * message id and exit code or signal only — never stderr, the notice or the message body.
 */
export class CodexQueueWaker implements TerminalWaker {
  /** `codex queue --help` results by `<realPath>\0<mtimeMs>`. */
  private readonly support = new Map<string, boolean>();
  /** One help check at a time per executable path and mtime. */
  private readonly checking = new Map<string, Promise<QueueSupport>>();

  constructor(private readonly deps: CodexQueueWakerDeps) {}

  async wake(request: TerminalWakeRequest): Promise<CarryOutcome> {
    if (!isCodexSessionId(request.conversationId)) {
      request.warnNotSent('agent_not_running');
      return { outcome: 'later', reason: 'agent_not_running' };
    }
    if (this.deps.transcriptSource.findSessionFile(request.conversationId) === null) {
      request.warnNotSent('agent_not_running');
      return { outcome: 'later', reason: 'agent_not_running' };
    }
    const env = buildCodexEnv(this.deps.env, { codexHome: this.deps.codexHome });
    const program = await this.findCodex(env);
    if (program.kind !== 'ok') {
      request.warnNotSent(program.reason);
      return { outcome: 'later', reason: program.reason };
    }
    const support = await this.checkQueue(program.realPath, program.mtimeMs, env);
    if (support.kind !== 'available') {
      const reason = support.kind === 'outdated' ? 'agent_outdated' : support.reason;
      request.warnNotSent(reason);
      return { outcome: 'later', reason };
    }
    if (!request.commit()) return { outcome: 'later', reason: 'ledger_error' };
    try {
      const result = await this.deps.run(buildCommandSpec(
        program.realPath,
        ['queue', '--thread', request.conversationId, '--message', request.text],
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
        return { kind: 'ok', realPath, mtimeMs: target.mtimeMs };
      } catch (err) {
        const code = (err as NodeJS.ErrnoException).code;
        if (typeof code === 'string' && code !== 'ENOENT' && code !== 'ENOTDIR') failure = code;
      }
    }
    return { kind: 'missing', reason: failure };
  }

  private checkQueue(realPath: string, mtimeMs: number, env: Record<string, string>): Promise<QueueSupport> {
    const key = `${realPath}\0${mtimeMs}`;
    const known = this.support.get(key);
    if (known !== undefined) return Promise.resolve(known ? { kind: 'available' } : { kind: 'outdated' });
    const running = this.checking.get(key);
    if (running !== undefined) return running;
    const check = this.runSupportCheck(realPath, key, env).finally(() => { this.checking.delete(key); });
    this.checking.set(key, check);
    return check;
  }

  private async runSupportCheck(realPath: string, key: string, env: Record<string, string>): Promise<QueueSupport> {
    try {
      const result = await this.deps.run(buildCommandSpec(realPath, ['queue', '--help'], {
        env, timeoutMs: HELP_TIMEOUT_MS, maxOutputBytes: OUTPUT_LIMIT_BYTES,
      }));
      // A codex without the subcommand takes `queue` as a prompt and prints its general help, also with exit code 0.
      const available = result.exitCode === 0 && result.signal === null && result.stdout.includes('--thread');
      this.support.set(key, available);
      return available ? { kind: 'available' } : { kind: 'outdated' };
    } catch (err) {
      return { kind: 'failed', reason: failureReason(err) };
    }
  }
}
