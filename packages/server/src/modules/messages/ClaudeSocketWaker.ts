import { constants as fsConstants, readFileSync } from 'node:fs';
import { lstat, open, readdir } from 'node:fs/promises';
import * as net from 'node:net';
import * as path from 'node:path';
import { acceptsCrossSessionInbound, hasClaudeSettingsArg } from '../agents/claude/launchCommand';
import { terminalNoticeLine } from './ConversationMessage';
import type { CarryOutcome } from './MessageDispatcher';
import type { TerminalWakeRequest, TerminalWaker } from './TerminalCarrier';

/** One record in `<configDir>/sessions/*.json`; only the fields needed to find this conversation's socket are read. */
interface SessionRecord {
  pid?: unknown;
  sessionId?: unknown;
  procStart?: unknown;
  messagingSocketPath?: unknown;
}

interface ProcessStat {
  state: string;
  startTime: string;
}

export interface ClaudeSocketWakerDeps {
  /** Home of the user the hub runs as; the default config folder is `<homeDir>/.claude`. */
  homeDir: string;
  /** `CLAUDE_CONFIG_DIR` of the hub when set; otherwise null. */
  envConfigDir: string | null;
  /** The hub's OS. Only Linux has `/proc/<pid>/stat` to verify a process start time. */
  platform: NodeJS.Platform;
  /** The user whose sockets and folders may be written to; null when the OS has none. */
  uid: number | null;
  /** Total budget for one delivery (connect and write). */
  timeoutMs?: number;
  /** Where the process stat is read from; tests replace it instead of depending on real processes. */
  readProcessStat?: (pid: number) => { kind: 'ok'; stat: ProcessStat } | { kind: 'missing' } | { kind: 'unverified' };
  /** The arguments a process was started with, null when they cannot be read; tests replace it. */
  readCommandLine?: (pid: number) => string[] | null;
  /** Opens the connection to a verified socket; tests replace it to control connect timing and errors. */
  connect?: (socketPath: string) => net.Socket;
}

const SESSION_FILE_MAX_BYTES = 64 * 1024;
const DEFAULT_TIMEOUT_MS = 5000;

function readProcStat(pid: number): { kind: 'ok'; stat: ProcessStat } | { kind: 'missing' } | { kind: 'unverified' } {
  let text: string;
  try {
    text = readFileSync(`/proc/${pid}/stat`, 'utf8');
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'ENOENT' ? { kind: 'missing' } : { kind: 'unverified' };
  }
  // The command name may contain spaces or parentheses; fields after the last `)` start at field 3 (state).
  const close = text.lastIndexOf(')');
  if (close < 0) return { kind: 'unverified' };
  const fields = text.slice(close + 1).trim().split(/\s+/);
  // state is field 3 (index 0 here), starttime is field 22 (index 19 here).
  if (fields.length < 20) return { kind: 'unverified' };
  return { kind: 'ok', stat: { state: fields[0], startTime: fields[19] } };
}

function readProcCommandLine(pid: number): string[] | null {
  try {
    return readFileSync(`/proc/${pid}/cmdline`, 'utf8').split('\0');
  } catch {
    return null; // not told apart: the caller sends nothing and says it could not be verified
  }
}

/**
 * Delivers a notice to a terminal Claude Code conversation by writing one JSON line to the messaging socket that
 * Claude Code recorded for that conversation in `<configDir>/sessions/<pid>.json`.
 *
 * The notice never carries the message body. A `claude` that was not started with the setting that takes notices (one
 * opened before messaging was turned on) would ask the person to approve it: nothing is written to it. Candidates are matched strictly by conversation ID; when the record
 * cannot be verified (start time, live process, socket and folder owner) nothing is written and the message stays
 * `later`. A socket swapped between the verification and the connect cannot be told apart (Node has no
 * `connectat`); only the owner checks shrink that window, and the notice carries no body.
 */
export class ClaudeSocketWaker implements TerminalWaker {
  constructor(private readonly deps: ClaudeSocketWakerDeps) {}

  async wake(request: TerminalWakeRequest): Promise<CarryOutcome> {
    if (this.deps.platform !== 'linux' || this.deps.uid === null) {
      request.warnNotSent('claude_not_verified');
      return { outcome: 'later', reason: 'claude_not_verified' };
    }
    const found = await this.findSocket(request.configDir ?? this.defaultConfigDir(), request.conversationId);
    if (found.kind !== 'ok') {
      request.warnNotSent(found.reason);
      return { outcome: 'later', reason: found.reason };
    }
    return this.writeNotice(found.socketPath, terminalNoticeLine(request.message.noticeId, request.text), request);
  }

  private defaultConfigDir(): string {
    return this.deps.envConfigDir ?? path.join(this.deps.homeDir, '.claude');
  }

  private async findSocket(configDir: string, conversationId: string): Promise<{ kind: 'ok'; socketPath: string } | { kind: 'later'; reason: string }> {
    const dir = path.join(configDir, 'sessions');
    let names: string[];
    try {
      names = await readdir(dir);
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      return { kind: 'later', reason: code === 'ENOENT' ? 'claude_not_running' : 'claude_not_verified' };
    }
    const verified: { socketPath: string; pid: number }[] = [];
    let unverified = false;
    for (const name of names) {
      if (!name.endsWith('.json')) continue;
      const record = await this.readRecord(path.join(dir, name));
      if (!record || record.sessionId !== conversationId) continue;
      const checked = await this.verifyRecord(record);
      if (checked.kind === 'ok') verified.push({ socketPath: checked.socketPath, pid: record.pid as number });
      else if (checked.kind === 'unverified') unverified = true;
    }
    if (verified.length > 1) return { kind: 'later', reason: 'session_ambiguous' };
    if (verified.length === 1) return this.asStarted(verified[0]);
    return { kind: 'later', reason: unverified ? 'claude_not_verified' : 'claude_not_running' };
  }

  private asStarted({ socketPath, pid }: { socketPath: string; pid: number }): { kind: 'ok'; socketPath: string } | { kind: 'later'; reason: string } {
    const args = (this.deps.readCommandLine ?? readProcCommandLine)(pid);
    if (args === null) return { kind: 'later', reason: 'claude_not_verified' };
    if (acceptsCrossSessionInbound(args)) return { kind: 'ok', socketPath };
    // With settings of its own AZITO adds none when it opens the terminal again: that would change nothing.
    if (hasClaudeSettingsArg(args)) return { kind: 'later', reason: 'own_settings' };
    return { kind: 'later', reason: 'restart_needed' };
  }

  /** Reads a session file without following links; broken, partial or oversized files are skipped (null). */
  private async readRecord(file: string): Promise<SessionRecord | null> {
    try {
      const link = await lstat(file);
      if (!link.isFile() || link.isSymbolicLink() || link.size > SESSION_FILE_MAX_BYTES) return null;
    } catch {
      return null;
    }
    const flags = fsConstants.O_RDONLY | ((fsConstants as { O_NOFOLLOW?: number }).O_NOFOLLOW ?? 0);
    let handle;
    try {
      handle = await open(file, flags);
    } catch {
      return null;
    }
    try {
      const info = await handle.stat();
      if (!info.isFile() || info.size > SESSION_FILE_MAX_BYTES) return null;
      const buffer = Buffer.alloc(SESSION_FILE_MAX_BYTES + 1);
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
      if (bytesRead > SESSION_FILE_MAX_BYTES) return null;
      const parsed: unknown = JSON.parse(buffer.subarray(0, bytesRead).toString('utf8'));
      if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return null;
      return parsed as SessionRecord;
    } catch {
      return null;
    } finally {
      await handle.close();
    }
  }

  private async verifyRecord(record: SessionRecord): Promise<{ kind: 'ok'; socketPath: string } | { kind: 'unverified' } | { kind: 'skip' }> {
    const pid = record.pid;
    if (typeof pid !== 'number' || !Number.isInteger(pid) || pid <= 0) return { kind: 'skip' };
    if (typeof record.procStart !== 'string' && typeof record.procStart !== 'number') return { kind: 'unverified' };
    const proc = (this.deps.readProcessStat ?? readProcStat)(pid);
    if (proc.kind === 'unverified') return { kind: 'unverified' };
    if (proc.kind === 'missing') return { kind: 'skip' };
    // A stopped or zombie process cannot read what is written; do not deliver there.
    if (proc.stat.state === 'T' || proc.stat.state === 't' || proc.stat.state === 'Z') return { kind: 'skip' };
    if (String(record.procStart) !== proc.stat.startTime) return { kind: 'skip' };
    const socketPath = record.messagingSocketPath;
    if (typeof socketPath !== 'string' || !path.isAbsolute(socketPath)) return { kind: 'skip' };
    const owner = await this.verifySocket(socketPath);
    return owner.kind === 'ok' ? { kind: 'ok', socketPath } : owner;
  }

  /** The socket and its folder both belong to this user, and the socket is a socket (never a link). */
  private async verifySocket(socketPath: string): Promise<{ kind: 'ok' } | { kind: 'unverified' } | { kind: 'skip' }> {
    const folder = path.dirname(socketPath);
    try {
      const dirStat = await lstat(folder);
      if (!dirStat.isDirectory() || dirStat.isSymbolicLink()) return { kind: 'unverified' };
      if (dirStat.uid !== this.deps.uid) return { kind: 'unverified' };
    } catch (err) {
      return (err as NodeJS.ErrnoException).code === 'ENOENT' ? { kind: 'skip' } : { kind: 'unverified' };
    }
    try {
      const sockStat = await lstat(socketPath);
      if (!sockStat.isSocket() || sockStat.isSymbolicLink()) return { kind: 'unverified' };
      if (sockStat.uid !== this.deps.uid) return { kind: 'unverified' };
      return { kind: 'ok' };
    } catch (err) {
      return (err as NodeJS.ErrnoException).code === 'ENOENT' ? { kind: 'skip' } : { kind: 'unverified' };
    }
  }

  private writeNotice(socketPath: string, payload: string, request: TerminalWakeRequest): Promise<CarryOutcome> {
    return new Promise((resolve) => {
      let settled = false;
      let writeStarted = false;
      const socket = (this.deps.connect ?? net.createConnection)(socketPath);
      const timer = setTimeout(() => {
        finish(writeStarted ? { outcome: 'delivered', terminal: true } : { outcome: 'later', reason: 'timeout' });
      }, this.deps.timeoutMs ?? DEFAULT_TIMEOUT_MS);
      timer.unref?.();
      const finish = (outcome: CarryOutcome): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        socket.destroy();
        resolve(outcome);
      };
      socket.once('connect', () => {
        if (settled) return;
        // The ledger is written first: once the line is put on the socket it must never be handed over again.
        if (!request.commit()) {
          finish({ outcome: 'later', reason: 'ledger_error' });
          return;
        }
        writeStarted = true;
        socket.end(payload, () => { finish({ outcome: 'delivered', terminal: true }); });
      });
      socket.on('error', (err: NodeJS.ErrnoException) => {
        if (writeStarted) {
          // The line may have been taken by Claude; sending it again could deliver it twice.
          finish({ outcome: 'delivered', terminal: true });
          return;
        }
        const reason = typeof err.code === 'string' ? err.code : 'socket_error';
        request.warnNotSent(reason);
        finish({ outcome: 'later', reason });
      });
      socket.once('close', () => {
        if (settled) return;
        if (writeStarted) {
          finish({ outcome: 'delivered', terminal: true });
          return;
        }
        request.warnNotSent('socket_closed');
        finish({ outcome: 'later', reason: 'socket_closed' });
      });
    });
  }
}
