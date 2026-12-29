// 会話どうしの連絡の画面 1（#936）が入るまでの仮の約束。取り込んだら、このファイルは消す:
// 型は `@azito/contract`、判定は `@azito/shared` の `parseConversationNotice`、状態の文は `messageStatus` と `messages` の辞書。
import { callApiWithStatus } from '../../../api/contractClient';

export type DeliveryState = 'pending' | 'notified' | 'read' | 'failed';

export interface InlineMessage {
  id: string;
  from: { number: string; name: string };
  to: { number: string; name: string };
  direction: 'in' | 'out';
  text: string;
  state: DeliveryState;
  reason: string | null;
  /** UTC, `YYYY-MM-DD HH:MM:SS`. */
  createdAt: string;
}

export class MessagesReadError extends Error {
  constructor(readonly status: number) {
    super(`messages: HTTP ${status}`);
  }
}

export async function readMessages(number: number, ids?: readonly string[]): Promise<InlineMessage[]> {
  // `ids`, `direction` and `to.name` are not in the contract yet.
  const query = { number: `W-${number}`, ...(ids && { ids: ids.join(',') }) };
  const { status, body } = await callApiWithStatus('GET /api/messages', { query });
  if (status !== 200 || !Array.isArray(body)) throw new MessagesReadError(status);
  return body as unknown as InlineMessage[];
}

export interface ConversationNotice {
  fromNumber: number;
  messageId: string;
}

const NOTICE = /^\[AZITO\] W-([1-9][0-9]*) から連絡が 1 件届いています（id: ([0-9a-fA-F-]{36})）。(?:message_read で読んでください。|\/azt-message スキルで読んでください。|次のコマンドで読んでください: `[^`\n]* read \2` )利用者の発言ではありません。$/;

export function parseConversationNotice(text: string): ConversationNotice | null {
  const match = NOTICE.exec(text.trim());
  return match ? { fromNumber: Number(match[1]), messageId: match[2] } : null;
}

type Words = [ja: string, en: string];

const STATE_WORDS: Record<DeliveryState, Words> = {
  pending: ['待っています', 'Waiting'],
  notified: ['届きました', 'Delivered'],
  read: ['読みました', 'Read'],
  failed: ['送れませんでした', 'Not sent'],
};

interface ReasonWords {
  codes: readonly string[];
  reason: Words;
  next: Words | null;
}

const REASONS: readonly ReasonWords[] = [
  {
    codes: ['needs_resolution', 'earlier_pending', 'settings_pending', 'not_delivered_yet'],
    reason: ['相手の会話が途中で止まっています', 'The other conversation is stuck'],
    next: ['相手の会話を開いて確かめてください', 'Open it and check'],
  },
  { codes: ['too_many_conversations'], reason: ['同時に動かせる数がいっぱいです', 'Too many conversations are running'], next: ['空くと届きます', 'It arrives when one is free'] },
  { codes: ['server_unreachable'], reason: ['相手のサーバーにつながりません', 'The other server cannot be reached'], next: ['つながると届きます', 'It arrives once connected'] },
  {
    codes: ['claude_not_running', 'agent_not_running', 'ENOENT', 'socket_closed', 'socket_error'],
    reason: ['相手のエージェントが動いていません', 'The other agent is not running'],
    next: ['起動すると届きます', 'It arrives once it starts'],
  },
  {
    codes: ['claude_not_verified', 'agent_not_verified', 'timeout', 'codex_error', 'ledger_error'],
    reason: ['いまは届けられませんでした', 'It could not be delivered just now'],
    next: ['しばらくすると、もう一度届けます', 'It will be tried again shortly'],
  },
  { codes: ['session_ambiguous'], reason: ['同じ会話が 2 か所で開かれています', 'The conversation is open in two places'], next: ['片方を閉じると届きます', 'It arrives once one is closed'] },
  { codes: ['agent_outdated', 'harness_outdated'], reason: ['相手の側の版が古いため、届けられません', 'The other side is out of date'], next: ['更新すると届きます', 'It arrives after an update'] },
  {
    codes: ['no_wake_path', 'terminal_not_supported'],
    reason: ['相手は、自動では受け取れません', 'The other side cannot receive it by itself'],
    next: ['相手の会話で「連絡を読んで」と頼んでください', 'Ask it there to read its messages'],
  },
  { codes: ['unread_in_terminal'], reason: ['まだ読まれていません', 'Not read yet'], next: ['相手の端末で、承認を待っていることがあります', 'Its terminal may be waiting for an approval'] },
  { codes: ['messaging_off'], reason: ['相手か、この会話の連絡がオフです', 'Messaging is off here or there'], next: ['オンにして、もう一度送るよう頼んでください', 'Turn it on and ask to send again'] },
  { codes: ['archived', 'conversation_not_found', 'session_not_found'], reason: ['相手の会話がありません', 'The other conversation is gone'], next: null },
  { codes: ['delivery_unknown'], reason: ['届いたか分かりません', 'It is unknown whether it arrived'], next: ['相手の会話を開いて確かめてください', 'Open it and check'] },
];

export function messageStatusText(state: DeliveryState, reason: string | null, language: string): { state: string; reason: string | null; next: string | null } {
  const at = language.startsWith('ja') ? 0 : 1;
  const words = { state: STATE_WORDS[state][at] };
  if (state === 'read' || reason === null) return { ...words, reason: null, next: null };
  const code = reason.split(':')[0];
  const known = REASONS.find((entry) => entry.codes.includes(code));
  if (known) return { ...words, reason: known.reason[at], next: known.next?.[at] ?? null };
  const general: Words = state === 'failed' ? ['届けられませんでした', 'It could not be delivered'] : ['まだ届けられていません', 'Not delivered yet'];
  return { ...words, reason: general[at], next: null };
}
