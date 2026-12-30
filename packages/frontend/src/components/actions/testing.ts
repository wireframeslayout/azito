// A hub that answers like the real one, for the tests of this folder.

import type { HeldAnswer, WaitingItem, WaitingList } from './actionTypes';

export function confirmation(id: number, over: Partial<WaitingItem> = {}): WaitingItem {
  return {
    source: 'action', itemId: String(id), threadId: 1, projectId: 1, title: `Question ${id}`, open: true, rev: '1',
    irreversible: false, createdAt: `2026-01-01T00:00:${String(id % 60).padStart(2, '0')}Z`, kind: 'confirm', openFirst: false, commentable: 'alone',
    choices: [
      { id: 'yes', label: `Yes ${id}`, recommended: true, answer: { action: 'choose', optionId: 'yes' } },
      { id: 'no', label: `No ${id}`, recommended: false, answer: { action: 'choose', optionId: 'no' } },
    ],
    sessionId: null, thread: { id: 1, title: 'Thread one', parent: null }, project: { id: 1, name: 'Project' }, ...over,
  };
}

export interface HoldBody { id: string; source: HeldAnswer['source']; itemId: string; rev: string; answer: Record<string, unknown>; openedDetail?: boolean }

/** The ledger's action behind an item, as far as the item tells it. */
export function actionDetail(item: WaitingItem, over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: Number(item.itemId), kind: item.kind, title: item.title, detail: '', options: item.choices.map(({ id, label }) => ({ id, label })),
    recommended: item.choices.find((choice) => choice.recommended)?.id ?? null, evidence: [], blocks: null,
    irreversible: item.irreversible, rev: Number(item.rev), ...over,
  };
}

export class FakeHub {
  items: WaitingItem[] = [];
  /** Still there when asked for by ID, though the list leaves them out: what is in an archived thread. */
  unlisted: WaitingItem[] = [];
  /** What the detail of an item holds, by its ID, where a test says it; else what the item itself tells. */
  details = new Map<string, unknown>();
  /** The next reads of an item fail, and wait for this. */
  itemFails = false;
  itemGate: Promise<void> | null = null;
  /** How often one item was asked for. */
  itemReads = 0;
  held: HeldAnswer[] = [];
  unavailable: WaitingList['unavailable'] = [];
  total: number | null = null;
  reads = 0;
  posts: HoldBody[] = [];
  /** What the next requests of a path do instead of the usual. */
  refuse = new Map<string, { status: number; code: string }>();
  lose: 'before' | 'after' | null = null;
  listFails = false;
  /** The answer is taken and listed, and the reply to it waits for this. */
  replyGate: Promise<void> | null = null;
  /** The next cancel says it knows no such answer. */
  cancelUnknownOnce = false;
  cancels: string[] = [];
  /** When each answer held here is sent, so that what is left of its time goes down. */
  private readonly sendAt = new Map<string, number>();

  call = async (route: string, input?: { params?: Record<string, string>; body?: unknown }): Promise<{ status: number; body: unknown }> => {
    if (route === 'GET /api/waiting-items') {
      this.reads += 1;
      if (this.listFails) return { status: 500, body: { error: 'broken' } };
      return {
        status: 200,
        body: structuredClone({
          items: this.items,
          held: this.held.map((held) => this.now(held)),
          unavailable: this.unavailable,
          total: this.total ?? this.items.length,
        }),
      };
    }
    if (route === 'POST /api/held-answers') return this.hold(input!.body as HoldBody);
    if (route === 'GET /api/waiting-items/:source/:itemId') {
      this.itemReads += 1;
      if (this.itemFails) return { status: 500, body: { error: 'broken detail' } };
      const item = [...this.items, ...this.unlisted].find((candidate) => candidate.itemId === input!.params!.itemId);
      if (!item) return { status: 404, body: { error: 'none', code: 'not_found' } };
      const body = structuredClone({ item, detail: this.details.get(item.itemId) ?? actionDetail(item) });
      await this.itemGate;
      return { status: 200, body };
    }
    if (route === 'GET /api/sessions/:id') {
      const id = Number(input!.params!.id);
      return { status: 200, body: { session: { id, number: 900 + id, projectId: 1, title: 'Conversation', archivedAt: null } } };
    }
    const held = this.held.find((candidate) => candidate.id === input!.params!.id)!;
    if (route === 'POST /api/held-answers/:id/cancel') {
      this.cancels.push(input!.params!.id);
      if (this.cancelUnknownOnce || !held) {
        this.cancelUnknownOnce = false;
        return { status: 404, body: { error: 'No such held answer', code: 'not_found' } };
      }
      if (held.state !== 'held') return { status: 409, body: { error: 'being sent', code: 'already_sending' } };
    }
    this.held = this.held.filter((candidate) => candidate !== held);
    return { status: 200, body: { ...held, state: route.endsWith('cancel') ? 'cancelled' : 'closed' } };
  };

  private now(held: HeldAnswer): HeldAnswer {
    const sendAt = this.sendAt.get(held.id);
    return sendAt === undefined ? held : { ...held, remainingMs: Math.max(sendAt - Date.now(), 0) };
  }

  private async hold(body: HoldBody): Promise<{ status: number; body: unknown }> {
    this.posts.push(body);
    if (this.lose === 'before') throw new TypeError('network');
    const refusal = this.refuse.get(body.itemId);
    if (refusal) return { status: refusal.status, body: { error: refusal.code, code: refusal.code } };
    const known = this.held.find((candidate) => candidate.id === body.id);
    if (known) return { status: 200, body: this.now(known) };
    if (this.held.some((candidate) => candidate.itemId === body.itemId && candidate.state === 'held')) {
      return { status: 409, body: { error: 'waiting', code: 'already_held' } };
    }
    const held: HeldAnswer = {
      id: body.id, source: body.source, itemId: body.itemId, rev: body.rev, state: 'held', title: `Question ${body.itemId}`,
      remainingMs: 5000, reasonCode: null, reason: null, answer: null,
    };
    this.held = [...this.held.filter((candidate) => candidate.itemId !== body.itemId), held];
    this.sendAt.set(held.id, Date.now() + held.remainingMs);
    if (this.lose === 'after') throw new TypeError('network');
    await this.replyGate;
    return { status: 201, body: held };
  }

  /** The held answers are given: they and their items leave the list. */
  send(): void {
    const sent = new Set(this.held.filter((held) => held.state === 'held').map((held) => held.itemId));
    this.items = this.items.filter((item) => !sent.has(item.itemId));
    this.held = this.held.filter((held) => !sent.has(held.itemId));
  }
}
