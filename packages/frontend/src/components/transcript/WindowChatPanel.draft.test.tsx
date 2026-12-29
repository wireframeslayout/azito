// @vitest-environment jsdom
// What is being written in a terminal window's chat belongs to the panel: the conversation and the view may change under it.
import { StrictMode } from 'react';
import { act, cleanup, fireEvent, render, within } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import i18n from '../../i18n';
import WindowChatPanel from './WindowChatPanel';
import { forgetDrafts } from './composerDraftStore';
import { loadDraft, saveDraft } from './transcriptDrafts';
import { HotkeyProvider } from '../../hooks/useHotkeys';

vi.mock('../../hooks/useIsMobile', () => ({ useIsMobile: () => false }));
vi.mock('../../hooks/useServerPath', () => ({ useServerPath: () => null }));
vi.mock('../../hooks/useToast', () => ({ useToast: () => ({ showToast: vi.fn() }) }));
vi.mock('../../hooks/useNotificationChannel', () => ({ useNotificationChannel: () => {} }));
// jsdom sends nothing with progress: the upload goes through the same stubbed `fetch` as the rest.
vi.mock('../../api/client', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../api/client')>(),
  postFormWithProgress: async (path: string, form: FormData) => {
    const response = await fetch(`/api${path}`, { method: 'POST', body: form });
    return { status: response.status, body: await response.json() };
  },
}));

type Answer = { status: number; body: unknown };

/** The conversation the window runs; null before it has one. */
let conversation: string | null;
let inputAnswer: () => Promise<Answer>;
let uploadAnswer: () => Promise<Answer>;
let resolveGate: Promise<void>;

const json = ({ status, body }: Answer) => new Response(JSON.stringify(body), { status });
const ok = { status: 200, body: { ok: true } };
const PATH = '/h/.azito/attachments/g2-w5/1700000000000_0123abcd_shot.png';
const stored = { status: 200, body: { path: PATH, name: 'shot.png', size: 1 } };

beforeAll(async () => { await i18n.changeLanguage('ja'); });

beforeEach(() => {
  URL.createObjectURL = vi.fn(() => 'blob:shot');
  URL.revokeObjectURL = vi.fn();
  vi.useFakeTimers();
  localStorage.clear();
  conversation = null;
  inputAnswer = async () => ok;
  uploadAnswer = async () => stored;
  resolveGate = Promise.resolve();
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    if (url.includes('/api/transcripts/resolve-window')) {
      await resolveGate;
      const base = { paneId: '%1', agentType: 'claude', agentDetected: true };
      return json({ status: 200, body: conversation ? { ...base, resolved: true, sessionId: conversation } : { ...base, resolved: false, reason: 'no_recent_session' } });
    }
    if (url.includes('/api/input-candidates')) {
      const model = { trigger: '/', kind: 'command', name: 'model', insert: '/model ', options: [{ value: 'opus', label: 'Opus', insert: '/model opus' }] };
      return json({ status: 200, body: { state: 'ready', candidates: [model] } });
    }
    if (url.includes('/api/transcripts/window-input')) return json(await inputAnswer());
    if (url.includes('/attachments')) return json(await uploadAnswer());
    // What this screen no longer holds is read back.
    if (url.includes('/media-url')) return json({ status: 200, body: { url: '/api/media/signed' } });
    if (url === '/api/media/signed') return new Response('x');
    if (url.includes('/subagents/')) return json({ status: 200, body: { entries: [], nextOffset: 0, truncated: false, startOffset: 0, hasOlder: false } });
    if (url.includes('/subagents')) {
      const agent = { id: 'sub', name: 'worker', description: '', agentType: 'general', model: null, status: 'finished', toolUseId: null, startedAtMs: 1 };
      return json({ status: 200, body: { sessionId: conversation, subagents: [agent] } });
    }
    if (url.includes('/api/transcripts/claude/')) return json({ status: 200, body: { entries: [], nextOffset: 0, truncated: false, startOffset: 0, hasOlder: false } });
    return json({ status: 404, body: { error: `unexpected ${url}` } });
  }));
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  vi.stubGlobal('IntersectionObserver', class { observe() {} disconnect() {} });
  Element.prototype.scrollTo = () => {};
});

afterEach(() => {
  cleanup();
  forgetDrafts();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const pass = (ms = 0) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

function deferred<T>() {
  let settle!: (value: T) => void;
  const promise = new Promise<T>((resolve) => { settle = resolve; });
  return { promise, settle: async (value: T) => { await act(async () => settle(value)); await pass(); } };
}

async function open(windowId = 5) {
  const slot = document.body.appendChild(document.createElement('div'));
  const element = (id: number) => <StrictMode><HotkeyProvider><WindowChatPanel windowId={id} serverName="srv" subagentSlot={slot} onOpenTerminal={() => {}} /></HotkeyProvider></StrictMode>;
  const view = render(element(windowId), { container: document.body.appendChild(document.createElement('div')) });
  await pass();
  const inside = within(view.container);
  const box = () => view.container.querySelector('textarea') as HTMLTextAreaElement;
  /** The names of the files shown under the input. */
  const attached = () => within(view.container).queryAllByRole('img', { name: 'shot.png' }).length;
  return {
    box,
    attached,
    type: (value: string) => fireEvent.change(box(), { target: { value } }),
    /** The send button, pressed as a touch device does it: right at the end of a conversion, before any timer. */
    finishAndSend: async (how: 'button' | 'keys') => {
      await act(async () => {
        fireEvent.compositionEnd(box());
        if (how === 'button') fireEvent.click(inside.getByRole('button', { name: i18n.t('transcript:promptBar.sendWithShortcut') }));
        else fireEvent.keyDown(box(), { key: 'Enter', ctrlKey: true });
      });
      await pass();
    },
    enter: async () => { fireEvent.keyDown(box(), { key: 'Enter' }); await pass(); },
    send: async () => { fireEvent.keyDown(box(), { key: 'Enter', ctrlKey: true }); await pass(); },
    paste: async () => { fireEvent.paste(box(), { clipboardData: { files: [new File(['x'], 'shot.png', { type: 'image/png' })] } }); await pass(); },
    subagent: async () => {
      fireEvent.click(slot.querySelector('button[aria-haspopup="dialog"]')!);
      fireEvent.click(within(document.body).getByRole('button', { name: /^worker/ }));
      await pass();
    },
    parent: async () => { fireEvent.click(inside.getByRole('button', { name: i18n.t('transcript:subagents.parent') })); await pass(); },
    goTo: async (id: number) => { view.rerender(element(id)); await pass(); },
    close: async () => { await act(async () => view.unmount()); view.container.remove(); slot.remove(); },
  };
}

/** A panel before its conversation, with `text` written after a message that made the panel start looking for one. */
async function beforeConversation(text: string) {
  const panel = await open();
  panel.type('hello');
  await panel.send();
  panel.type(text);
  return panel;
}

/** The hub now finds the conversation; the panel looks again after a send, and the subagent list notices a change. */
async function becomes(sessionId: string) {
  conversation = sessionId;
  await pass(5000);
}

describe('the text being written in a window chat', () => {
  it('stays in the input when the conversation is replaced', async () => {
    conversation = 'a';
    const panel = await open();
    panel.type('half written');
    await becomes('b');
    expect(panel.box().value).toBe('half written');
  });

  it('stays in the input when the conversation starts', async () => {
    const panel = await beforeConversation('half written');
    await becomes('a');
    expect(panel.box().value).toBe('half written');
  });

  it('keeps the last keystrokes through a subagent view and back', async () => {
    conversation = 'a';
    const panel = await open();
    panel.type('first');
    await pass(400);
    panel.type('first and last');
    await panel.subagent();
    await panel.parent();
    expect(panel.box().value).toBe('first and last');
    await pass(400);
    expect(loadDraft('window-5')).toBe('first and last');
  });

  it('gets the path of an upload that ends after the conversation started', async () => {
    const upload = deferred<Answer>();
    uploadAnswer = () => upload.promise;
    const panel = await beforeConversation('look');
    await panel.paste();
    await becomes('a');
    await upload.settle(stored);
    expect(panel.box().value).toBe('look');
    expect(panel.attached()).toBe(1);
  });

  describe('a send answered after a subagent view and back', () => {
    async function sendAndReturn() {
      conversation = 'a';
      const answer = deferred<Answer>();
      inputAnswer = () => answer.promise;
      const panel = await open();
      panel.type('send me');
      await panel.send();
      await panel.subagent();
      await panel.parent();
      return { panel, answer };
    }

    it('takes the sent text out of the input and the backup, and cannot be sent twice meanwhile', async () => {
      const { panel, answer } = await sendAndReturn();
      await panel.send();
      expect(vi.mocked(fetch).mock.calls.filter(([url]) => String(url).includes('window-input'))).toHaveLength(1);
      await answer.settle(ok);
      expect(panel.box().value).toBe('');
      expect(loadDraft('window-5')).toBe('');
    });

    it('keeps what was added while waiting', async () => {
      const { panel, answer } = await sendAndReturn();
      panel.type('send me\nand then this');
      await answer.settle(ok);
      expect(panel.box().value).toBe('and then this');
      expect(loadDraft('window-5')).toBe('and then this');
    });

    it('takes out a sent text that ended with a new line, when the next one was written right after it', async () => {
      conversation = 'a';
      const answer = deferred<Answer>();
      inputAnswer = () => answer.promise;
      const panel = await open();
      panel.type('send me\n');
      await panel.send();
      await panel.subagent();
      await panel.parent();
      panel.type('send me\nnext');
      await answer.settle(ok);
      expect(panel.box().value).toBe('next');
    });

    it('leaves what was beside a chosen option, and what was added while waiting', async () => {
      conversation = 'a';
      const answer = deferred<Answer>();
      inputAnswer = () => answer.promise;
      const panel = await open();
      fireEvent.change(panel.box(), { target: { value: '/model and the rest', selectionStart: 6, selectionEnd: 6 } });
      await panel.enter();
      await panel.enter();
      const sent = vi.mocked(fetch).mock.calls.find(([url]) => String(url).includes('window-input'));
      expect(JSON.parse(String(sent?.[1]?.body)).text).toBe('/model opus');
      await panel.subagent();
      await panel.parent();
      panel.type('/model and the rest\nadded');
      await answer.settle(ok);
      expect(panel.box().value).toBe('and the rest\nadded');
      expect(loadDraft('window-5')).toBe('and the rest\nadded');
    });

    it('sends no chosen option while the earlier send has no answer', async () => {
      const { panel, answer } = await sendAndReturn();
      fireEvent.change(panel.box(), { target: { value: '/model and the rest', selectionStart: 6, selectionEnd: 6 } });
      await panel.enter();
      await panel.enter();
      expect(vi.mocked(fetch).mock.calls.filter(([url]) => String(url).includes('window-input'))).toHaveLength(1);
      expect(panel.box().value).toBe('/model and the rest');
      await answer.settle(ok);
    });

    it('keeps the text when the outcome is unknown', async () => {
      const { panel, answer } = await sendAndReturn();
      await answer.settle({ status: 500, body: { error: 'boom' } });
      expect(panel.box().value).toBe('send me');
      expect(within(document.body).getByRole('alert').textContent).toBe(i18n.t('transcript:promptBar.outcomeUnknown'));
    });
  });

  it('takes a sent text out of the panel that replaced the one it was sent from', async () => {
    const answer = deferred<Answer>();
    inputAnswer = () => answer.promise;
    const first = await open();
    first.type('send me');
    await first.send();
    await first.close();
    const second = await open();
    expect(second.box().value).toBe('send me');
    await answer.settle(ok);
    expect(second.box().value).toBe('');
    await pass(400);
    expect(loadDraft('window-5')).toBe('');
  });

  it('is restored by a reload', async () => {
    const panel = await open();
    panel.type('kept');
    await panel.close();
    expect((await open()).box().value).toBe('kept');
  });

  it('does not go along to another window', async () => {
    const panel = await open(5);
    panel.type('of five');
    await panel.goTo(6);
    expect(panel.box().value).toBe('');
    expect(loadDraft('window-5')).toBe('of five');
    expect(loadDraft('window-6')).toBe('');
  });
});

describe('two inputs of one window before its conversation', () => {
  it('shows in one what is written in the other, and keeps it when one is closed', async () => {
    const first = await open();
    const second = await open();
    second.type('kept');
    expect(first.box().value).toBe('kept');
    await first.close();
    await pass(400);
    expect(second.box().value).toBe('kept');
    expect(loadDraft('window-5')).toBe('kept');
  });

  it('does not bring a sent text back when an input that only read it is closed', async () => {
    const first = await open();
    first.type('send me');
    await pass(400);
    const reader = await open();
    expect(reader.box().value).toBe('send me');
    await first.send();
    await reader.close();
    expect(loadDraft('window-5')).toBe('');
  });

  it('keeps the other one\'s text when only one gets the conversation and the page is reloaded', async () => {
    const one = await beforeConversation('');
    const other = await open();
    other.type('of the other');
    await pass(400);
    await becomes('a');
    await one.close();
    await other.close();
    expect((await open()).box().value).toBe('of the other');
  });

  it('shows what was written in one while the other was still loading', async () => {
    const written = await open();
    const gate = deferred<void>();
    resolveGate = gate.promise;
    const loading = await open();
    written.type('of the written one');
    await gate.settle();
    expect(loading.box().value).toBe('of the written one');
  });
});

describe('what is sent is told from what is written by where it stands', () => {
  it.each([
    ['確認', '確認 してください'],
    ['ok', 'it looks ok'],
  ])('keeps all of %j rewritten as %j before the answer', async (sent, rewritten) => {
    conversation = 'a';
    const answer = deferred<Answer>();
    inputAnswer = () => answer.promise;
    const panel = await open();
    panel.type(sent);
    await panel.send();
    await panel.subagent();
    await panel.parent();
    // Everything selected, then typed over.
    panel.box().setSelectionRange(0, sent.length);
    fireEvent(panel.box(), new InputEvent('beforeinput', { bubbles: true }));
    panel.type(rewritten);
    await answer.settle(ok);
    expect(panel.box().value).toBe(rewritten);
    expect(loadDraft('window-5')).toBe(rewritten);
  });

  it('takes the sent part out of what was written in front of it', async () => {
    conversation = 'a';
    const answer = deferred<Answer>();
    inputAnswer = () => answer.promise;
    const panel = await open();
    panel.type('ok');
    await panel.send();
    await panel.subagent();
    await panel.parent();
    panel.box().setSelectionRange(0, 0);
    fireEvent(panel.box(), new InputEvent('beforeinput', { bubbles: true }));
    panel.type('and then ok');
    await answer.settle(ok);
    expect(panel.box().value).toBe('and then');
  });
});

describe('two places showing one window', () => {
  /** One panel drawn in one of two places: the other is drawn away in the same render. */
  async function movable() {
    const panel = <WindowChatPanel windowId={5} serverName="srv" subagentSlot={null} onOpenTerminal={() => {}} />;
    const element = (place: 'left' | 'right') => (
      <StrictMode>
        <div>{place === 'left' && panel}</div>
        <section>{place === 'right' && panel}</section>
      </StrictMode>
    );
    const view = render(element('left'), { container: document.body.appendChild(document.createElement('div')) });
    await pass();
    const box = () => view.container.querySelector('textarea') as HTMLTextAreaElement;
    return {
      box,
      type: (value: string) => fireEvent.change(box(), { target: { value } }),
      send: async () => { fireEvent.keyDown(box(), { key: 'Enter', ctrlKey: true }); await pass(); },
      move: async () => { view.rerender(element('right')); await pass(); },
    };
  }

  it('keeps the last keystrokes of a panel that moves to another place', async () => {
    const panel = await movable();
    panel.type('first');
    await pass(400);
    panel.type('first and last');
    await panel.move();
    expect(panel.box().value).toBe('first and last');
  });

  it('takes a sent text out of the panel it moved to before the answer', async () => {
    const answer = deferred<Answer>();
    inputAnswer = () => answer.promise;
    const panel = await movable();
    panel.type('send me');
    await panel.send();
    await panel.move();
    await answer.settle(ok);
    expect(panel.box().value).toBe('');
    await pass(400);
    expect(loadDraft('window-5')).toBe('');
  });

  it('does not keep a sent text in the backup when the sending input is closed and another stays open', async () => {
    const answer = deferred<Answer>();
    inputAnswer = () => answer.promise;
    const sending = await open();
    const other = await open();
    sending.type('send me');
    await sending.send();
    await sending.close();
    await answer.settle(ok);
    expect(loadDraft('window-5')).toBe('');
    await other.close();
    expect((await open()).box().value).toBe('');
  });

  it('shows a closed input\'s upload in the other one, and in one opened later', async () => {
    const upload = deferred<Answer>();
    uploadAnswer = () => upload.promise;
    const other = await open();
    const uploading = await open();
    uploading.type('look');
    await uploading.paste();
    await uploading.close();
    await upload.settle(stored);
    expect(other.box().value).toBe('look');
    expect(other.attached()).toBe(1);
    await other.close();
    expect((await open()).attached()).toBe(1);
  });

  it('takes a sent text, with what was attached to it before, out of everything', async () => {
    const first = await open();
    const second = await open();
    first.type('see');
    await first.paste();
    await second.send();
    expect(first.box().value).toBe('');
    expect(first.attached()).toBe(0);
    await first.close();
    await second.close();
    const again = await open();
    expect(again.box().value).toBe('');
    expect(again.attached()).toBe(0);
  });

  it('removes the sent text from the backup even where the later text could not be written', async () => {
    const panel = await open();
    panel.type('abc');
    await pass(400);
    const full = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('quota'); });
    panel.type('abcd');
    await pass(400);
    await panel.send();
    full.mockRestore();
    expect(panel.box().value).toBe('');
    expect(loadDraft('window-5')).toBe('');
  });
});

describe('the one text of a key', () => {
  async function sendingFromOne() {
    const answer = deferred<Answer>();
    inputAnswer = () => answer.promise;
    const sender = await open();
    const other = await open();
    sender.type('send me');
    await sender.send();
    return { sender, other, answer };
  }

  it('is not sent from any input while a send has no answer', async () => {
    const { other } = await sendingFromOne();
    await other.send();
    expect(vi.mocked(fetch).mock.calls.filter(([url]) => String(url).includes('window-input'))).toHaveLength(1);
  });

  it('keeps a sent text that was edited and then put back as it was', async () => {
    const { other, answer } = await sendingFromOne();
    other.type('send m');
    other.type('send me');
    await answer.settle(ok);
    expect(other.box().value).toBe('send me');
  });

  it('keeps what is added to the text a chosen option left', async () => {
    conversation = 'a';
    const answer = deferred<Answer>();
    inputAnswer = () => answer.promise;
    const sender = await open();
    const other = await open();
    fireEvent.change(sender.box(), { target: { value: '/model and the rest', selectionStart: 6, selectionEnd: 6 } });
    await sender.enter();
    await sender.enter();
    other.type('/model and the rest and more\nadded');
    await answer.settle(ok);
    expect(other.box().value).toBe('and the rest and more\nadded');
  });

  it('is still there when it could not be written and every input was closed', async () => {
    const panel = await open();
    const full = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('quota'); });
    panel.type('not written');
    await panel.close();
    await pass(400);
    full.mockRestore();
    const again = await open();
    expect(again.box().value).toBe('not written');
    await again.close();
    await pass();
    expect(loadDraft('window-5')).toBe('not written');
  });

  it('is not changed by the answer of a send while an input is converting text', async () => {
    const answer = deferred<Answer>();
    inputAnswer = () => answer.promise;
    const converting = await open();
    const other = await open();
    other.type('send me');
    await other.send();
    fireEvent.compositionStart(converting.box());
    converting.type('send me にほ');
    await answer.settle(ok);
    expect(converting.box().value).toBe('send me にほ');
    fireEvent.compositionEnd(converting.box());
    await pass();
    expect(converting.box().value).toBe('にほ');
  });

  it('shows an upload that ends while an input is converting text, without touching the text', async () => {
    const upload = deferred<Answer>();
    uploadAnswer = () => upload.promise;
    const converting = await open();
    await converting.paste();
    fireEvent.compositionStart(converting.box());
    converting.type('にほ');
    await upload.settle(stored);
    expect(converting.box().value).toBe('にほ');
    expect(converting.attached()).toBe(1);
  });

  it('is let go of once nothing shows it or waits for it, so that the next input reads the backup', async () => {
    const panel = await open();
    panel.type('mine');
    await panel.close();
    await pass();
    // What another browser tab wrote since.
    saveDraft('window-5', 'of another tab');
    expect((await open()).box().value).toBe('of another tab');
  });

  it('is kept while a send has no answer, with no input left', async () => {
    const { sender, other, answer } = await sendingFromOne();
    await sender.close();
    await other.close();
    await pass();
    const again = await open();
    await again.send();
    expect(vi.mocked(fetch).mock.calls.filter(([url]) => String(url).includes('window-input'))).toHaveLength(1);
    await answer.settle(ok);
    expect(again.box().value).toBe('');
  });
});

describe('sending right as a conversion ends', () => {
  const sentTexts = () => vi.mocked(fetch).mock.calls
    .filter(([url]) => String(url).includes('window-input'))
    .map(([, options]) => JSON.parse(String(options?.body)).text as string);

  it.each(['button', 'keys'] as const)('sends what was uploaded during the conversion (%s)', async (how) => {
    const upload = deferred<Answer>();
    uploadAnswer = () => upload.promise;
    const panel = await open();
    panel.type('look');
    await panel.paste();
    fireEvent.compositionStart(panel.box());
    await upload.settle(stored);
    await panel.finishAndSend(how);
    expect(sentTexts()).toEqual([`look ${PATH}`]);
    expect(panel.box().value).toBe('');
    expect(panel.attached()).toBe(0);
  });

  it.each(['button', 'keys'] as const)('does not send again what was taken meanwhile (%s)', async (how) => {
    const answer = deferred<Answer>();
    inputAnswer = () => answer.promise;
    const sender = await open();
    const other = await open();
    sender.type('first ');
    await sender.send();
    fireEvent.compositionStart(other.box());
    other.type('first second');
    await answer.settle(ok);
    inputAnswer = async () => ok;
    await other.finishAndSend(how);
    expect(sentTexts()).toEqual(['first', 'second']);
    expect(other.box().value).toBe('');
  });

  it('keeps what is attached beside a chosen option', async () => {
    conversation = 'a';
    const upload = deferred<Answer>();
    uploadAnswer = () => upload.promise;
    const panel = await open();
    fireEvent.change(panel.box(), { target: { value: '/model and the rest', selectionStart: 6, selectionEnd: 6 } });
    await panel.paste();
    await panel.enter();
    fireEvent.compositionStart(panel.box());
    await upload.settle(stored);
    await act(async () => {
      fireEvent.compositionEnd(panel.box());
      fireEvent.keyDown(panel.box(), { key: 'Enter' });
    });
    await pass();
    expect(sentTexts()).toEqual(['/model opus']);
    expect(panel.box().value).toBe('and the rest');
    expect(panel.attached()).toBe(1);
  });
});

describe('a sent text with more written right after it', () => {
  async function sendAndWrite(before: string, after: string, option = false) {
    conversation = 'a';
    const answer = deferred<Answer>();
    inputAnswer = () => answer.promise;
    const sender = await open();
    const other = await open();
    fireEvent.change(sender.box(), { target: { value: before, selectionStart: 6, selectionEnd: 6 } });
    if (option) { await sender.enter(); await sender.enter(); } else await sender.send();
    other.type(before + after);
    await answer.settle(ok);
    return other.box().value;
  }

  it('is taken out where no space was put between them', async () => {
    expect(await sendAndWrite('確認してください。', '次もお願いします')).toBe('次もお願いします');
  });

  it('is replaced by what a chosen option left', async () => {
    expect(await sendAndWrite('/model と残り', 'の続き', true)).toBe('と残りの続き');
  });
});

it('lets go of a text that could only be written after its inputs were closed', async () => {
  const panel = await open();
  const full = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('quota'); });
  panel.type('mine');
  await panel.close();
  await pass();
  full.mockRestore();
  await act(async () => { window.dispatchEvent(new Event('pagehide')); });
  expect(loadDraft('window-5')).toBe('mine');
  saveDraft('window-5', 'of another tab');
  expect((await open()).box().value).toBe('of another tab');
});
