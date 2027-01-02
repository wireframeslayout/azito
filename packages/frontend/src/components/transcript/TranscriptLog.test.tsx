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
const getClientRects = HTMLElement.prototype.getClientRects;
HTMLElement.prototype.getClientRects = function () {
  if (this.matches?.('[data-transcript-entry][data-transcript-block-index]')) return [new DOMRect(0, 0, 1, 1)] as unknown as DOMRectList;
  return getClientRects.call(this);
};
vi.mock('./styles/BubbleEntry', () => ({ default: ({ group }: { group: { type: string; entries: Array<{ uuid: string; blocks: Array<{ text?: string }> }> } }) => {
  drawn();
  const rows = group.entries.flatMap((entry) => entry.blocks.map((block, blockIndex) => <p
    key={`${entry.uuid}-${blockIndex}`}
    data-transcript-entry={entry.uuid}
    data-transcript-block-index={blockIndex}
    ref={(element) => { if (element) Object.defineProperty(element, 'getClientRects', { configurable: true, value: () => [new DOMRect(0, 0, 1, 1)] }); }}
  >{block.text}</p>));
  return group.type === 'tool' && group.entries.length > 1
    ? <details className="tool-run"><summary>Tools</summary>{rows}</details>
    : <>{rows}</>;
} }));

function giveRect(element: HTMLElement): void {
  Object.defineProperty(element, 'getClientRects', { configurable: true, value: () => [new DOMRect(0, 0, 1, 1)] });
}

function scrollAwayFromBottom(container: HTMLElement): void {
  container.scrollTop = container.scrollHeight - container.clientHeight;
  fireEvent.scroll(container);
  container.scrollTop = 0;
  fireEvent.scroll(container);
}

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
  expect(screen.getByText('two')).toBeTruthy();
  expect(drawn).toHaveBeenCalledTimes(before);
  vi.unstubAllGlobals();
});

it('uses the previous height-difference correction when no visible block has a marker', () => {
  vi.stubGlobal('IntersectionObserver', class { observe() {} disconnect() {} });
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  const ref = createRef<TranscriptLogHandle>();
  const entry = (uuid: string): TranscriptLogProps['entries'][number] => ({ uuid, type: 'user', timestamp: null, blocks: [{ kind: 'text', text: uuid }] });
  const props: TranscriptLogProps = {
    ref, entries: [entry('current')], loading: false, notFound: false, error: null, errorDescription: null,
    older: NO_OLDER_ENTRIES, agentLabel: 'CLAUDE',
  };
  const view = render(<TranscriptLog {...props} />);
  const container = view.container.querySelector<HTMLElement>('.transcript-scroll')!;
  let scrollHeight = 500;
  Object.defineProperty(container, 'clientHeight', { configurable: true, value: 100 });
  Object.defineProperty(container, 'scrollHeight', { configurable: true, get: () => scrollHeight });
  scrollAwayFromBottom(container);
  Object.defineProperty(document, 'elementsFromPoint', { configurable: true, value: () => [] });
  act(() => ref.current?.keepPlace());
  expect(container.style.overflowAnchor).toBe('none');
  scrollHeight = 700;
  view.rerender(<TranscriptLog {...props} entries={[entry('older'), entry('current')]} />);
  expect(container.scrollTop).toBe(200);
  act(() => ref.current?.reset());
  expect(container.style.overflowAnchor).toBe('');
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it('restores browser scroll anchoring when anchor tracking unmounts', () => {
  vi.stubGlobal('IntersectionObserver', class { observe() {} disconnect() {} });
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  const ref = createRef<TranscriptLogHandle>();
  const props: TranscriptLogProps = {
    ref, entries: [], loading: false, notFound: false, error: null, errorDescription: null,
    older: NO_OLDER_ENTRIES, agentLabel: 'CLAUDE',
  };
  const view = render(<TranscriptLog {...props} />);
  const container = view.container.querySelector<HTMLElement>('.transcript-scroll')!;
  act(() => ref.current?.keepPlace());
  expect(container.style.overflowAnchor).toBe('none');
  view.unmount();
  expect(container.style.overflowAnchor).toBe('');
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it('stops prepend tracking before returning to the latest messages', () => {
  vi.stubGlobal('IntersectionObserver', class { observe() {} disconnect() {} });
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  const ref = createRef<TranscriptLogHandle>();
  const props: TranscriptLogProps = {
    ref, entries: [], loading: false, notFound: false, error: null, errorDescription: null,
    older: NO_OLDER_ENTRIES, agentLabel: 'CLAUDE',
  };
  const view = render(<TranscriptLog {...props} />);
  const container = view.container.querySelector<HTMLElement>('.transcript-scroll')!;
  const scrollTo = vi.fn();
  container.scrollTo = scrollTo;
  act(() => ref.current?.keepPlace());
  expect(container.style.overflowAnchor).toBe('none');
  act(() => ref.current?.scrollToBottom('smooth'));
  expect(scrollTo).toHaveBeenCalledWith({ top: container.scrollHeight, behavior: 'smooth' });
  expect(container.style.overflowAnchor).toBe('');
  view.unmount();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it('uses the next visible row when a tool boundary folds the original anchor', () => {
  vi.stubGlobal('IntersectionObserver', class { observe() {} disconnect() {} });
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  const ref = createRef<TranscriptLogHandle>();
  const tool = (uuid: string): TranscriptLogProps['entries'][number] => ({
    uuid, type: 'tool', timestamp: null, blocks: [{ kind: 'tool_use', name: 'Bash', input: 'true', truncated: false }],
  });
  const target: TranscriptLogProps['entries'][number] = { uuid: 'visible-target', type: 'assistant', timestamp: null, blocks: [{ kind: 'text', text: 'visible target' }] };
  const props: TranscriptLogProps = {
    ref, entries: [tool('tool-current'), target], loading: false, notFound: false, error: null, errorDescription: null,
    older: NO_OLDER_ENTRIES, agentLabel: 'CLAUDE',
  };
  let container: HTMLElement | null = null;
  let toolRow: HTMLElement | null = null;
  let targetRow: HTMLElement | null = null;
  let targetNaturalTop = 150;
  let scrollHeight = 500;
  const originalRect = HTMLElement.prototype.getBoundingClientRect;
  HTMLElement.prototype.getBoundingClientRect = function () {
    if (this.classList.contains('transcript-scroll')) return ({ top: 100, bottom: 200, left: 0, right: 300, width: 300, height: 100, x: 0, y: 100, toJSON: () => ({}) }) as DOMRect;
    if (this === toolRow && container) {
      const top = 110 - container.scrollTop;
      return ({ top, bottom: top + 20, left: 0, right: 100, width: 100, height: 20, x: 0, y: top, toJSON: () => ({}) }) as DOMRect;
    }
    if (this === targetRow && container) {
      const top = targetNaturalTop - container.scrollTop;
      return ({ top, bottom: top + 20, left: 0, right: 100, width: 100, height: 20, x: 0, y: top, toJSON: () => ({}) }) as DOMRect;
    }
    return originalRect.call(this);
  };
  Object.defineProperty(document, 'elementsFromPoint', {
    configurable: true,
    value: (_x: number, y: number) => [y < 140 ? toolRow : targetRow],
  });

  const view = render(<TranscriptLog {...props} />);
  container = view.container.querySelector<HTMLElement>('.transcript-scroll')!;
  Object.defineProperty(container, 'clientHeight', { configurable: true, value: 100 });
  Object.defineProperty(container, 'scrollHeight', { configurable: true, get: () => scrollHeight });
  toolRow = view.container.querySelector<HTMLElement>('[data-transcript-entry="tool-current"]')!;
  targetRow = view.container.querySelector<HTMLElement>('[data-transcript-entry="visible-target"]')!;
  Object.defineProperty(container, 'clientHeight', { configurable: true, value: 100 });
  Object.defineProperty(container, 'scrollHeight', { configurable: true, get: () => scrollHeight });
  scrollAwayFromBottom(container);
  giveRect(toolRow);
  giveRect(targetRow);
  act(() => ref.current?.keepPlace());

  targetNaturalTop += 80;
  scrollHeight += 80;
  view.rerender(<TranscriptLog {...props} entries={[tool('tool-older'), ...props.entries]} />);
  toolRow = view.container.querySelector<HTMLElement>('[data-transcript-entry="tool-current"]')!;

  expect(toolRow.closest('details:not([open])')).not.toBeNull();
  expect(container.scrollTop).toBe(80);
  expect(targetRow.getBoundingClientRect().top).toBe(150);
  view.unmount();
  HTMLElement.prototype.getBoundingClientRect = originalRect;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it('keeps the opened inherited conversation anchored when an older page is added', () => {
  vi.stubGlobal('IntersectionObserver', class { observe() {} disconnect() {} });
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  const ref = createRef<TranscriptLogHandle>();
  const entry = (uuid: string): TranscriptLogProps['entries'][number] => ({ uuid, type: 'assistant', timestamp: null, blocks: [{ kind: 'text', text: uuid }] });
  const fork = (entries: TranscriptLogProps['entries']): NonNullable<TranscriptLogProps['fork']> => ({ divider: <div>fork</div>, folded: { entries, older: NO_OLDER_ENTRIES } });
  const props: TranscriptLogProps = {
    ref, entries: [entry('branch-current')], loading: false, notFound: false, error: null, errorDescription: null,
    older: NO_OLDER_ENTRIES, agentLabel: 'CLAUDE', fork: fork([entry('inherited-current')]),
  };
  let container: HTMLElement | null = null;
  let row: HTMLElement | null = null;
  let naturalTop = 140;
  const originalRect = HTMLElement.prototype.getBoundingClientRect;
  HTMLElement.prototype.getBoundingClientRect = function () {
    if (this.classList.contains('transcript-scroll')) return ({ top: 100, bottom: 200, left: 0, right: 300, width: 300, height: 100, x: 0, y: 100, toJSON: () => ({}) }) as DOMRect;
    if (this.dataset.transcriptEntry === 'inherited-current' && container) {
      const top = naturalTop - container.scrollTop;
      return ({ top, bottom: top + 30, left: 0, right: 100, width: 100, height: 30, x: 0, y: top, toJSON: () => ({}) }) as DOMRect;
    }
    return originalRect.call(this);
  };
  Object.defineProperty(document, 'elementsFromPoint', { configurable: true, value: () => [row] });
  const view = render(<TranscriptLog {...props} />);
  container = view.container.querySelector<HTMLElement>('.transcript-scroll')!;
  Object.defineProperty(container, 'clientHeight', { configurable: true, value: 100 });
  Object.defineProperty(container, 'scrollHeight', { configurable: true, value: 500 });
  scrollAwayFromBottom(container);
  fireEvent.click(screen.getByRole('button', { name: 'fork.showInherited' }));
  row = view.container.querySelector<HTMLElement>('[data-transcript-entry="inherited-current"][data-transcript-block-index="0"]')!;
  giveRect(row);
  act(() => ref.current?.keepPlace());
  naturalTop += 80;
  view.rerender(<TranscriptLog {...props} fork={fork([entry('inherited-older'), entry('inherited-current')])} />);
  row = view.container.querySelector<HTMLElement>('[data-transcript-entry="inherited-current"][data-transcript-block-index="0"]')!;
  expect(container.scrollTop).toBe(80);
  expect(row.getBoundingClientRect().top).toBe(140);
  HTMLElement.prototype.getBoundingClientRect = originalRect;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it('applies the prepend correction once when the reader scrolls before the page is rendered', () => {
  vi.stubGlobal('IntersectionObserver', class { observe() {} disconnect() {} });
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  const ref = createRef<TranscriptLogHandle>();
  const entry = (uuid: string): TranscriptLogProps['entries'][number] => ({ uuid, type: 'assistant', timestamp: null, blocks: [{ kind: 'text', text: uuid }] });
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
  Object.defineProperty(container, 'scrollHeight', { configurable: true, value: 500 });
  row = view.container.querySelector<HTMLElement>('[data-transcript-entry="current"][data-transcript-block-index="0"]')!;
  giveRect(row);
  scrollAwayFromBottom(container);
  act(() => ref.current?.keepPlace());

  container.scrollTop = 20;
  fireEvent.scroll(container);
  expect(row.getBoundingClientRect().top).toBe(130);
  naturalTop += 100;
  view.rerender(<TranscriptLog {...props} entries={[entry('older'), entry('current')]} />);

  expect(container.scrollTop).toBe(120);
  expect(row.getBoundingClientRect().top).toBe(130);
  view.unmount();
  HTMLElement.prototype.getBoundingClientRect = originalRect;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it('keeps the visible block through successive prepends and rebases on a scroll with no input event', async () => {
  const resizeCallbacks: Array<() => void> = [];
  vi.stubGlobal('IntersectionObserver', class { observe() {} disconnect() {} });
  vi.stubGlobal('ResizeObserver', class {
    callback: () => void;
    constructor(callback: () => void) { this.callback = callback; resizeCallbacks.push(callback); }
    observe() {}
    disconnect() {}
  });
  const ref = createRef<TranscriptLogHandle>();
  const entry = (uuid: string): TranscriptLogProps['entries'][number] => ({ uuid, type: uuid === 'older' ? 'assistant' : 'user', timestamp: null, blocks: uuid === 'current' ? [{ kind: 'text', text: 'current intro' }, { kind: 'text', text: 'current long block' }] : [{ kind: 'text', text: uuid }] });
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
  Object.defineProperty(actualContainer, 'scrollHeight', { configurable: true, value: 1_000 });
  scrollAwayFromBottom(actualContainer);
  row = view.container.querySelector<HTMLElement>('[data-transcript-entry="current"][data-transcript-block-index="1"]')!;
  giveRect(row);

  act(() => ref.current?.keepPlace());
  naturalTop += 100;
  view.rerender(<TranscriptLog {...props} entries={[entry('older'), entry('current')]} />);
  row = view.container.querySelector<HTMLElement>('[data-transcript-entry="current"][data-transcript-block-index="1"]')!;
  giveRect(row);
  expect(actualContainer.scrollTop).toBe(100);
  expect(row!.getBoundingClientRect().top).toBe(150);

  naturalTop += 50;
  act(() => resizeCallbacks.at(-1)?.());
  expect(actualContainer.scrollTop).toBe(150);
  expect(row!.getBoundingClientRect().top).toBe(150);

  act(() => ref.current?.keepPlace());
  naturalTop += 75;
  view.rerender(<TranscriptLog {...props} entries={[entry('older-2'), entry('older'), entry('current')]} />);
  row = view.container.querySelector<HTMLElement>('[data-transcript-entry="current"][data-transcript-block-index="1"]')!;
  giveRect(row);
  expect(actualContainer.scrollTop).toBe(225);
  expect(row.getBoundingClientRect().top).toBe(150);

  act(() => ref.current?.keepPlace());
  naturalTop += 90;
  view.rerender(<TranscriptLog {...props} entries={[entry('older-3'), entry('older-2'), entry('older'), entry('current')]} />);
  row = view.container.querySelector<HTMLElement>('[data-transcript-entry="current"][data-transcript-block-index="1"]')!;
  giveRect(row);
  expect(actualContainer.scrollTop).toBe(315);
  expect(row.getBoundingClientRect().top).toBe(150);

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
