// Stand-in until the API and the status words of #982 are in this branch; delete this file then.
// Nothing is asked of the hub: the answer is that of a hub that has no overview, so nothing is shown.
import i18n from '../../../i18n';

export type MessageState = 'pending' | 'notified' | 'read' | 'failed';
type Harness = 'claude' | 'codex' | 'generic';

export interface MessagesOverview {
  number: string;
  available: boolean;
  enabled: boolean;
  wakes: boolean;
  harness: Harness | null;
  asksPermission: boolean | null;
  countSince: number;
  peers: {
    number: string;
    name: string;
    harness: Harness | null;
    exists: boolean;
    count: number;
    last: {
      id: string;
      direction: 'in' | 'out';
      excerpt: string;
      state: MessageState;
      reason: string | null;
      createdAt: string;
    };
  }[];
}

export type MessagePeerSummary = MessagesOverview['peers'][number];

export interface ConversationMessage {
  id: string;
  direction: 'in' | 'out';
  text: string;
  state: MessageState;
  reason: string | null;
  createdAt: string;
}

export const readOverview: (number: string, since: string) => Promise<{ status: number; body: MessagesOverview | null }> =
  async () => ({ status: 404, body: null });

export const readThread: (number: string, peer: string) => Promise<{ status: number; body: ConversationMessage[] | null }> =
  async () => ({ status: 404, body: null });

const KNOWN_REASONS: ReadonlySet<string> = new Set(['unread_in_terminal', 'conversation_not_found']);

export function messageStatus(state: MessageState, reason: string | null): { stateKey: string; reasonKey: string | null; nextKey: string | null } {
  const stateKey = `status.${state}`;
  if (state === 'read' || reason === null) return { stateKey, reasonKey: null, nextKey: null };
  const code = reason.split(':')[0];
  if (!KNOWN_REASONS.has(code)) return { stateKey, reasonKey: state === 'failed' ? 'reason.failed' : 'reason.waiting', nextKey: null };
  return { stateKey, reasonKey: `reason.${code}`, nextKey: code === 'unread_in_terminal' ? `next.${code}` : null };
}

i18n.addResourceBundle('ja', 'messages', {
  status: { pending: '待っています', notified: '届きました', read: '読みました', failed: '送れませんでした' },
  reason: {
    unread_in_terminal: 'まだ読まれていません', conversation_not_found: '相手の会話がありません',
    waiting: 'まだ届けられていません', failed: '届けられませんでした',
  },
  next: { unread_in_terminal: '相手の端末で、承認を待っていることがあります' },
}, true, false);
i18n.addResourceBundle('en', 'messages', {
  status: { pending: 'Waiting', notified: 'Delivered', read: 'Read', failed: 'Not sent' },
  reason: {
    unread_in_terminal: 'Not read yet', conversation_not_found: 'The other conversation is gone',
    waiting: 'Not delivered yet', failed: 'Could not be delivered',
  },
  next: { unread_in_terminal: 'The other terminal may be waiting for an approval' },
}, true, false);
