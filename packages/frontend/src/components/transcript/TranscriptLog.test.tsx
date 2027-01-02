// @vitest-environment jsdom
import { createRef } from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import TranscriptLog, { NO_OLDER_ENTRIES, type TranscriptLogHandle, type TranscriptLogProps } from './TranscriptLog';

vi.mock('react-i18next', async (importOriginal) => {
  const t = (key: string) => key;
  const i18n = { language: 'en' };
  return { ...await importOriginal<typeof import('react-i18next')>(), useTranslation: () => ({ t, i18n }) };
});
const { drawn } = vi.hoisted(() => ({ drawn: vi.fn() }));
vi.mock('./styles/BubbleEntry', () => ({ default: ({ group }: { group: { entries: Array<{ uuid: string; blocks: Array<{ text?: string }> }> } }) => {
  drawn();
  return <>{group.entries.map((entry) => <p key={entry.uuid} data-transcript-entry={entry.uuid}>{entry.blocks.map((block) => block.text).join('')}</p>)}</>;
} }));

it('does not draw the entries again when only what is below them changes', () => {
  const observe = class { observe() {} disconnect() {} };
  vi.stubGlobal('IntersectionObserver', observe);
  vi.stubGlobal('ResizeObserver', observe);
  const props: TranscriptLogProps = {
    ref: createRef<TranscriptLogHandle>(),
    entries: [{ uuid: 'a', type: 'user', timestamp: null, blocks: [{ kind: 'text', text: 'hi' }] }],
    loading: false, notFound: false, error: null, errorDescription: null, onRetry: () => {},
    older: NO_OLDER_ENTRIES, agentLabel: 'CLAUDE',
  };
  const view = render(<TranscriptLog {...props} footer="one" />);
  const before = drawn.mock.calls.length;
  view.rerender(<TranscriptLog {...props} footer="two" />);
  expect(screen.getByText('two')).toBeInTheDocument();
  expect(drawn).toHaveBeenCalledTimes(before);
  vi.unstubAllGlobals();
});

it('keeps the visible row in place through prepend and later height changes, following user scroll', async () => {
  const resizeCallbacks: Array<() => void> = [];
  vi.stubGlobal('IntersectionObserver', class { observe() {} disconnect() {} });
  vi.stubGlobal('ResizeObserver', class {
    callback: () => void;
    constructor(callback: () => void) { this.callback = callback; resizeCallbacks.push(callback); }
    observe() {}
    disconnect() {}
  });
  const ref = createRef<TranscriptLogHandle>();
  const entry = (uuid: string): TranscriptLogProps['entries'][number] => ({ uuid, type: uuid === 'older' ? 'assistant' : 'user', timestamp: null, blocks: [{ kind: 'text', text: uuid }] });
  const props: TranscriptLogProps = {
    ref, entries: [entry('current')], loading: false, notFound: false, error: null, errorDescription: null,
    older: NO_OLDER_ENTRIES, agentLabel: 'CLAUDE',
  };
  let container: HTMLElement | null = null;
  let row: HTMLElement | null = null;
  let naturalTop = 150;
  const originalRect = HTMLElement.prototype.getBoundingClientRect;
  HTMLElement.prototype.getBoundingClientRect = function () {
    if (this.classList.contains('transcript-scroll')) return ({ top: 100, bottom: 200, left: 0, right: 300, width: 300, height: 100, x: 0, y: 100, toJSON: () => ({}) }) as DOMRect;
    if (this.dataset.transcriptEntry === 'current' && container) {
      const top = naturalTop - container.scrollTop;
      return ({ top, bottom: top + 30, left: 0, right: 100, width: 100, height: 30, x: 0, y: top, toJSON: () => ({}) }) as DOMRect;
    }
    return originalRect.call(this);
  };
  Object.defineProperty(document, 'elementsFromPoint', { configurable: true, value: () => [row] });

  const view = render(<TranscriptLog {...props} />);
  container = view.container.querySelector<HTMLElement>('.transcript-scroll')!;
  const actualContainer = container;
  Object.defineProperty(actualContainer, 'clientHeight', { configurable: true, value: 100 });
  Object.defineProperty(actualContainer, 'scrollHeight', { configurable: true, value: 500 });
  row = view.container.querySelector<HTMLElement>('[data-transcript-entry="current"]')!;

  act(() => ref.current?.keepPlace());
  naturalTop += 100;
  view.rerender(<TranscriptLog {...props} entries={[entry('older'), entry('current')]} />);
  row = view.container.querySelector<HTMLElement>('[data-transcript-entry="current"]')!;
  expect(actualContainer.scrollTop).toBe(100);
  expect(row!.getBoundingClientRect().top).toBe(150);

  naturalTop += 50;
  act(() => resizeCallbacks.at(-1)?.());
  expect(actualContainer.scrollTop).toBe(150);
  expect(row!.getBoundingClientRect().top).toBe(150);

  act(() => ref.current?.keepPlace());
  naturalTop += 75;
  view.rerender(<TranscriptLog {...props} entries={[entry('older-2'), entry('older'), entry('current')]} />);
  row = view.container.querySelector<HTMLElement>('[data-transcript-entry="current"]')!;
  expect(actualContainer.scrollTop).toBe(225);
  expect(row.getBoundingClientRect().top).toBe(150);

  act(() => ref.current?.keepPlace());
  naturalTop += 90;
  view.rerender(<TranscriptLog {...props} entries={[entry('older-3'), entry('older-2'), entry('older'), entry('current')]} />);
  row = view.container.querySelector<HTMLElement>('[data-transcript-entry="current"]')!;
  expect(actualContainer.scrollTop).toBe(315);
  expect(row.getBoundingClientRect().top).toBe(150);

  fireEvent.wheel(actualContainer);
  actualContainer.scrollTop += 40;
  fireEvent.scroll(actualContainer);
  expect(row!.getBoundingClientRect().top).toBe(110);
  await new Promise((resolve) => setTimeout(resolve, 170));
  naturalTop += 60;
  act(() => resizeCallbacks.at(-1)?.());
  expect(row!.getBoundingClientRect().top).toBe(110);
  HTMLElement.prototype.getBoundingClientRect = originalRect;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
