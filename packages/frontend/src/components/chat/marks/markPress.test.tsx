// @vitest-environment jsdom
// A press and the click that ends it, over the whole log: rows of marks come and go while a finger is down.
import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import i18n from '../../../i18n';
import TranscriptLog, { NO_OLDER_ENTRIES } from '../../transcript/TranscriptLog';
import type { TranscriptEntry } from '../../transcript/transcriptTypes';
import type { ActionMark, SubthreadMark } from './markModel';
import { ThreadMarksContext, type ThreadMarksValue } from './threadMarksContext';

const at = '2027-01-02T00:00:00.000Z';
const todo: ActionMark = { id: 4, sessionId: 1, kind: 'todo', state: 'open', at };
const confirm: ActionMark = { ...todo, id: 5, kind: 'confirm' };
const sub: SubthreadMark = { threadId: 9, sessionId: 1, title: 's', archived: false, at };
const openAction = vi.fn();
const openThread = vi.fn();

const text = (uuid: string): TranscriptEntry => ({ uuid, type: 'assistant', timestamp: at, blocks: [{ kind: 'text', text: uuid }] });
const marked = (uuid: string, actions: number[], subthreads: number[] = []): TranscriptEntry =>
  ({ uuid, type: 'system', systemKind: 'inserted', timestamp: at, blocks: [], threadMarks: { actions, subthreads } });

const log = (entries: TranscriptEntry[]) => {
  const value: ThreadMarksValue = { marks: { actions: [todo, confirm], subthreads: [sub] }, openAction, openThread };
  return (
    <ThreadMarksContext.Provider value={value}>
      <TranscriptLog entries={entries} loading={false} notFound={false} error={null} older={NO_OLDER_ENTRIES} agentLabel="CLAUDE" />
    </ThreadMarksContext.Provider>
  );
};
const button = (name: string) => screen.getByRole('button', { name });
const down = (element: Element) => fireEvent.pointerDown(element, { pointerId: 1, pointerType: 'touch' });
const upAndClick = (element: Element) => {
  fireEvent.pointerUp(element, { pointerId: 1, pointerType: 'touch' });
  fireEvent.click(element);
};

beforeEach(async () => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  vi.stubGlobal('IntersectionObserver', class { observe() {} disconnect() {} });
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }));
  Element.prototype.scrollTo = () => {};
  await i18n.changeLanguage('ja');
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

it('does not take a click that comes to a row made while another button was pressed', () => {
  const view = render(log([text('a'), marked('m1', [4])]));
  down(button('ToDo を出しました'));
  view.rerender(log([text('a'), marked('m2', [5]), marked('m1', [4])]));
  upAndClick(button('確認を出しました'));
  expect(openAction).not.toHaveBeenCalled();
});

it('does not take a click that comes to another button of the row, which gains it at its end', () => {
  const view = render(log([marked('m1', [4])]));
  down(button('ToDo を出しました'));
  view.rerender(log([marked('m1', [4], [9])]));
  // A sub-thread stands first in a row; under a press it goes to the end.
  expect(screen.getAllByRole('button').map((each) => each.textContent)).toEqual(['ToDo を出しました', 'サブスレッド 1 件']);
  upAndClick(button('サブスレッド 1 件'));
  expect(openThread).not.toHaveBeenCalled();
});

it('takes the click on what was pressed, and one with no press', () => {
  render(log([marked('m1', [4])]));
  down(button('ToDo を出しました'));
  upAndClick(button('ToDo を出しました'));
  fireEvent.click(button('ToDo を出しました'));
  expect(openAction).toHaveBeenCalledTimes(2);
});
