import type { WakePath } from '../../shared/terminalMessaging';
import { noticeText, terminalNoticeText } from '@azito/shared';
import type { ConversationMessage } from './ConversationMessage';
import type { Conversations } from './Conversations';
import type { CarryContext, CarryOutcome, NoticeCarrier } from './MessageDispatcher';

/** Where a window's notice goes once the waker has waited for its checks and found the conversation it is running now. */
export interface WindowWakeRecipient {
  conversationId: string;
  configDir: string | null;
}

export type WindowWakeRefusal = { outcome: 'later'; reason: string } | { outcome: 'failed'; reason: string };

export type WindowWakeResolution =
  | ({ kind: 'ok' } & WindowWakeRecipient)
  | { kind: 'refused'; outcome: WindowWakeRefusal };

/** A window the notice is going to, re-read after any waiting done before the recipient is chosen. */
export interface TerminalWakeWindow {
  id: number;
  /**
   * Re-reads the window row, its messaging setting and duplicate records and picks the recipient: `foundConversationId`
   * when the waker found a running conversation, else the recorded `agent_session_id`. A differing found conversation
   * is recorded on the window once it is known not to be another window's.
   */
  resolve(foundConversationId: string | null): WindowWakeResolution;
}

/** What one waker is given to hand a notice to a terminal conversation without typing into its pane. */
export interface TerminalWakeRequest {
  /** The conversation ID the harness knows this window by (Claude Code session id, Codex thread id). */
  conversationId: string;
  /** The window's Claude Code config folder, or null for the default one (Claude Code only). */
  configDir: string | null;
  message: ConversationMessage;
  /** The notice: sender, message id, how to read it and the fixed notice, never the message body. */
  text: string;
  /** Records the ledger as handed to a terminal just before the notice goes out; false when that failed (send nothing). */
  commit(): boolean;
  /** Logs a refusal once per recipient and reason. */
  warnNotSent(reason: string): void;
  /** The window the notice goes to (Codex queue re-determines its recipient through this); null for a headless chat. */
  window: TerminalWakeWindow | null;
}

/** One harness's way of waking a terminal conversation (Claude Code's messaging socket, Codex's queue). */
export interface TerminalWaker {
  wake(request: TerminalWakeRequest): Promise<CarryOutcome>;
}

export interface TerminalCarrierDeps {
  conversations: Conversations;
  wakers: Record<WakePath, TerminalWaker>;
  /** Only IDs and numbers reach the log. */
  warn(message: string): void;
  /** What became of the notice in the chat it was handed to; null when it never was (see `chatNoticeOutcome`). */
  chatOutcome(noticeId: string): CarryOutcome | null;
  /** The runnable read command for this hub, or null when its location is not known (the skill is named instead). */
  readCommand?(messageId: string): string | null;
}

/**
 * Delivers a notice to a terminal conversation: the harness-independent checks (target, chat outcome, setting, archive,
 * ambiguity), then the waker of the target's wake path. The ledger is committed before the notice is handed over; the
 * notice never carries the message body.
 */
export class TerminalCarrier implements NoticeCarrier {
  /** The last reason logged for each recipient: the same refusal is logged once, not every retry. */
  private readonly warned = new Map<number, string>();

  constructor(private readonly deps: TerminalCarrierDeps) {}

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
      return this.deliver(target.wakePath, message, conversationId,
        target.cliConfigDir ?? target.configDir, noticeText(message.fromNumber, message.id), ctx, null);
    }
    if (!this.deps.conversations.isEnabled(target)) return { outcome: 'failed', reason: 'messaging_off' };
    if (this.senderOff(message)) return { outcome: 'failed', reason: 'messaging_off' };
    if (!target.canMessage) return { outcome: 'later', reason: 'terminal_not_supported' };
    if (target.wakePath === null) return { outcome: 'later', reason: 'no_wake_path' };
    if (target.wakePath === 'claude_socket') {
      if (!target.agentSessionId) return { outcome: 'later', reason: 'claude_not_running' };
      if (this.deps.conversations.hasOtherWindowWithAgentSession(target.agentSessionId, target.id)) {
        this.warnNotSent(message, 'session_ambiguous');
        return { outcome: 'later', reason: 'session_ambiguous' };
      }
    }
    const readCommand = this.deps.readCommand?.(message.id) ?? null;
    return this.deliver(target.wakePath, message, target.agentSessionId ?? '', target.configDir,
      terminalNoticeText(message.fromNumber, message.id, readCommand), ctx, {
        id: target.id,
        resolve: (foundConversationId) => this.resolveWindowRecipient(message, target.id, foundConversationId),
      });
  }

  private resolveWindowRecipient(message: ConversationMessage, windowId: number, foundConversationId: string | null): WindowWakeResolution {
    const target = this.deps.conversations.resolveWindow(windowId);
    if (!target) return { kind: 'refused', outcome: { outcome: 'failed', reason: 'conversation_not_found' } };
    if (!this.deps.conversations.isEnabled(target)) return { kind: 'refused', outcome: { outcome: 'failed', reason: 'messaging_off' } };
    if (this.senderOff(message)) return { kind: 'refused', outcome: { outcome: 'failed', reason: 'messaging_off' } };
    if (!target.canMessage) return { kind: 'refused', outcome: { outcome: 'later', reason: 'terminal_not_supported' } };
    if (target.wakePath !== 'codex_queue') {
      return { kind: 'refused', outcome: { outcome: 'later', reason: target.wakePath === null ? 'no_wake_path' : 'terminal_not_supported' } };
    }
    const conversationId = foundConversationId ?? target.agentSessionId;
    if (!conversationId) {
      this.warnNotSent(message, 'agent_not_running');
      return { kind: 'refused', outcome: { outcome: 'later', reason: 'agent_not_running' } };
    }
    if (this.deps.conversations.hasOtherWindowWithAgentSession(conversationId, target.id)) {
      this.warnNotSent(message, 'session_ambiguous');
      return { kind: 'refused', outcome: { outcome: 'later', reason: 'session_ambiguous' } };
    }
    if (foundConversationId !== null && foundConversationId !== target.agentSessionId) {
      this.deps.conversations.setWindowAgentSessionId(target.id, foundConversationId);
    }
    return { kind: 'ok', conversationId, configDir: target.configDir };
  }

  private async deliver(
    wakePath: WakePath,
    message: ConversationMessage,
    conversationId: string,
    configDir: string | null,
    text: string,
    context: CarryContext,
    window: TerminalWakeWindow | null,
  ): Promise<CarryOutcome> {
    const outcome = await this.deps.wakers[wakePath].wake({
      conversationId,
      configDir,
      message,
      text,
      window,
      commit: () => this.commit(message, context, 'terminal'),
      warnNotSent: (reason) => this.warnNotSent(message, reason),
    });
    if (outcome.outcome === 'delivered') this.warned.delete(message.toNumber);
    return outcome;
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
}
