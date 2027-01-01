import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { OPERATOR_PRINCIPAL } from '../../shared/auth/Principal';
import { openDatabase, type SqliteDatabase } from '../../shared/db/Database';
import { SourceRefusal, type AnswerSource, type SourceItem } from './AnswerSource';
import type { HeldAnswer } from './HeldAnswer';
import { HeldAnswerService, type HoldInput } from './HeldAnswerService';
import { SqliteHeldAnswerRepository } from './SqliteHeldAnswerRepository';
import { FakeClock } from './testing/fakeClock';

const SECRET = 'secret-answer';
const ID = '0f8fad5b-d9cb-469f-a165-70867728950e';
const OTHER_ID = '7c9e6679-7425-40de-944b-e07fc1f90ae7';

/** A stand-in for what waits for answers: takes each `answerId` once. */
class FakeSource implements AnswerSource<unknown> {
  readonly items = new Map<string, SourceItem>();
  readonly taken: string[] = [];
  calls = 0;
  /** What the next call does before (or instead of) taking the answer. */
  next: (() => Promise<void>) | null = null;

  add(itemId: string, over: Partial<SourceItem> = {}): void {
    this.items.set(itemId, {
      source: 'action', itemId, threadId: 1, projectId: null, title: 'secret-title', open: true, rev: '1', irreversible: false,
      createdAt: '2026-01-01 00:00:00', kind: 'confirm', openFirst: false, choices: [], commentable: null, sessionId: null, ...over,
    });
  }

  list = () => [...this.items.values()];
  read = (itemId: string) => this.items.get(itemId) ?? null;
  detail = async (itemId: string) => this.read(itemId);

  check(_itemId: string, answer: unknown): void {
    if ((answer as { bad?: boolean }).bad) throw new SourceRefusal('invalid_answer', 'The answer does not fit');
  }

  async answer(itemId: string, { rev, answerId }: { rev: string; answer: unknown; answerId: string }): Promise<void> {
    this.calls++;
    const next = this.next;
    this.next = null;
    if (next) await next();
    if (this.taken.includes(answerId)) return;
    const item = this.items.get(itemId);
    if (!item) throw new SourceRefusal('not_found', 'It is gone');
    if (!item.open) throw new SourceRefusal('already_answered', 'It was answered');
    if (item.rev !== rev) throw new SourceRefusal('changed', 'It has changed');
    this.items.set(itemId, { ...item, open: false });
    this.taken.push(answerId);
  }
}

let db: SqliteDatabase;
let clock: FakeClock;
let source: FakeSource;
let blocked: string | null;
let events: HeldAnswer[];
let warnings: string[];
let listenerFails: boolean;
let service: HeldAnswerService;

/** A service over the same database, as the hub makes one when it starts. */
function makeService(): HeldAnswerService {
  return new HeldAnswerService({
    repo: new SqliteHeldAnswerRepository(db), sources: { action: source, session_request: source, wiki_proposal: source, run_decision: source, execution_approval: source, run_step: source, run_item: source, automation_fire: source }, blocked: () => blocked,
    clock, delayMs: 5000, warn: (message) => warnings.push(message),
    changed: (answer) => {
      if (listenerFails) throw new Error(`listener broke on ${SECRET}`);
      events.push(answer);
    },
  });
}

function restart(): void {
  service.stop();
  service = makeService();
  service.start();
}

beforeEach(() => {
  db = openDatabase(':memory:');
  clock = new FakeClock();
  source = new FakeSource();
  source.add('1');
  source.add('2');
  blocked = null;
  events = [];
  warnings = [];
  listenerFails = false;
  service = makeService();
});

afterEach(() => {
  service.stop();
  db.close();
});

const input = (over: Partial<HoldInput> = {}): HoldInput => ({ id: ID, source: 'action', itemId: '1', rev: '1', answer: { comment: SECRET }, ...over });
const hold = (over: Partial<HoldInput> = {}) => service.hold(input(over), OPERATOR_PRINCIPAL);
const row = (id = ID) => db.prepare('SELECT state, answer, title, reason_code, reason FROM held_answers WHERE id = ?').get(id) as
  { state: string; answer: string | null; title: string | null; reason_code: string | null; reason: string | null };
const refusal = (status: number, code: string) => expect.objectContaining({ status, code });

describe('holding', () => {
  it('gives the answer once, 5 seconds later, and keeps neither it nor the title', async () => {
    expect(hold()).toMatchObject({ created: true, answer: { state: 'held', remainingMs: 5000, answer: null } });
    await clock.advance(4999);
    expect(source.calls).toBe(0);
    await clock.advance(1);
    await clock.advance(60_000);
    expect(source.taken).toEqual([ID]);
    expect(source.calls).toBe(1);
    expect(row()).toMatchObject({ state: 'sent', answer: null, title: null });
    expect(events.map((event) => event.state)).toEqual(['held', 'sending', 'sent']);
  });

  it('returns the same one for the same ID, and refuses another answer under it', async () => {
    hold();
    expect(hold({ id: ID.toUpperCase() })).toMatchObject({ created: false, answer: { id: ID, state: 'held' } });
    expect(() => hold({ answer: { comment: 'else' } })).toThrow(refusal(409, 'id_reused'));
    await clock.advance(5000);
    expect(hold()).toMatchObject({ created: false, answer: { state: 'sent', title: null } });
    expect(source.calls).toBe(1);
  });

  it('holds one answer per item', () => {
    hold();
    expect(() => hold({ id: OTHER_ID })).toThrow(refusal(409, 'already_held'));
    expect(hold({ id: OTHER_ID, itemId: '2' }).created).toBe(true);
  });

  it.each<[string, Partial<HoldInput>, Partial<SourceItem>, number, string]>([
    ['of what is not there', { itemId: '9' }, {}, 404, 'not_found'],
    ['of what is closed', {}, { open: false }, 409, 'not_open'],
    ['of what has changed', {}, { rev: '2' }, 409, 'changed'],
    ['to be opened first, without the detail opened', {}, { openFirst: true }, 409, 'open_detail_first'],
    ['that does not fit', { answer: { bad: true } }, {}, 400, 'invalid_answer'],
  ])('refuses one %s', (_name, over, item, status, code) => {
    source.add('1', item);
    expect(() => hold(over)).toThrow(refusal(status, code));
    expect(service.list()).toEqual([]);
  });

  it('takes one that cannot be undone once the detail was opened', () => {
    source.add('1', { openFirst: true });
    expect(hold({ openedDetail: true }).created).toBe(true);
  });
});

describe('a listener that throws', () => {
  it('stops neither the holding nor the sending, and is warned of by the ID alone', async () => {
    listenerFails = true;
    expect(hold().created).toBe(true);
    await clock.advance(5000);
    expect(source.taken).toEqual([ID]);
    expect(row().state).toBe('sent');
    expect(warnings).toHaveLength(3);
    expect(warnings.every((warning) => warning.includes(ID) && !warning.includes(SECRET))).toBe(true);
  });
});

describe('taking back', () => {
  it('gives nothing and leaves the item open; a second time succeeds too', async () => {
    hold();
    expect(service.cancel(ID)).toMatchObject({ state: 'cancelled', remainingMs: 0 });
    expect(service.cancel(ID).state).toBe('cancelled');
    await clock.advance(10_000);
    expect(source.calls).toBe(0);
    expect(source.read('1')!.open).toBe(true);
    expect(row()).toMatchObject({ state: 'cancelled', answer: null, title: null });
  });

  it('is refused once the time is up: only one of the two happens', async () => {
    let release = () => {};
    source.next = () => new Promise<void>((resolve) => { release = resolve; });
    hold();
    await clock.advance(5000);
    expect(() => service.cancel(ID)).toThrow(refusal(409, 'already_sending'));
    release();
    await clock.advance(0);
    expect(() => service.cancel(ID)).toThrow(refusal(409, 'already_sending'));
    expect(source.taken).toEqual([ID]);
  });

  it('does not know an ID that was never held', () => {
    expect(() => service.cancel(ID)).toThrow(refusal(404, 'not_found'));
  });
});

describe('a refusal at the time of sending', () => {
  it.each<[string, () => void, string]>([
    ['it was answered directly', () => source.add('1', { open: false }), 'already_answered'],
    ['it was changed', () => source.add('1', { rev: '2' }), 'changed'],
    ['it is gone', () => source.items.delete('1'), 'not_found'],
    ['the machine cannot be reached', () => { source.next = async () => { throw new SourceRefusal('unreachable', 'No way there'); }; }, 'unreachable'],
  ])('comes back with why and the answer when %s, and is not tried again', async (_name, happen, code) => {
    hold();
    happen();
    await clock.advance(5000);
    await clock.advance(60_000);
    expect(source.calls).toBe(1);
    expect(service.list()).toMatchObject([{ state: 'returned', reasonCode: code, answer: { comment: SECRET }, title: 'secret-title' }]);
  });

  it('comes back as failed for an error that is no refusal, without its text anywhere', async () => {
    source.next = async () => { throw new Error(`broke on ${SECRET}`); };
    hold();
    await clock.advance(5000);
    expect(row()).toMatchObject({ state: 'returned', reason_code: 'failed' });
    expect(row().reason).not.toContain(SECRET);
    expect(warnings).toHaveLength(1);
    expect(warnings.join()).not.toContain(SECRET);
  });

  it('is put away by the user, or by answering the same item again', async () => {
    source.next = async () => { throw new SourceRefusal('unreachable', 'No way there'); };
    hold();
    expect(() => service.dismiss(ID)).toThrow(refusal(409, 'not_returned'));
    await clock.advance(5000);
    expect(hold({ id: OTHER_ID }).created).toBe(true);
    expect(row()).toEqual({ state: 'closed', answer: null, title: null, reason_code: 'unreachable', reason: null });
    expect(events).toContainEqual(expect.objectContaining({ id: ID, state: 'closed' }));
    expect(service.dismiss(ID).state).toBe('closed');

    service.cancel(OTHER_ID);
    source.next = async () => { throw new SourceRefusal('unreachable', 'No way there'); };
    hold({ id: '16fd2706-8baf-433b-82eb-8c7fada847da' });
    await clock.advance(5000);
    expect(service.dismiss('16fd2706-8baf-433b-82eb-8c7fada847da')).toMatchObject({ state: 'closed', title: null, answer: null });
    expect(service.list()).toEqual([]);
  });

  it('does not hold up the others while a source takes long', async () => {
    source.next = () => new Promise<void>(() => {});
    hold();
    await clock.advance(5000);
    hold({ id: OTHER_ID, itemId: '2' });
    await clock.advance(5000);
    expect(source.taken).toEqual([OTHER_ID]);
    expect(row()).toMatchObject({ state: 'sending' });
  });
});

describe('while nothing may be sent', () => {
  it('waits, and sends once it may', async () => {
    hold();
    blocked = 'rollback_in_progress';
    await clock.advance(5000);
    await clock.advance(5000);
    expect(source.calls).toBe(0);
    expect(row().state).toBe('held');
    blocked = null;
    await clock.advance(5000);
    expect(row().state).toBe('sent');
  });

  it('keeps one waiting that failed because it was held back meanwhile', async () => {
    source.next = async () => { blocked = 'rollback_in_progress'; throw new Error('held back'); };
    hold();
    await clock.advance(5000);
    expect(row().state).toBe('sending');
    blocked = null;
    await clock.advance(5000);
    expect(row().state).toBe('sent');
  });
});

describe('across a restart of the hub', () => {
  it('sends a held one after the time left, or at once when that is past', async () => {
    hold();
    await clock.advance(3000);
    restart();
    await clock.advance(1999);
    expect(source.calls).toBe(0);
    await clock.advance(1);
    expect(source.taken).toEqual([ID]);

    hold({ id: OTHER_ID, itemId: '2' });
    service.stop();
    await clock.advance(60_000);
    restart();
    await clock.advance(0);
    expect(source.taken).toEqual([ID, OTHER_ID]);
  });

  it.each([[-3_600_000], [3_600_000]])('waits between 0 and 5 seconds when the clock moved by %i ms', async (moved) => {
    hold();
    clock.jump(moved);
    restart();
    expect(service.list()[0].remainingMs).toBeGreaterThanOrEqual(0);
    expect(service.list()[0].remainingMs).toBeLessThanOrEqual(5000);
    await clock.advance(5000);
    expect(source.taken).toEqual([ID]);
  });

  it('sends one again that was about to be given', async () => {
    hold();
    service.stop();
    new SqliteHeldAnswerRepository(db).take(ID);
    restart();
    await clock.advance(0);
    expect(source.taken).toEqual([ID]);
    expect(row().state).toBe('sent');
  });

  it('does not give one twice that was already in', async () => {
    hold();
    service.stop();
    new SqliteHeldAnswerRepository(db).take(ID);
    await source.answer('1', { rev: '1', answer: {}, answerId: ID });
    restart();
    await clock.advance(0);
    expect(source.taken).toEqual([ID]);
    expect(row().state).toBe('sent');
  });

  it('keeps one as being sent when it fails because the hub stops', async () => {
    let fail = () => {};
    source.next = () => new Promise<void>((_resolve, reject) => { fail = () => reject(new Error('the hub is stopping')); });
    hold();
    await clock.advance(5000);
    service.stop();
    fail();
    await clock.advance(0);
    expect(row()).toMatchObject({ state: 'sending', reason_code: null });
    restart();
    await clock.advance(0);
    expect(row().state).toBe('sent');
  });
});
