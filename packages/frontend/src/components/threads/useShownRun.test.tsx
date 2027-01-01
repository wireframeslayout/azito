// @vitest-environment jsdom
import { cleanup, renderHook } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { useShownRun } from './useShownRun';

afterEach(cleanup);

const thread = (run: object | null) => ({ id: 5, run }) as never;
const atWork = { id: 9, engine: 'steps', status: 'running' };

function shown(options: Partial<Parameters<typeof useShownRun>[0]>) {
  const open = vi.fn();
  const onRunShown = vi.fn();
  renderHook(() => useShownRun({
    thread: thread(atWork), tabs: { activeId: 'conversations:5', open }, sessionId: undefined, runId: undefined, onRunShown, ...options,
  }));
  return { open, onRunShown };
}

it('brings the run at work forward as a thread is opened', () => {
  expect(shown({}).open).toHaveBeenCalledWith('workflow', { threadId: 5, runId: 9 });
});

it('leaves the conversation or the tab that was asked for in front, and a run that is over where it is', () => {
  expect(shown({ sessionId: 3 }).open).not.toHaveBeenCalled();
  expect(shown({ tabs: { activeId: 'files:1', open: vi.fn() } }).open).not.toHaveBeenCalled();
  expect(shown({ thread: thread({ ...atWork, status: 'review' }) }).open).not.toHaveBeenCalled();
});

it('brings the run asked for forward once, whatever else is in front', () => {
  const { open, onRunShown } = shown({ sessionId: 3, runId: 4 });
  expect(open).toHaveBeenCalledWith('workflow', { threadId: 5, runId: 4 });
  expect(onRunShown).toHaveBeenCalled();
});
