// @vitest-environment jsdom
import { render, renderHook, screen } from '@testing-library/react';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import TranscriptLog, { NO_OLDER_ENTRIES, type TranscriptLogProps } from '../../transcript/TranscriptLog';
import type { TranscriptEntry } from '../../transcript/transcriptTypes';
import { ThreadMarksContext, type ThreadMarksValue } from './threadMarksContext';
import { useMarkedEntries } from './useMarkedEntries';

vi.mock('react-i18next', async (importOriginal) => {
  const t = (key: string) => key;
  const i18n = { language: 'en' };
  return { ...await importOriginal<typeof import('react-i18next')>(), useTranslation: () => ({ t, i18n }) };
});
const { drawn } = vi.hoisted(() => ({ drawn: vi.fn() }));
vi.mock('../../transcript/styles/BubbleEntry', () => ({ default: () => { drawn(); return <p>entry</p>; } }));

beforeAll(() => {
  const observer = class { observe() {} disconnect() {} };
  vi.stubGlobal('IntersectionObserver', observer);
  vi.stubGlobal('ResizeObserver', observer);
});
afterAll(() => vi.unstubAllGlobals());

const at = (seconds: number) => new Date(Date.UTC(2027, 0, 2) + seconds * 1000).toISOString();

it('does not draw the 2,000 entries again when the state of one of 200 marks changes', () => {
  const entries: TranscriptEntry[] = Array.from({ length: 2000 }, (_, i) => (
    { uuid: `e${i}`, type: i % 2 ? 'assistant' : 'user', timestamp: at(i), blocks: [], ...(i % 2 ? { turnEnd: true as const } : {}) }
  ));
  const marks = (state: 'open' | 'done') => ({
    actions: Array.from({ length: 200 }, (_, i) => ({ id: i + 1, sessionId: 1, kind: 'todo' as const, state: i === 0 ? state : 'open' as const, at: at(i * 10) })),
    subthreads: [],
  });
  const still = { closed: false, running: false };
  const hook = renderHook(({ state }) => useMarkedEntries(entries, marks(state), 1, still), { initialProps: { state: 'open' as 'open' | 'done' } });
  const placed = hook.result.current;
  hook.rerender({ state: 'done' });
  expect(hook.result.current).toBe(placed);

  const value = (state: 'open' | 'done'): ThreadMarksValue => ({ marks: marks(state), error: null, retry: () => {}, openAction: () => {}, openThread: () => {} });
  const props: TranscriptLogProps = {
    entries: placed, loading: false, notFound: false, error: null, errorDescription: null, onRetry: () => {}, older: NO_OLDER_ENTRIES, agentLabel: 'CLAUDE',
  };
  // The same element, as the screen keeps it: what is above changes, and only who reads the context is drawn.
  const log = <TranscriptLog {...props} />;
  const view = render(<ThreadMarksContext.Provider value={value('open')}>{log}</ThreadMarksContext.Provider>);
  expect(screen.getAllByRole('button', { name: /marks\.todo\.asked/ })).toHaveLength(200);
  const before = drawn.mock.calls.length;
  view.rerender(<ThreadMarksContext.Provider value={value('done')}>{log}</ThreadMarksContext.Provider>);
  expect(screen.getAllByRole('button', { name: /marks\.todo\.done/ })).toHaveLength(1);
  expect(drawn.mock.calls.length).toBe(before);
}, 30_000);
