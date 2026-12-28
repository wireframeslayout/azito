import { constants as fsConstants, readFileSync } from 'node:fs';
import { lstat, open, readdir } from 'node:fs/promises';
import * as net from 'node:net';
import * as path from 'node:path';
import { noticeText, terminalNoticeLine, terminalNoticeText, type ConversationMessage } from './ConversationMessage';
import type { Conversations } from './Conversations';
import type { CarryContext, CarryOutcome, NoticeCarrier } from './MessageDispatcher';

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

export interface ClaudeTerminalCarrierDeps {
  conversations: Conversations;
  /** Home of the user the hub runs as; the default config folder is `<homeDir>/.claude`. */
  homeDir: string;
  /** `CLAUDE_CONFIG_DIR` of the hub when set; otherwise null. */
  envConfigDir: string | null;
  /** The hub's OS. Only Linux has `/proc/<pid>/stat` to verify a process start time. */
  platform: NodeJS.Platform;
  /** The user whose sockets and folders may be written to; null when the OS has none. */
  uid: number | null;
  /** Only IDs and numbers reach the log. */
  warn(message: string): void;
  /** What became of the notice in the chat it was handed to; null when it never was (see `chatNoticeOutcome`). */
  chatOutcome(noticeId: string): CarryOutcome | null;
  /** The runnable read command for this hub, or null when its location is not known (the skill is named instead). */
  readCommand?(messageId: string): string | null;
  /** Total budget for one delivery (connect and write). */
  timeoutMs?: number;
  /** Where the process stat is read from; tests replace it instead of depending on real processes. */
  readProcessStat?: (pid: number) => { kind: 'ok'; stat: ProcessStat } | { kind: 'missing' } | { kind: 'unverified' };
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

/**
 * Delivers a notice to a terminal Claude Code conversation by writing one JSON line to the messaging socket that
 * Claude Code recorded for that conversation in `<configDir>/sessions/<pid>.json`.
 *
 * The notice never carries the message body. Candidates are matched strictly by conversation ID; when the record
 * cannot be verified (start time, live process, socket and folder owner) nothing is written and the message stays
 * `later`. A socket swapped between the verification and the connect cannot be told apart (Node has no
 * `connectat`); only the owner checks shrink that window, and the notice carries no body.
 */
export class ClaudeTerminalCarrier implements NoticeCarrier {
  /** The last reason logged for each recipient: the same refusal is logged once, not every retry. */
  private readonly warned = new Map<number, string>();

  constructor(private readonly deps: ClaudeTerminalCarrierDeps) {}

  async carry(message: ConversationMessage, context?: CarryContext): Promise<CarryOutcome> {
    const ctx = context ?? { commit: () => true };
    const target = this.deps.conversations.resolveNumber(message.toNumber);
    if (!target) return { outcome: 'failed', reason: 'conversation_not_found' };
    // The chat may already have the notice (the hub stopped after claude took it and before the ledger was written).
    const inChat = this.deps.chatOutcome(message.noticeId);
    if (inChat !== null && inChat.outcome !== 'delivered') return inChat;
    if (inChat !== null) {
      if (!this.commit(message, ctx, 'chat')) return { outcome: 'later', reason: 'ledger_error' };
      this.warned.delete(message.toNumber);
      return { outcome: 'delivered' };
    }
    if (target.kind === 'session') {
      if (target.windowId === null) return { outcome: 'later', reason: 'terminal_not_supported' };
      if (target.archivedAt !== null) return { outcome: 'failed', reason: 'archived' };
      if (!this.deps.conversations.isEnabled(target)) return { outcome: 'failed', reason: 'messaging_off' };
      if (this.senderOff(message)) return { outcome: 'failed', reason: 'messaging_off' };
      if (target.wakePath !== 'claude_socket') return { outcome: 'later', reason: 'terminal_not_supported' };
      const conversationId = target.cliSessionId ?? target.harnessSessionId;
      // The window row of a CLI chat stores the harness session id; the running claude may use the CLI-side id. A second row
      // claiming either one makes the window this conversation belongs to ambiguous.
      if ([conversationId, target.harnessSessionId].some((id) => this.deps.conversations.hasOtherWindowWithAgentSession(id, target.windowId))) {
        this.warnNotSent(message, 'session_ambiguous');
        return { outcome: 'later', reason: 'session_ambiguous' };
      }
      return this.deliver(message, conversationId,
        target.cliConfigDir ?? target.configDir ?? this.defaultConfigDir(), noticeText(message.fromNumber, message.id), ctx);
    }
    if (!this.deps.conversations.isEnabled(target)) return { outcome: 'failed', reason: 'messaging_off' };
    if (this.senderOff(message)) return { outcome: 'failed', reason: 'messaging_off' };
    if (target.wakePath !== 'claude_socket') return { outcome: 'later', reason: 'terminal_not_supported' };
    if (!target.agentSessionId) return { outcome: 'later', reason: 'claude_not_running' };
    if (this.deps.conversations.hasOtherWindowWithAgentSession(target.agentSessionId, target.id)) {
      this.warnNotSent(message, 'session_ambiguous');
      return { outcome: 'later', reason: 'session_ambiguous' };
    }
    const readCommand = this.deps.readCommand?.(message.id) ?? null;
    return this.deliver(message, target.agentSessionId, target.configDir ?? this.defaultConfigDir(),
      terminalNoticeText(message.fromNumber, message.id, readCommand), ctx);
  }

  private commit(message: ConversationMessage, context: CarryContext, via: 'chat' | 'terminal'): boolean {
    try {
      if (context.commit(via)) return true;
    } catch (err) {
      const code = (err as { code?: unknown }).code;
      this.warnNotSent(message, typeof code === 'string' ? code : 'ledger_error');
      return false;
    }
    this.warnNotSent(message, 'ledger_error');
    return false;
  }

  private warnNotSent(message: ConversationMessage, reason: string): void {
    if (this.warned.get(message.toNumber) === reason) return;
    this.warned.set(message.toNumber, reason);
    this.deps.warn(`[messages] notice for message ${message.id} to W-${message.toNumber} not sent now: ${reason}`);
  }

  private senderOff(message: ConversationMessage): boolean {
    const sender = this.deps.conversations.resolveNumber(message.fromNumber);
    return sender !== null && !this.deps.conversations.isEnabled(sender);
  }

  private defaultConfigDir(): string {
    return this.deps.envConfigDir ?? path.join(this.deps.homeDir, '.claude');
  }

  private async deliver(message: ConversationMessage, conversationId: string, configDir: string, text: string, context: CarryContext): Promise<CarryOutcome> {
    if (this.deps.platform !== 'linux' || this.deps.uid === null) {
      this.warnNotSent(message, 'claude_not_verified');
      return { outcome: 'later', reason: 'claude_not_verified' };
    }
    const found = await this.findSocket(configDir, conversationId);
    if (found.kind !== 'ok') {
      this.warnNotSent(message, found.reason);
      return { outcome: 'later', reason: found.reason };
    }
    return this.writeNotice(found.socketPath, terminalNoticeLine(message.noticeId, text), message, context);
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
    const verified: string[] = [];
    let unverified = false;
    for (const name of names) {
      if (!name.endsWith('.json')) continue;
      const record = await this.readRecord(path.join(dir, name));
      if (!record || record.sessionId !== conversationId) continue;
      const checked = await this.verifyRecord(record);
      if (checked.kind === 'ok') verified.push(checked.socketPath);
      else if (checked.kind === 'unverified') unverified = true;
    }
    if (verified.length > 1) return { kind: 'later', reason: 'session_ambiguous' };
    if (verified.length === 1) return { kind: 'ok', socketPath: verified[0] };
    return { kind: 'later', reason: unverified ? 'claude_not_verified' : 'claude_not_running' };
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

  private writeNotice(socketPath: string, payload: string, message: ConversationMessage, context: CarryContext): Promise<CarryOutcome> {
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
        if (outcome.outcome === 'delivered') this.warned.delete(message.toNumber);
        resolve(outcome);
      };
      socket.once('connect', () => {
        if (settled) return;
        // The ledger is written first: once the line is put on the socket it must never be handed over again.
        if (!this.commit(message, context, 'terminal')) {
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
        this.warnNotSent(message, reason);
        finish({ outcome: 'later', reason });
      });
      socket.once('close', () => {
        if (settled) return;
        if (writeStarted) {
          finish({ outcome: 'delivered', terminal: true });
          return;
        }
        this.warnNotSent(message, 'socket_closed');
        finish({ outcome: 'later', reason: 'socket_closed' });
      });
    });
  }
}
