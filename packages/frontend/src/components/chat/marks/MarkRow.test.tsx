// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import i18n from 'i18next';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import '../../../i18n';
import { MarkRow } from './MarkRow';
import type { ActionMark, SubthreadMark } from './markModel';

const action: ActionMark = { id: 3, sessionId: 1, kind: 'confirm', state: 'open', at: '2027-01-02T00:00:00.000Z' };
const todo: ActionMark = { ...action, id: 4, kind: 'todo' };
const sub = (threadId: number, title: string, archived = false): SubthreadMark => ({ threadId, sessionId: 1, title, archived, at: '2027-01-02T00:00:00.000Z' });
const onAction = vi.fn();
const onThread = vi.fn();

const row = (actions: ActionMark[], subthreads: SubthreadMark[] = []) =>
  <MarkRow actions={actions} subthreads={subthreads} onAction={onAction} onThread={onThread} />;

beforeEach(async () => {
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }));
  await i18n.changeLanguage('ja');
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

describe('a row of marks', () => {
  it('takes to the confirmation, and to the only sub-thread', () => {
    render(row([action], [sub(9, '会員サイト')]));
    fireEvent.click(screen.getByRole('button', { name: '確認を出しました' }));
    fireEvent.click(screen.getByRole('button', { name: 'サブスレッド 1 件' }));
    expect(onAction).toHaveBeenCalledWith('confirm', action);
    expect(onThread).toHaveBeenCalledWith(9, '会員サイト');
  });

  it('asks which of several sub-threads, showing what cannot be seen in a title', async () => {
    render(row([], [sub(9, '会員\u202Eサイト'), sub(10, '採用サイト', true)]));
    const button = screen.getByRole('button', { name: 'サブスレッド 2 件' });
    await act(async () => { fireEvent.click(button); });
    expect(screen.getByRole('menuitem', { name: /#9 会員.*U\+202E.*サイト/ })).toBeInTheDocument();
    await act(async () => { fireEvent.click(screen.getByRole('menuitem', { name: '#10 採用サイト（アーカイブ済み）' })); });
    expect(onThread).toHaveBeenCalledWith(10, '採用サイト');
    expect(screen.queryByRole('menu')).toBeNull();
    expect(button).toHaveFocus();
  });

  it('does not take a click that comes to another button than the one pressed, and adds at the end', () => {
    const view = render(row([todo]));
    const pressed = screen.getByRole('button', { name: 'ToDo を出しました' });
    fireEvent.pointerDown(pressed, { pointerId: 1, pointerType: 'touch' });
    view.rerender(row([todo], [sub(9, 's')]));
    // A sub-thread stands first in a row; under a press it goes to the end, and the click lands where the finger was lifted.
    expect(screen.getAllByRole('button').map((each) => each.textContent)).toEqual(['ToDo を出しました', 'サブスレッド 1 件']);
    fireEvent.pointerUp(pressed, { pointerId: 1, pointerType: 'touch' });
    fireEvent.click(screen.getByRole('button', { name: 'サブスレッド 1 件' }));
    expect(onAction).not.toHaveBeenCalled();
    expect(onThread).not.toHaveBeenCalled();
  });
});
