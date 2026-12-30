// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import i18n from '../../../i18n';
import { callApiWithStatus } from '../../../api/contractClient';
import { ConfirmProvider } from '../../../hooks/useConfirm';
import { HotkeyProvider } from '../../../hooks/useHotkeys';
import type { NotificationHandlers } from '../../../hooks/useNotificationChannel';
import ReadScopeGate from '../../ReadScopeGate';
import { ThreadActivityContext, type ActivityHost } from '../activity/threadActivityContext';
import { MIN_READ_GAP_MS } from '../activity/useThreadActivity';
import { aThread } from '../testThreads';
import type { ThreadDetail } from '../threadTypes';
import ReferencesTab from './ReferencesTab';

const mocks = vi.hoisted(() => ({ notify: [] as { current: NotificationHandlers }[], readOnly: false }));

vi.mock('../../../api/contractClient', () => ({ callApiWithStatus: vi.fn() }));
vi.mock('../../editor/CodeEditorView', () => ({
  default: ({ value, onChange }: { value: string; onChange: (value: string) => void }) => (
    <textarea aria-label="editor" defaultValue={value} onChange={(event) => onChange(event.target.value)} />
  ),
}));
vi.mock('../../../hooks/useNotificationChannel', async () => {
  const { useEffect, useRef } = await import('react');
  return {
    useNotificationChannel: (handlers: NotificationHandlers) => {
      const ref = useRef(handlers);
      ref.current = handlers;
      useEffect(() => {
        mocks.notify.push(ref);
        return () => { mocks.notify.splice(mocks.notify.indexOf(ref), 1); };
      }, []);
    },
  };
});
vi.mock('../../../hooks/useAuthSelf', () => ({ useAuthSelf: () => ({ loading: false }), useIsReadOnly: () => mocks.readOnly }));
vi.mock('../../../hooks/useChatSessions', () => ({ useChatSessions: () => [{ id: 9, number: 41, title: 'fix \u202Ethe bug', taskId: 612 }] }));
vi.mock('../../../hooks/useWorkspaceCatalog', () => ({ useWorkspaceCatalog: () => ({ allProjects: [], allTasks: [] }) }));
vi.mock('../../../hooks/useCrossProjectNavigation', () => ({ useCrossProjectNavigation: () => ({ openTerminal: vi.fn() }) }));
vi.mock('../../../hooks/useServerPath', () => ({ useServerPathApi: () => () => null }));
vi.mock('../../../hooks/useIsMobile', () => ({ useIsMobile: () => false }));
vi.mock('../../../hooks/useVirtualKeyboard', () => ({ useVirtualKeyboard: () => false }));
vi.mock('../../frame/next/tabs/useContainerSize', () => ({ useContainerSize: () => ({ width: 900, height: 600 }) }));
vi.mock('../../frame/next/useOpenThread', () => ({ useOpenThread: () => vi.fn() }));

type Writer = { kind: 'operator' } | { kind: 'session'; sessionId: number };
interface Saved { body: string; version: number; updatedBy: Writer | null; updatedAt: string | null }
type Answer = { status: number; body: unknown };

/** The hub's note of each thread, with its rules: the same body makes no version, another base is refused. */
let notes: Map<string, Saved[]>;
let archived: Set<string>;
let gone: Set<string>;
/** Takes the next PUT: `apply` does what the hub would, when the test says so. */
let references: object[];
let holdPut: ((apply: () => Answer) => Promise<Answer>) | null;

/** Holds one read of a note: the one after `skip` others. */
let holdGet: { skip: number; held: (apply: () => Answer) => Promise<Answer> } | null;

const current = (id: string): Saved => notes.get(id)?.at(-1) ?? { body: '', version: 0, updatedBy: null, updatedAt: null };
const write = (id: string, body: string, updatedBy: Writer = { kind: 'operator' }) => {
  const next = { body, version: current(id).version + 1, updatedBy, updatedAt: '2027-01-01T00:00:00.000Z' };
  notes.set(id, [...(notes.get(id) ?? []), next]);
  return next;
};
const refusal = (status: number, code: string): Answer => ({ status, body: { error: code, code } });
const put = (id: string, { body, baseVersion }: { body: string; baseVersion: number }): Answer => {
  if (gone.has(id)) return refusal(404, 'thread_not_found');
  if (archived.has(id)) return refusal(409, 'thread_archived');
  if (body === current(id).body) return { status: 200, body: current(id) };
  if (baseVersion !== current(id).version) return { status: 409, body: { error: 'note_changed', code: 'note_changed', note: current(id) } };
  return { status: 200, body: write(id, body) };
};

const hub = async (route: string, input: { params: Record<string, string>; body?: never }): Promise<Answer> => {
  const { id, version } = input?.params ?? {};
  if (route === 'GET /api/threads/:id/references') return { status: 200, body: references };
  if (route === 'GET /api/threads/:id/note') {
    const apply = () => (gone.has(id) ? refusal(404, 'thread_not_found') : { status: 200, body: current(id) });
    if (!holdGet || holdGet.skip-- > 0) return apply();
    const { held } = holdGet;
    holdGet = null;
    return held(apply);
  }
  if (route === 'PUT /api/threads/:id/note') {
    const apply = () => put(id, input.body!);
    if (!holdPut) return apply();
    const held = holdPut;
    holdPut = null;
    return held(apply);
  }
  if (route === 'GET /api/threads/:id/note/versions') return { status: 200, body: [...(notes.get(id) ?? [])].reverse().map(({ body: _, ...rest }) => rest) };
  if (route === 'GET /api/threads/:id/note/versions/:version') {
    const found = notes.get(id)?.find((entry) => String(entry.version) === version);
    return found ? { status: 200, body: found } : refusal(404, 'note_version_not_found');
  }
  return { status: 500, body: {} };
};

const puts = () => vi.mocked(callApiWithStatus).mock.calls.filter(([route]) => route === 'PUT /api/threads/:id/note')
  .map(([, input]) => input as unknown as { params: { id: string }; body: { body: string; baseVersion: number } });

const setDirty = vi.fn();
const refreshDetail = vi.fn(() => 2);
const host = (threadId: number, archivedAt: string | null): ActivityHost => ({
  threadId,
  detail: {
    data: { ...aThread(threadId), archivedAt, parent: null, subthreads: [], conversationList: [] } as unknown as ThreadDetail,
    error: null, loading: false, dataSeq: 1, refresh: refreshDetail,
  },
  open: vi.fn() as unknown as ActivityHost['open'],
  canOpen: () => true,
  panelId: (kind) => `panel-${kind}`,
  selectConversation: vi.fn(),
});

const tree = (threadId = 612, archivedAt: string | null = null) => (
  <HotkeyProvider>
    <ConfirmProvider>
      <ThreadActivityContext.Provider value={host(threadId, archivedAt)}>
        <ReadScopeGate><ReferencesTab isVisible setDirty={setDirty} /></ReadScopeGate>
      </ThreadActivityContext.Provider>
    </ConfirmProvider>
  </HotkeyProvider>
);
const settle = (ms = 50) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const mount = async () => {
  const view = render(tree());
  await settle();
  return view;
};
const click = async (name: string | RegExp, within_: HTMLElement = document.body) => {
  fireEvent.click(within(within_).getByRole('button', { name }));
  await settle();
};
const edit = async () => {
  await mount();
  await click('Edit');
};
const editor = () => screen.getByLabelText('editor') as HTMLTextAreaElement;
const type = async (text: string) => {
  fireEvent.change(editor(), { target: { value: text } });
  await settle();
};
const notified = async (threadId = 612) => {
  await act(async () => { for (const ref of mocks.notify) ref.current.onThreadNoteUpdated?.(threadId); });
  await settle(MIN_READ_GAP_MS);
};
const saveButton = () => screen.getByRole('button', { name: /^(Save|Saving…)$/ }) as HTMLButtonElement;
const isDirty = () => setDirty.mock.calls.at(-1)?.[0] === true;
const confirmWith = (name: string) => click(name, screen.getByRole('alertdialog'));
const held = () => {
  let release = () => {};
  let fail = () => {};
  holdPut = (apply) => new Promise((resolve, reject) => {
    release = () => resolve(apply());
    fail = () => { apply(); reject(new TypeError('lost')); };
  });
  return { release: async () => { release(); await settle(); }, lose: async () => { fail(); await settle(); } };
};
/** After a notice the section reads first, and the editor then: that second read is held. */
const heldRead = () => {
  let release = () => {};
  holdGet = { skip: 1, held: (apply) => new Promise((resolve) => { release = () => resolve(apply()); }) };
  return async () => { release(); await settle(); };
};
const openVersion = async (version: number) => {
  await click('Earlier versions');
  await click(new RegExp(`Version ${version}\\b`));
};

beforeEach(async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  await i18n.changeLanguage('en');
  localStorage.clear();
  notes = new Map();
  archived = new Set();
  gone = new Set();
  holdPut = null;
  holdGet = null;
  references = [];
  mocks.readOnly = false;
  setDirty.mockClear();
  refreshDetail.mockClear();
  vi.mocked(callApiWithStatus).mockReset().mockImplementation(hub as never);
});
afterEach(() => { cleanup(); vi.useRealTimers(); });

describe('writing the note', () => {
  it('writes one never written, from version 0, one version a save and one request a press', async () => {
    await edit();
    expect(editor().value).toBe('');
    await type('first');
    expect(isDirty()).toBe(true);
    const reply = held();
    fireEvent.click(saveButton());
    fireEvent.keyDown(editor(), { key: 's', ctrlKey: true });
    await settle();
    await reply.release();
    expect(puts()).toEqual([{ params: { id: '612' }, body: { body: 'first', baseVersion: 0 } }]);
    expect(isDirty()).toBe(false);
  });

  it('saves with the keyboard, and saves an empty note as a version of its own', async () => {
    write('612', 'something');
    await edit();
    await type('');
    fireEvent.keyDown(editor(), { key: 's', metaKey: true });
    await settle();
    expect(current('612')).toMatchObject({ version: 2, body: '' });
  });

  it('keeps what is written while a save is under way', async () => {
    await edit();
    await type('one');
    const reply = held();
    fireEvent.click(saveButton());
    await settle();
    await type('one two');
    await notified();
    await reply.release();
    expect(editor().value).toBe('one two');
    expect(isDirty()).toBe(true);
    expect(screen.queryByText(/updated elsewhere/)).toBeNull();
    fireEvent.click(saveButton());
    await settle();
    expect(current('612')).toMatchObject({ version: 2, body: 'one two' });
  });

  it('makes no second version and no conflict when the reply of a save was lost', async () => {
    await edit();
    await type('once');
    const reply = held();
    fireEvent.click(saveButton());
    await settle();
    await reply.lose();
    expect(screen.getByText(/Could not reach the hub/)).toBeTruthy();
    expect(editor().value).toBe('once');
    await settle(60_000);
    expect(puts()).toHaveLength(1);
    fireEvent.click(saveButton());
    await settle();
    expect(current('612').version).toBe(1);
    expect(screen.queryByText(/Not saved/)).toBeNull();
    expect(isDirty()).toBe(false);
  });

  it('does not write another thread\u2019s note, nor show this one\u2019s there, when the thread changes during a save', async () => {
    write('700', 'of the other');
    const view = await mount();
    await click('Edit');
    await type('for 612');
    const reply = held();
    fireEvent.click(saveButton());
    await settle();
    view.rerender(tree(700));
    await settle();
    await click('Edit');
    await type('for 700');
    await reply.release();
    expect(editor().value).toBe('for 700');
    expect(current('612').body).toBe('for 612');
    fireEvent.click(saveButton());
    await settle();
    expect(puts().map((sent) => [sent.params.id, sent.body.body])).toEqual([['612', 'for 612'], ['700', 'for 700']]);
  });

  it('keeps the tab\u2019s mark for the note when the dialog that renames a reference has gone', async () => {
    references = [{
      id: 1, threadId: 612, kind: 'url', target: { url: 'https://example.com/a' }, title: 'page', automatic: false, artifact: false,
      createdBy: { kind: 'operator', id: null }, createdAt: '2027-01-01 00:00:00',
    }];
    await edit();
    await type('unsaved');
    await click('Actions for page');
    fireEvent.click(screen.getByRole('menuitem', { name: 'Rename' }));
    await settle();
    const dialog = screen.getByRole('dialog');
    fireEvent.change(within(dialog).getByRole('textbox'), { target: { value: 'another' } });
    await settle();
    await click('Close', dialog);
    expect(isDirty()).toBe(true);
    await type('');
    expect(isDirty()).toBe(false);
  });

  it('asks before the writing is stopped with something unsaved', async () => {
    await edit();
    await type('not saved');
    await click('Stop editing');
    await confirmWith('Cancel');
    expect(editor().value).toBe('not saved');
    await click('Stop editing');
    await confirmWith('Discard and stop');
    expect(screen.queryByLabelText('editor')).toBeNull();
    expect(isDirty()).toBe(false);
  });

  it('takes 100,000 characters counted as the hub counts them, and not one more', async () => {
    await edit();
    await type('😀'.repeat(100_000));
    expect(screen.getByText('0 characters left')).toBeTruthy();
    expect(saveButton().disabled).toBe(false);
    await type('😀'.repeat(100_001));
    expect(screen.getByText(/^1 character over/)).toBeTruthy();
    expect(saveButton().disabled).toBe(true);
    fireEvent.keyDown(editor(), { key: 's', ctrlKey: true });
    await settle();
    expect(puts()).toHaveLength(0);
  });

  it('keeps the text and says why when the hub refuses it', async () => {
    await edit();
    await type('broken');
    holdPut = async () => refusal(400, 'invalid_note');
    fireEvent.click(saveButton());
    await settle();
    expect(screen.getByText(/cannot be saved/)).toBeTruthy();
    expect(editor().value).toBe('broken');
  });

  it.each([
    ['archived', () => archived.add('612'), /was archived, so the note cannot be saved/],
    ['gone', () => gone.add('612'), /was not found/],
  ])('keeps the text to be copied when the thread is %s under it', async (_, happen, said) => {
    await edit();
    await type('kept');
    happen();
    fireEvent.click(saveButton());
    await settle();
    expect(screen.getByText(said)).toBeTruthy();
    expect(editor().value).toBe('kept');
    expect(screen.getByRole('button', { name: 'Copy text' })).toBeTruthy();
    expect(refreshDetail).toHaveBeenCalled();
  });

  it('cannot be saved once the thread is seen to be archived', async () => {
    const view = await mount();
    await click('Edit');
    await type('kept');
    view.rerender(tree(612, '2027-01-02 00:00:00'));
    await settle();
    expect(saveButton().disabled).toBe(true);
    expect(editor().value).toBe('kept');
  });

  it('keeps nothing of the text in the browser\u2019s storage, nor on screen once the device may only read', async () => {
    const view = await mount();
    await click('Edit');
    await type('secret words');
    expect(JSON.stringify({ ...localStorage, ...sessionStorage })).not.toContain('secret words');
    mocks.readOnly = true;
    view.rerender(tree());
    await settle();
    expect(document.body.innerHTML).not.toContain('secret words');
    expect(isDirty()).toBe(false);
  });
});

describe('a note changed elsewhere', () => {
  const conflict = async () => {
    write('612', 'start');
    await edit();
    await type('mine');
    write('612', 'theirs', { kind: 'session', sessionId: 9 });
    fireEvent.click(saveButton());
    await settle();
    expect(screen.getByText('Not saved: the note was updated elsewhere to version 2.')).toBeTruthy();
  };

  it('keeps both texts and overwrites only the version that was shown', async () => {
    await conflict();
    expect(editor().value).toBe('mine');
    await click('Compare changes');
    const diff = screen.getByRole('dialog');
    expect(diff.textContent).toContain('theirs');
    expect(diff.textContent).toContain('mine');
    await click('Close comparison', diff);
    write('612', 'theirs, later');
    await notified();
    await click('Save mine');
    expect(puts().at(-1)!.body.baseVersion).toBe(2);
    expect(current('612').body).toBe('theirs, later');
    expect(screen.getByText('Not saved: the note was updated elsewhere to version 3.')).toBeTruthy();
    await click('Save mine');
    expect(current('612')).toMatchObject({ version: 4, body: 'mine' });
  });

  it('reads the newest when theirs is loaded, also when it changed while being asked', async () => {
    await conflict();
    await click('Load theirs');
    write('612', 'theirs, later');
    await notified();
    expect(editor().value).toBe('mine');
    await confirmWith('Load theirs');
    expect(editor().value).toBe('theirs, later');
    expect(isDirty()).toBe(false);
  });

  it('says so and keeps the text while something is unsaved, and takes the new one otherwise', async () => {
    write('612', 'start');
    await edit();
    write('612', 'second');
    await notified();
    expect(editor().value).toBe('second');
    await type('mine');
    write('612', 'third');
    await notified();
    expect(editor().value).toBe('mine');
    expect(screen.getByText(/updated elsewhere \(version 3\)/)).toBeTruthy();
  });

  it('offers to read again when the newer note could not be read, and takes nothing away meanwhile', async () => {
    write('612', 'start');
    await edit();
    write('612', 'second');
    let failed = false;
    vi.mocked(callApiWithStatus).mockImplementation((async (route: string, input: never) => {
      // The section reads first, to hear of the version; the editor's own read is the one that is lost.
      if (route === 'GET /api/threads/:id/note' && !failed && vi.mocked(callApiWithStatus).mock.calls.filter(([called]) => called === route).length === 4) {
        failed = true;
        throw new TypeError('lost');
      }
      return hub(route, input);
    }) as never);
    await notified();
    expect(failed).toBe(true);
    expect(editor().value).toBe('start');
    await click('Try again');
    expect(editor().value).toBe('second');
  });

  it('keeps the field while it reads the newer note, and leaves what is typed meanwhile', async () => {
    write('612', 'start');
    await edit();
    write('612', 'second');
    const release = heldRead();
    await notified();
    expect(editor().value).toBe('start');
    await type('typed while reading');
    await release();
    expect(editor().value).toBe('typed while reading');
    expect(screen.getByText(/updated elsewhere \(version 2\)/)).toBeTruthy();
    await type('start');
    expect(editor().value).toBe('second');
  });

  it('takes the newer note when nothing was typed while it was read', async () => {
    write('612', 'start');
    await edit();
    write('612', 'second');
    const release = heldRead();
    await notified();
    expect(editor().value).toBe('start');
    await release();
    expect(editor().value).toBe('second');
    expect(isDirty()).toBe(false);
  });

  it('can still save over the shown version when a late read ends after the conflict', async () => {
    write('612', 'start');
    await edit();
    write('612', 'second');
    const release = heldRead();
    await notified();
    await type('mine');
    fireEvent.click(saveButton());
    await settle();
    await release();
    await click('Save mine');
    expect(current('612')).toMatchObject({ version: 3, body: 'mine' });
  });

  it('does not replace the field while an input method is composing in it', async () => {
    write('612', 'start');
    await edit();
    write('612', 'second');
    const release = heldRead();
    await notified();
    const field = editor();
    fireEvent.compositionStart(field);
    await release();
    expect(editor()).toBe(field);
    expect(editor().value).toBe('start');
    fireEvent.compositionEnd(field);
    await settle();
    expect(editor().value).toBe('second');
  });

  it('says nothing of the notice of its own save', async () => {
    await edit();
    await type('mine');
    fireEvent.click(saveButton());
    await settle();
    await notified();
    await type('mine, more');
    expect(screen.queryByText(/updated elsewhere/)).toBeNull();
  });
});

describe('earlier versions', () => {
  const two = () => {
    write('612', 'old text\u200B');
    write('612', 'new text', { kind: 'session', sessionId: 9 });
  };

  it('names who wrote each, with what cannot be seen shown as its code', async () => {
    two();
    await mount();
    await click('Earlier versions');
    const list = screen.getByRole('dialog');
    expect(list.textContent).toContain('W-41 fix U+202Ethe bug');
    expect(list.textContent).toContain('You');
    await click(/Version 1\b/);
    const diff = screen.getAllByRole('dialog').at(-1)!;
    expect(diff.textContent).toContain('Version 1 compared with now (version 2)');
    expect(diff.textContent).toContain('U+200B');
  });

  it('puts a version into the text without saving it', async () => {
    two();
    await mount();
    await openVersion(1);
    await click('Restore this version');
    expect(editor().value).toBe('old text\u200B');
    expect(isDirty()).toBe(true);
    expect(puts()).toHaveLength(0);
  });

  it('overwrites nothing unseen when others\u2019 and its own saves end while it asks to replace', async () => {
    two();
    await edit();
    await type('saving this');
    const reply = held();
    fireEvent.click(saveButton());
    await settle();
    await type('and writing on');
    await openVersion(1);
    await click('Restore this version');
    await reply.release();
    write('612', 'theirs');
    await notified();
    await confirmWith('Replace');
    expect(editor().value).toBe('old text\u200B');
    fireEvent.click(saveButton());
    await settle();
    expect(current('612').body).toBe('theirs');
    expect(screen.getByText(/Not saved/)).toBeTruthy();
  });

  it.each([
    ['before the note is being edited', async () => { await mount(); }],
    ['while it is edited with nothing unsaved', async () => { await edit(); }],
    ['while something is written', async () => { await edit(); await type('writing'); }],
  ])('overwrites no version that was not compared, restoring %s', async (_, start) => {
    two();
    await start();
    await openVersion(1);
    write('612', 'third, never seen');
    await notified();
    const diff = screen.getAllByRole('dialog').at(-1)!;
    expect(diff.textContent).toContain('Updated elsewhere');
    await click('Restore this version', diff);
    if (screen.queryByRole('alertdialog')) await confirmWith('Replace');
    expect(editor().value).toBe('old text\u200B');
    fireEvent.click(saveButton());
    await settle();
    expect(current('612').body).toBe('third, never seen');
    expect(puts().at(-1)!.body.baseVersion).toBe(2);
    expect(screen.getByText('Not saved: the note was updated elsewhere to version 3.')).toBeTruthy();
    await click('Save mine');
    expect(current('612')).toMatchObject({ version: 4, body: 'old text\u200B' });
  });

  it('keeps a restored text to be saved also when it reads the same as the note it was compared with', async () => {
    write('612', 'A');
    write('612', 'B');
    write('612', 'A');
    await mount();
    await openVersion(1);
    write('612', 'C, never seen');
    await notified();
    await click('Restore this version', screen.getAllByRole('dialog').at(-1)!);
    await settle(MIN_READ_GAP_MS);
    expect(editor().value).toBe('A');
    expect(isDirty()).toBe(true);
    fireEvent.click(saveButton());
    await settle();
    expect(puts().at(-1)!.body).toEqual({ body: 'A', baseVersion: 3 });
    expect(screen.getByText('Not saved: the note was updated elsewhere to version 4.')).toBeTruthy();
    expect(current('612').body).toBe('C, never seen');
  });

  it('keeps the compared version as the base when a save of its own ends after the comparison', async () => {
    two();
    await edit();
    await type('saving this');
    const reply = held();
    fireEvent.click(saveButton());
    await settle();
    await openVersion(1);
    await click('Restore this version');
    await reply.release();
    if (screen.queryByRole('alertdialog')) await confirmWith('Replace');
    fireEvent.click(saveButton());
    await settle();
    expect(current('612').body).toBe('saving this');
    expect(screen.getByText(/Not saved/)).toBeTruthy();
  });

  it('takes no version but the one pressed when another arrives under the finger', async () => {
    two();
    await mount();
    await click('Earlier versions');
    const row = () => screen.getByRole('button', { name: /Version 2\b/ });
    fireEvent.pointerDown(row(), { pointerId: 1, pointerType: 'touch', isPrimary: true });
    write('612', 'third');
    await notified();
    expect(screen.getByRole('button', { name: /Version 3\b/ })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Version 3\b/ }));
    await settle();
    expect(screen.getByText('The row changed, so nothing was done. Press it again.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Restore this version' })).toBeNull();
  });

  it('reads the list again when the version is no longer kept', async () => {
    two();
    await mount();
    await click('Earlier versions');
    notes.set('612', [current('612')]);
    await click(/Version 1\b/);
    expect(screen.getByText(/no longer kept\. The list/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Version 1\b/ })).toBeNull();
  });

  it('can be read but not restored in an archived thread', async () => {
    two();
    render(tree(612, '2027-01-02 00:00:00'));
    await settle();
    expect(screen.queryByRole('button', { name: 'Edit' })).toBeNull();
    await openVersion(1);
    expect(screen.queryByRole('button', { name: 'Restore this version' })).toBeNull();
  });
});
