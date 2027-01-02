// @vitest-environment jsdom
import { cleanup, renderHook } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import { useShownRun } from './useShownRun';

afterEach(cleanup);

const thread = (run: object | null) => ({ id: 5, run }) as never;
const atWork = { id: 9, engine: 'steps', status: 'running' };

const tabsAt = (activeId: string, open: ReturnType<typeof vi.fn>, items: object[] = [], setData = vi.fn()) => (
  { activeId, open, items, setData } as unknown as Parameters<typeof useShownRun>[0]['tabs']
);

function shown(options: Partial<Parameters<typeof useShownRun>[0]>, entry: string | { pathname: string; key: string } = '/') {
  const open = vi.fn();
  const onRunShown = vi.fn();
  renderHook(() => useShownRun({
    thread: thread(atWork), tabs: tabsAt('conversations:5', open), sessionId: undefined, showRun: undefined, onRunShown, isVisible: true, ...options,
  }), { wrapper: ({ children }) => <MemoryRouter initialEntries={[entry]}>{children}</MemoryRouter> });
  return { open, onRunShown };
}

it('brings the run at work forward as a thread is opened', () => {
  expect(shown({}).open).toHaveBeenCalledWith('workflow', { threadId: 5, runId: 9 });
});

it('adds nothing to the history for a thread come to by back or forward', () => {
  const back = { pathname: '/', key: 'seen-before' };
  expect(shown({}, back).open).not.toHaveBeenCalled();
  // What is asked for by name is shown all the same.
  expect(shown({ showRun: 4 }, back).open).toHaveBeenCalled();
});

it('leaves the conversation or the tab that was asked for in front, and a run that is over where it is', () => {
  expect(shown({ sessionId: 3 }).open).not.toHaveBeenCalled();
  const elsewhere = vi.fn();
  shown({ tabs: tabsAt('files:1', elsewhere) });
  expect(elsewhere).not.toHaveBeenCalled();
  expect(shown({ thread: thread({ ...atWork, status: 'review' }) }).open).not.toHaveBeenCalled();
});

it('leaves the conversation the person chose in front once the run has its tab', () => {
  const withTab = (runId: number) => {
    const open = vi.fn();
    shown({ tabs: tabsAt('conversations:5', open, [{ tab: { status: 'ok', kind: 'workflow', data: { threadId: 5, runId } } }]) });
    return open;
  };
  expect(withTab(9)).not.toHaveBeenCalled();
  // A tab of an earlier run does not keep the one at work back.
  expect(withTab(8)).toHaveBeenCalled();
});

it('brings the run asked for forward once, whatever else is in front', () => {
  const { open, onRunShown } = shown({ sessionId: 3, showRun: 4 });
  expect(open).toHaveBeenCalledWith('workflow', { threadId: 5, runId: 4 });
  expect(onRunShown).toHaveBeenCalled();
});

const workflowTab = (runId: number) => [{ key: 'workflow:5', tab: { status: 'ok', kind: 'workflow', data: { threadId: 5, runId } } }];
const reloaded = { pathname: '/', key: 'seen-before' };

function openedOn(runId: number, options: Partial<Parameters<typeof useShownRun>[0]> = {}, activeId = 'workflow:5') {
  const setData = vi.fn();
  const open = vi.fn();
  const { onRunShown } = shown({ tabs: tabsAt(activeId, open, workflowTab(runId), setData), ...options }, reloaded);
  return { setData, open, onRunShown };
}

it('turns a workflow tab left on an earlier run to the one at work, also by a reload', () => {
  expect(openedOn(8).setData).toHaveBeenCalledWith('workflow:5', { threadId: 5, runId: 9 });
  // With the conversation in front it stays in front.
  const behind = openedOn(8, { sessionId: 3 }, 'conversations:5');
  expect(behind.setData).toHaveBeenCalled();
  expect(behind.open).not.toHaveBeenCalled();
});

it('leaves a run that is looked at where nothing is at work', () => {
  expect(openedOn(8, { thread: thread({ ...atWork, status: 'review' }) }).setData).not.toHaveBeenCalled();
});

it('shows the run asked for by name, whatever is at work', () => {
  const named = openedOn(8, { showRun: 7 });
  expect(named.open).toHaveBeenCalledWith('workflow', { threadId: 5, runId: 7 });
  expect(named.setData).not.toHaveBeenCalled();
});

it('does not turn the tab for a run that starts once the thread is open', () => {
  const setData = vi.fn();
  const tabs = tabsAt('workflow:5', vi.fn(), workflowTab(8), setData);
  const view = renderHook((run: object) => useShownRun({
    thread: thread(run), tabs, sessionId: undefined, showRun: undefined, onRunShown: undefined, isVisible: true,
  }), {
    initialProps: { id: 8, engine: 'steps', status: 'review' }, wrapper: ({ children }) => <MemoryRouter>{children}</MemoryRouter>,
  });
  view.rerender(atWork);
  expect(setData).not.toHaveBeenCalled();
});

/** A thread left and come back to, with the run its workflow tab shows and the newest run of it at each time. */
function comeBackTo(newest: number) {
  const setData = vi.fn();
  const view = renderHook(({ run, runId, isVisible }: { run: number; runId: number; isVisible: boolean }) => useShownRun({
    thread: thread({ id: run, engine: 'steps', status: run === 8 ? 'review' : 'running' }), tabs: tabsAt('workflow:5', vi.fn(), workflowTab(runId), setData),
    sessionId: 3, showRun: undefined, onRunShown: undefined, isVisible,
  }), { initialProps: { run: newest, runId: 8, isVisible: true }, wrapper: ({ children }) => <MemoryRouter>{children}</MemoryRouter> });
  return { setData, at: view.rerender };
}

it('turns to a run that started while the thread was away, once it is seen again', () => {
  const { setData, at } = comeBackTo(8);
  at({ run: 8, runId: 8, isVisible: false });
  at({ run: 9, runId: 8, isVisible: false });
  expect(setData).not.toHaveBeenCalled();
  at({ run: 9, runId: 8, isVisible: true });
  expect(setData).toHaveBeenCalledWith('workflow:5', { threadId: 5, runId: 9 });
});

it('keeps an earlier run the person chose when the newer one was there already', () => {
  const { setData, at } = comeBackTo(8);
  // Run 9 starts, the person looks at it and then chooses run 8 again.
  at({ run: 9, runId: 8, isVisible: true });
  at({ run: 9, runId: 9, isVisible: true });
  at({ run: 9, runId: 8, isVisible: true });
  at({ run: 9, runId: 8, isVisible: false });
  at({ run: 9, runId: 8, isVisible: true });
  expect(setData).not.toHaveBeenCalled();
});

it('turns to the newer run when seen again without going back or forward since it was put away', () => {
  const { setData, at } = comeBackTo(8);
  // Gone back to while it is looked at: the last movement is a "back" from here on.
  window.dispatchEvent(new PopStateEvent('popstate'));
  at({ run: 8, runId: 8, isVisible: false });
  at({ run: 9, runId: 8, isVisible: false });
  at({ run: 9, runId: 8, isVisible: true });
  expect(setData).toHaveBeenCalledWith('workflow:5', { threadId: 5, runId: 9 });
});

it('keeps the run where it was gone back to after being put away', () => {
  const { setData, at } = comeBackTo(8);
  at({ run: 8, runId: 8, isVisible: false });
  window.dispatchEvent(new PopStateEvent('popstate'));
  at({ run: 9, runId: 8, isVisible: true });
  expect(setData).not.toHaveBeenCalled();
});

// Last: the browser has gone back from here on.
it('keeps the run of a thread come back to', () => {
  window.dispatchEvent(new PopStateEvent('popstate'));
  expect(openedOn(8).setData).not.toHaveBeenCalled();
});
