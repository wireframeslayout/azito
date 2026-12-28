// @vitest-environment jsdom
// One suggestion popover for `/`, `$` and `@`, through the real composer and the real fetch hook.
import { StrictMode } from 'react';
import { cleanup, act, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import ChatComposer, { type ChatComposerProps } from './ChatComposer';
import PromptInputBar from './PromptInputBar';
import { loadDraft, saveDraft } from './transcriptDrafts';
import type { InputCandidate } from './suggestWords';

const { apiWithStatus } = vi.hoisted(() => ({ apiWithStatus: vi.fn() }));
vi.mock('../../hooks/useServerPath', () => ({ useServerPath: () => null }));
vi.mock('../../api/client', () => ({ api: vi.fn(), apiWithStatus }));
vi.mock('react-i18next', async (importOriginal) => ({
  ...await importOriginal<typeof import('react-i18next')>(),
  useTranslation: () => ({
    t: (key: string, options?: Record<string, unknown>) => (options ? `${key} ${JSON.stringify(options)}` : key),
    i18n: { language: 'ja' },
  }),
}));
vi.mock('../../hooks/useIsMobile', () => ({ useIsMobile: () => false }));

type Answer = { status: number; body: unknown };

const ready = (candidates: InputCandidate[] = []): Answer => ({ status: 200, body: { candidates, state: 'ready' } });
const unavailable = (candidates: InputCandidate[] = []): Answer => ({ status: 200, body: { candidates, state: 'unavailable' } });

const command = (name: string, extra: Partial<InputCandidate> = {}): InputCandidate =>
  ({ trigger: '/', kind: 'command', name, insert: `/${name} `, ...extra });
const skill = (name: string, extra: Partial<InputCandidate> = {}): InputCandidate =>
  ({ trigger: '$', kind: 'skill', name, insert: `$${name} `, ...extra });
const agent = (name: string, extra: Partial<InputCandidate> = {}): InputCandidate =>
  ({ trigger: '@', kind: 'agent', name, insert: `@${name} `, ...extra });

const MIXED: InputCandidate[] = [command('build'), skill('skill'), agent('agent')];

const scrollSpy = vi.fn();

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  window.matchMedia = ((query: string) => ({ matches: false, media: query, addEventListener: vi.fn(), removeEventListener: vi.fn() })) as unknown as typeof window.matchMedia;
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  Element.prototype.scrollIntoView = scrollSpy;
  apiWithStatus.mockResolvedValue(ready(MIXED));
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function composerElement(props: Partial<ChatComposerProps> = {}) {
  return (
    <StrictMode>
      <ChatComposer
        draftKey="draft"
        send={vi.fn(async () => null)}
        upload={vi.fn()}
        inputTarget={{ sessionId: 1 }}
        contextHistory={[]}
        onSent={() => {}}
        {...props}
      />
    </StrictMode>
  );
}

function renderComposer(props: Partial<ChatComposerProps> = {}) {
  return render(composerElement(props));
}

const box = () => screen.getByRole('combobox') as HTMLTextAreaElement;
const type = (value: string, caret = value.length) =>
  fireEvent.change(box(), { target: { value, selectionStart: caret, selectionEnd: caret } });
const flush = async () => { await act(async () => { await Promise.resolve(); }); };
const labels = () => screen.getAllByRole('option').map((option) => {
  const title = option.querySelector('.option-title');
  return title?.querySelector('span')?.textContent ?? title?.textContent;
});
const headings = () => Array.from(document.querySelectorAll('.option-section')).map((heading) => heading.textContent);
const activeOption = () => {
  const id = box().getAttribute('aria-activedescendant');
  return id ? document.getElementById(id) : null;
};
const popover = () => screen.getByRole('region', { name: 'promptBar.inputSuggest.ariaLabel' });
const popoverNotice = () => within(popover()).getByRole('status');

describe('InputSuggest: candidates, states and keyboard', () => {
  it('shows loading while the fetch is in flight, then filters by the word without fetching again', async () => {
    let answer!: (value: Answer) => void;
    apiWithStatus.mockImplementation(() => new Promise<Answer>((resolve) => { answer = resolve; }));
    renderComposer();
    expect(apiWithStatus.mock.calls.some(([url]) => url === '/input-candidates?sessionId=1')).toBe(true);
    type('/');
    expect(popoverNotice()).toHaveTextContent('promptBar.inputSuggest.loading');
    expect(screen.queryByRole('listbox')).toBeNull();
    await act(async () => { answer(ready([command('build'), command('review'), command('deploy')])); });
    expect(labels()).toEqual(['/build', '/review', '/deploy']);
    expect(within(popover()).queryByRole('status')).toBeNull();
    const callsAfterLoad = apiWithStatus.mock.calls.length;
    type('/b');
    expect(labels()).toEqual(['/build']);
    expect(screen.getByRole('combobox')).toHaveAttribute('aria-expanded', 'true');
    fireEvent.keyDown(box(), { key: 'Escape' });
    expect(screen.queryByRole('region')).toBeNull();
    type('/bu');
    expect(labels()).toEqual(['/build']);
    expect(apiWithStatus.mock.calls.length).toBe(callsAfterLoad);
  });

  it('shows the definitions with the unavailable notice and retry, and retries with refresh=true', async () => {
    apiWithStatus.mockImplementation((url: string) => Promise.resolve(
      url.includes('refresh=true') ? ready([command('fresh')]) : unavailable([command('define')]),
    ));
    renderComposer();
    await flush();
    type('/');
    expect(labels()).toEqual(['/define']);
    expect(popoverNotice()).toHaveTextContent('promptBar.inputSuggest.unavailable');
    expect(within(popover()).getByRole('button', { name: 'promptBar.inputSuggest.retry' })).toBeInTheDocument();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'promptBar.inputSuggest.retry' })); });
    expect(apiWithStatus.mock.calls.some(([url]) => url === '/input-candidates?sessionId=1&refresh=true')).toBe(true);
    await flush();
    expect(labels()).toEqual(['/fresh']);
  });

  it('shows only the notice and an ordinary button when unavailable without definitions', async () => {
    apiWithStatus.mockResolvedValue(unavailable([]));
    renderComposer();
    await flush();
    type('/');
    expect(screen.queryByRole('listbox')).toBeNull();
    const notice = popoverNotice();
    expect(notice).toHaveTextContent('promptBar.inputSuggest.unavailable');
    const retry = within(popover()).getByRole('button', { name: 'promptBar.inputSuggest.retry' });
    expect(retry).toHaveAttribute('type', 'button');
    // No selectable row: Enter and Tab stay with the ordinary input (Enter inserts a newline, Tab moves focus).
    expect(fireEvent.keyDown(box(), { key: 'Enter' })).toBe(true);
    expect(fireEvent.keyDown(box(), { key: 'Tab' })).toBe(true);
    retry.focus();
    expect(retry).toHaveFocus();
    expect(apiWithStatus.mock.calls.some(([url]) => url.includes('refresh=true'))).toBe(false);
  });

  it('does not report missing candidates for an @ with nothing to offer, and still does for /', async () => {
    apiWithStatus.mockResolvedValue(unavailable([]));
    renderComposer();
    await flush();
    type('@a');
    expect(screen.queryByRole('region')).toBeNull();
    type('/');
    expect(popoverNotice()).toHaveTextContent('promptBar.inputSuggest.unavailable');
  });

  it('reports missing candidates above the @ rows there are', async () => {
    apiWithStatus.mockResolvedValue(unavailable([agent('agent')]));
    renderComposer();
    await flush();
    type('@');
    expect(labels()).toEqual(['@agent']);
    expect(popoverNotice()).toHaveTextContent('promptBar.inputSuggest.unavailable');
  });

  it('retries from the button and returns focus to the input', async () => {
    let first = true;
    apiWithStatus.mockImplementation((url: string) => {
      if (url.includes('refresh=true')) return Promise.resolve(ready([command('fresh')]));
      if (first) { first = false; return Promise.resolve(unavailable([])); }
      return Promise.resolve(unavailable([]));
    });
    renderComposer();
    await flush();
    type('/');
    fireEvent.click(screen.getByRole('button', { name: 'promptBar.inputSuggest.retry' }));
    expect(box()).toHaveFocus();
    await flush();
    expect(labels()).toEqual(['/fresh']);
  });

  it('is hidden for a ready answer with no match or after white space ends the word', async () => {
    renderComposer();
    await flush();
    type('/zzz');
    expect(screen.queryByRole('region')).toBeNull();
    type('/compact ');
    expect(screen.queryByRole('region')).toBeNull();
  });

  it('opens the options stage, sends option.insert exactly, and Esc goes back one stage', async () => {
    const send = vi.fn(async () => null);
    const model = command('model', {
      description: 'Choose a model',
      options: [{ value: 'opus', label: 'Opus', description: 'Most capable', insert: '/model opus\n--effort high' }],
    });
    apiWithStatus.mockResolvedValue(ready([model]));
    renderComposer({ send });
    await flush();
    type('/mo');
    expect(labels()).toEqual(['/model']);
    fireEvent.keyDown(box(), { key: 'Enter' });
    expect(screen.getByText('/model')).toBeInTheDocument();
    expect(screen.getByText('Opus')).toBeInTheDocument();
    expect(screen.getByRole('listbox')).toHaveAccessibleName('promptBar.inputSuggest.optionsLabel {"name":"/model"}');
    fireEvent.keyDown(box(), { key: 'Escape' });
    expect(screen.queryByText('Opus')).toBeNull();
    expect(labels()).toEqual(['/model']);
    fireEvent.keyDown(box(), { key: 'Enter' });
    await act(async () => { fireEvent.keyDown(box(), { key: 'Enter' }); });
    expect(send).toHaveBeenCalledWith('/model opus\n--effort high');
  });

  it.each([
    ['/model ここまで書いた文', 6],
    ['/model\n二行目の文', 6],
    ['/moここまで書いた文', 3],
    ['/model これを見て @agent', 6],
  ])('sends only the option and keeps the rest of %j, in the input and in the draft', async (value, at) => {
    const rest = value.slice(at).trim();
    const model = command('model', { options: [{ value: 'opus', label: 'Opus', insert: '/model opus' }] });
    apiWithStatus.mockResolvedValue(ready([model, agent('agent')]));
    const send = vi.fn(async () => null);
    renderComposer({ send });
    await flush();
    type(value, at);
    fireEvent.keyDown(box(), { key: 'Enter' });
    await act(async () => { fireEvent.keyDown(box(), { key: 'Enter' }); });
    expect(send.mock.calls).toEqual([['/model opus']]);
    expect(box().value).toBe(rest);
    expect(loadDraft('draft')).toBe(rest);
    expect(screen.queryByRole('region')).toBeNull();
  });

  it('does not put the rest into another conversation the input moved to meanwhile', async () => {
    const model = command('model', { options: [{ value: 'opus', label: 'Opus', insert: '/model opus' }] });
    apiWithStatus.mockResolvedValue(ready([model]));
    saveDraft('other', '別の文');
    let answer: (value: null) => void = () => {};
    const send = vi.fn(() => new Promise<null>((resolve) => { answer = resolve; }));
    const { rerender } = renderComposer({ send });
    await flush();
    type('/model 残り', 6);
    fireEvent.keyDown(box(), { key: 'Enter' });
    fireEvent.keyDown(box(), { key: 'Enter' });
    rerender(composerElement({ send, draftKey: 'other' }));
    await act(async () => { answer(null); });
    expect(box().value).toBe('別の文');
    expect(loadDraft('draft')).toBe('残り');
  });

  it('keeps everything written when the option is refused', async () => {
    const model = command('model', { options: [{ value: 'opus', label: 'Opus', insert: '/model opus' }] });
    apiWithStatus.mockResolvedValue(ready([model]));
    renderComposer({ send: vi.fn(async () => 'refused') });
    await flush();
    type('/model 書いた文', 6);
    fireEvent.keyDown(box(), { key: 'Enter' });
    await act(async () => { fireEvent.keyDown(box(), { key: 'Enter' }); });
    expect(box().value).toBe('/model 書いた文');
  });

  it('keeps a sentence that follows the word with no space', async () => {
    apiWithStatus.mockResolvedValue(ready([command('compact')]));
    renderComposer();
    await flush();
    type('/compここまでの要点を残して', 5);
    fireEvent.keyDown(box(), { key: 'Enter' });
    expect(box().value).toBe('/compact ここまでの要点を残して');
  });

  it('goes on through the history with the up key past a command', async () => {
    apiWithStatus.mockResolvedValue(ready([command('compact')]));
    renderComposer({ contextHistory: ['older', '/compact'] });
    await flush();
    fireEvent.keyDown(box(), { key: 'ArrowUp' });
    const first = box().value;
    fireEvent.keyDown(box(), { key: 'ArrowUp' });
    expect([first, box().value].sort()).toEqual(['/compact', 'older']);
    expect(screen.queryByRole('region')).toBeNull();
  });

  it('leaves Shift+Tab to the browser, to reach the retry button', async () => {
    apiWithStatus.mockResolvedValue({ status: 200, body: { state: 'unavailable', reason: 'x', candidates: [command('compact')] } });
    renderComposer();
    await flush();
    type('/comp');
    expect(fireEvent.keyDown(box(), { key: 'Tab', shiftKey: true })).toBe(true);
    expect(box().value).toBe('/comp');
  });

  it('replaces only the current word with insert, keeping the text around it', async () => {
    const send = vi.fn(async () => null);
    apiWithStatus.mockResolvedValue(ready([skill('skill', { insert: '$skill\n  --plus ' })]));
    renderComposer({ send });
    await flush();
    type('please $s');
    expect(headings()).toEqual(['promptBar.inputSuggest.kinds.skill']);
    expect(labels()).toEqual(['$skill']);
    fireEvent.keyDown(box(), { key: 'Enter' });
    expect(box().value).toBe('please $skill\n  --plus ');
    expect(box().selectionStart).toBe('please $skill\n  --plus '.length);
    expect(send).not.toHaveBeenCalled();
  });

  it('puts close matches first regardless of kind and draws headings where the kind changes', async () => {
    apiWithStatus.mockResolvedValue(ready([
      command('xreview'),
      skill('review'),
      command('preview'),
    ]));
    renderComposer();
    await flush();
    type('/re');
    // Prefix skill first, partial commands after; headings sit where the kind changes.
    expect(labels()).toEqual(['$review', '/xreview', '/preview']);
    expect(headings()).toEqual([
      'promptBar.inputSuggest.kinds.skill',
      'promptBar.inputSuggest.kinds.command',
    ]);
    fireEvent.keyDown(box(), { key: 'Enter' });
    expect(box().value).toBe('$review ');
  });

  it('includes $ skills in the / list and inserts their $name form', async () => {
    apiWithStatus.mockResolvedValue(ready([command('build'), skill('skill')]));
    renderComposer();
    await flush();
    type('/');
    expect(labels()).toEqual(['/build', '$skill']);
    fireEvent.click(screen.getByText('$skill'));
    expect(box().value).toBe('$skill ');
  });

  it('stays closed for a trigger inside a word and opens only at the start', async () => {
    renderComposer();
    await flush();
    const cases: Array<[string, boolean]> = [
      ['/b', true],
      ['a /b', false],
      ['cost $s', true],
      ['cost$5', false],
      ['go @a', true],
      ['a@b', false],
    ];
    for (const [value, expectedOpen] of cases) {
      type(value);
      if (expectedOpen) expect(screen.getByRole('region')).toBeInTheDocument();
      else expect(screen.queryByRole('region')).toBeNull();
    }
  });

  it('Esc closes and typing again opens, and Tab selects only when there are rows', async () => {
    renderComposer();
    await flush();
    type('/b');
    expect(labels()).toEqual(['/build']);
    expect(fireEvent.keyDown(box(), { key: 'Tab' })).toBe(false);
    expect(box().value).toBe('/build ');
    // Closed: Tab is left to the browser.
    type('/zzz');
    expect(screen.queryByRole('region')).toBeNull();
    expect(fireEvent.keyDown(box(), { key: 'Tab' })).toBe(true);
    // Esc then typing reopens.
    type('/b');
    fireEvent.keyDown(box(), { key: 'Escape' });
    expect(screen.queryByRole('region')).toBeNull();
    type('/bu');
    expect(labels()).toEqual(['/build']);
  });

  it('ignores IME keys while the popover is open', async () => {
    const send = vi.fn(async () => null);
    apiWithStatus.mockResolvedValue(ready([command('build'), command('bring')]));
    renderComposer({ send });
    await flush();
    type('/b');
    const first = activeOption();
    expect(first?.textContent).toContain('/build');
    expect(fireEvent.keyDown(box(), { key: 'ArrowDown', keyCode: 229 })).toBe(true);
    expect(activeOption()).toBe(first);
    expect(fireEvent.keyDown(box(), { key: 'Enter', isComposing: true })).toBe(true);
    expect(box().value).toBe('/b');
    expect(send).not.toHaveBeenCalled();
    expect(screen.getByRole('region')).toBeInTheDocument();
    // A normal arrow still moves.
    expect(fireEvent.keyDown(box(), { key: 'ArrowDown' })).toBe(false);
    expect(activeOption()?.textContent).toContain('/bring');
  });

  it('uses the caret after inserting a history entry instead of the old typing position', async () => {
    renderComposer({ contextHistory: ['/build '] });
    await flush();
    type('/b');
    expect(labels()).toEqual(['/build']);
    fireEvent.keyDown(box(), { key: 'Escape' });
    fireEvent.click(screen.getByRole('button', { name: 'promptBar.history' }));
    fireEvent.click(screen.getByRole('menuitem'));
    expect(box().value).toBe('/build ');
    expect(screen.queryByRole('region')).toBeNull();
  });
});

describe('InputSuggest: @, files, focus and switching', () => {
  it('shows agents for @ even with an empty word, searches files after 150 ms for a query, and limits to 30', async () => {
    vi.useFakeTimers();
    const searchFiles = vi.fn(async () => Array.from({ length: 40 }, (_, index) => `a/file-${index}.ts`));
    renderComposer({ searchFiles });
    await flush();
    type('@');
    expect(labels()).toEqual(['@agent']);
    expect(headings()).toEqual(['promptBar.inputSuggest.kinds.agent']);
    await act(async () => { vi.advanceTimersByTime(200); });
    expect(searchFiles).not.toHaveBeenCalled();
    type('@a');
    await act(async () => { vi.advanceTimersByTime(149); });
    expect(searchFiles).not.toHaveBeenCalled();
    await act(async () => { vi.advanceTimersByTime(1); await Promise.resolve(); });
    expect(searchFiles).toHaveBeenCalledWith('a', expect.any(AbortSignal));
    await flush();
    const shown = labels();
    expect(shown?.[0]).toBe('@agent');
    expect(shown).toHaveLength(31);
    expect(shown?.slice(1)).toEqual(Array.from({ length: 30 }, (_, index) => `a/file-${index}.ts`));
    expect(headings()).toEqual([
      'promptBar.inputSuggest.kinds.agent',
      'promptBar.inputSuggest.kinds.file',
    ]);
    // Choosing a file puts @path in the input.
    const firstFile = screen.getAllByRole('option').find((option) => option.textContent?.includes('a/file-0.ts'))!;
    fireEvent.click(firstFile);
    expect(box().value).toBe('@a/file-0.ts ');
  });

  it.each([
    ['the next character', () => type('@ab')],
    ['Escape', () => fireEvent.keyDown(box(), { key: 'Escape' })],
    ['leaving the screen', () => cleanup()],
  ])('gives up the file search under way on %s', async (_name, leave) => {
    vi.useFakeTimers();
    const signals: AbortSignal[] = [];
    const searchFiles = vi.fn((_query: string, signal: AbortSignal) => { signals.push(signal); return new Promise<string[]>(() => {}); });
    renderComposer({ searchFiles });
    await flush();
    type('@a');
    await act(async () => { vi.advanceTimersByTime(150); });
    expect(signals).toHaveLength(1);
    expect(signals[0].aborted).toBe(false);
    await act(async () => { leave(); });
    expect(signals[0].aborted).toBe(true);
  });

  it('reports a failed file search and still offers the matching agents', async () => {
    vi.useFakeTimers();
    const searchFiles = vi.fn(async () => { throw new Error('nope'); });
    renderComposer({ searchFiles });
    await flush();
    type('@a');
    await act(async () => { vi.advanceTimersByTime(150); await Promise.resolve(); });
    await flush();
    expect(screen.getByRole('alert')).toHaveTextContent('promptBar.fileSearchFailed');
    expect(labels()).toEqual(['@agent']);
  });

  it('offers only agents for @ where there is no file search', async () => {
    apiWithStatus.mockResolvedValue(ready([agent('agent'), command('amazing')]));
    renderComposer({ inputTarget: { windowId: 5 }, searchFiles: undefined });
    await flush();
    type('@a');
    expect(labels()).toEqual(['@agent']);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('exposes combobox/listbox ARIA, headings, match marks, argument hints and scrolls the active row', async () => {
    apiWithStatus.mockResolvedValue(ready([
      command('deploy', { description: 'Ship it', argumentHint: '<env>' }),
      command('describe'),
    ]));
    renderComposer();
    await flush();
    type('/de');
    const popover = screen.getByRole('region', { name: 'promptBar.inputSuggest.ariaLabel' });
    expect(popover).toBeInTheDocument();
    const combobox = screen.getByRole('combobox');
    expect(combobox).toHaveAttribute('aria-autocomplete', 'list');
    expect(combobox).toHaveAttribute('aria-expanded', 'true');
    expect(combobox).toHaveAttribute('aria-controls', screen.getByRole('listbox').id);
    const listbox = screen.getByRole('listbox');
    expect(listbox).toHaveAccessibleName('promptBar.inputSuggest.listLabel');
    const options = screen.getAllByRole('option');
    expect(options).toHaveLength(2);
    expect(options[0].id).toBeTruthy();
    expect(combobox).toHaveAttribute('aria-activedescendant', options[0].id);
    expect(options[0]).toHaveAttribute('aria-selected', 'true');
    expect(options[0].querySelector('mark.option-match')?.textContent).toBe('de');
    expect(options[0].querySelector('.option-hint')?.textContent).toBe('<env>');
    expect(options[0]).toHaveTextContent('Ship it');
    expect(headings()).toEqual(['promptBar.inputSuggest.kinds.command']);
    scrollSpy.mockClear();
    fireEvent.keyDown(box(), { key: 'ArrowDown' });
    expect(combobox).toHaveAttribute('aria-activedescendant', options[1].id);
    expect(options[1]).toHaveAttribute('aria-selected', 'true');
    expect(scrollSpy).toHaveBeenCalledWith({ block: 'nearest' });
  });

  it('closes on a conversation switch and ignores the previous conversation\'s late answer', async () => {
    vi.useFakeTimers();
    const pending: Array<{ url: string; resolve: (value: Answer) => void }> = [];
    apiWithStatus.mockImplementation((url: string) => new Promise<Answer>((resolve) => { pending.push({ url, resolve }); }));
    saveDraft('second', '/');
    const view = renderComposer({ draftKey: 'first', inputTarget: { sessionId: 1 } });
    await flush();
    type('/');
    expect(popoverNotice()).toHaveTextContent('promptBar.inputSuggest.loading');
    view.rerender(composerElement({ draftKey: 'second', inputTarget: { sessionId: 2 } }));
    expect(box().value).toBe('/');
    expect(screen.queryByRole('region')).toBeNull();
    const old = pending.filter((request) => request.url.includes('sessionId=1'));
    const fresh = pending.filter((request) => request.url.includes('sessionId=2'));
    expect(old.length).toBeGreaterThan(0);
    expect(fresh.length).toBeGreaterThan(0);
    await act(async () => { old.forEach((request) => request.resolve(ready([command('old')]))); await Promise.resolve(); });
    expect(screen.queryByRole('region')).toBeNull();
    type('/x');
    expect(popoverNotice()).toHaveTextContent('promptBar.inputSuggest.loading');
    expect(screen.queryByText(/old/)).toBeNull();
    await act(async () => { fresh.forEach((request) => request.resolve(ready([command('xray')]))); await Promise.resolve(); });
    expect(labels()).toEqual(['/xray']);
  });

  it('starts closed on the switched-to draft even when its text differs from the previous draft', async () => {
    apiWithStatus.mockResolvedValue(ready([command('build')]));
    saveDraft('second', '/b');
    const view = renderComposer({ draftKey: 'first', inputTarget: { sessionId: 1 } });
    await flush();
    type('hello');
    view.rerender(composerElement({ draftKey: 'second', inputTarget: { sessionId: 2 } }));
    await flush();
    expect(box().value).toBe('/b');
    expect(screen.queryByRole('region')).toBeNull();
  });

  it('is hidden while sending and when read-only', async () => {
    let finish!: (value: string | null) => void;
    const send = vi.fn(() => new Promise<string | null>((resolve) => { finish = resolve; }));
    apiWithStatus.mockResolvedValue(ready([command('build')]));
    const view = renderComposer({ send });
    await flush();
    type('/b');
    expect(screen.getByRole('region')).toBeInTheDocument();
    await act(async () => { fireEvent.keyDown(box(), { key: 'Enter', ctrlKey: true }); });
    expect(box()).toBeDisabled();
    expect(screen.queryByRole('region')).toBeNull();
    expect(send).toHaveBeenCalledWith('/b');
    await act(async () => { finish(null); await Promise.resolve(); });
    expect(box()).not.toBeDisabled();

    type('/b');
    expect(screen.getByRole('region')).toBeInTheDocument();
    view.rerender(composerElement({ send, readOnlyReason: 'locked' }));
    expect(box()).toBeDisabled();
    expect(screen.queryByRole('region')).toBeNull();
  });

  it('fetches window candidates only when the window chat knows the agent type', async () => {
    apiWithStatus.mockResolvedValue(ready([]));
    const bar = (extra: Partial<React.ComponentProps<typeof PromptInputBar>> = {}) => (
      <StrictMode>
        <PromptInputBar windowId={5} serverName="srv" paneId="%1" draftKey="w" agentDetected contextHistory={[]} onSent={() => {}} {...extra} />
      </StrictMode>
    );
    const view = render(bar());
    await flush();
    expect(apiWithStatus).not.toHaveBeenCalled();
    view.rerender(bar({ agentType: 'claude' }));
    await flush();
    expect(apiWithStatus.mock.calls.some(([url]) => url === '/input-candidates?windowId=5')).toBe(true);
  });
});
