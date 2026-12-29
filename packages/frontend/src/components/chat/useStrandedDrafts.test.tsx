// @vitest-environment jsdom
import { cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, expect, it } from 'vitest';
import type { ReactNode } from 'react';
import { ConversationDirectoryContext, type ConversationDirectory } from '../../hooks/useConversationDirectory';
import { beginSend, forgetDrafts, getDraft, writeDraft } from '../transcript/composerDraftStore';
import { useStrandedDrafts } from './useStrandedDrafts';

beforeEach(() => { localStorage.clear(); forgetDrafts(); });
afterEach(cleanup);

/** A directory that lists the windows `open`. */
const listing = (open: number[], loaded = true) => ({ children }: { children: ReactNode }) => (
  <ConversationDirectoryContext.Provider value={{ loaded, entries: open.map((number) => ({ kind: 'terminal', number })) } as unknown as ConversationDirectory}>
    {children}
  </ConversationDirectoryContext.Provider>
);
const open = (windows: number[], loaded?: boolean) => (
  renderHook(() => useStrandedDrafts({ id: 3, formerNumbers: [5] }), { wrapper: listing(windows, loaded) })
);

it('takes in what was left under a window that is gone', () => {
  localStorage.setItem('azito.transcript.draft.window-5', 'left behind');
  localStorage.setItem('azito.transcript.draft.session-3', 'already there');

  open([]);

  expect(getDraft('session-3').text).toBe('already there\n\nleft behind');
  expect(getDraft('window-5').text).toBe('');
});

it.each([['the window is still there', [5], true], ['the windows are not listed yet', [], false]])(
  'leaves it where %s',
  (_name, windows, loaded) => {
    writeDraft('window-5', 'written there');

    open(windows as number[], loaded as boolean);

    expect(getDraft('window-5').text).toBe('written there');
    expect(getDraft('session-3').text).toBe('');
  },
);

it('waits for what is still being sent there', () => {
  writeDraft('window-5', 'on its way');
  beginSend('window-5');

  open([]);

  expect(getDraft('window-5').text).toBe('on its way');
  expect(getDraft('session-3').text).toBe('');
});
