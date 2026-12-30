// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { isChatWatched, isItemWatched, onItemWatched, watchChat, watchItem } from './watchedChats';

afterEach(() => vi.restoreAllMocks());
const element = (shown: boolean) => Object.assign(document.createElement('div'), { checkVisibility: () => shown });

it('is watched only while it is on screen and the browser is in front', () => {
  const focus = vi.spyOn(document, 'hasFocus').mockReturnValue(true);
  const hidden = watchChat(1, element(false));
  expect(isChatWatched(1)).toBe(false);
  const shown = watchChat(1, element(true));
  expect(isChatWatched(1)).toBe(true);
  expect(isChatWatched(2)).toBe(false);
  focus.mockReturnValue(false);
  expect(isChatWatched(1)).toBe(false);
  focus.mockReturnValue(true);
  shown();
  hidden();
  expect(isChatWatched(1)).toBe(false);
});

it('tells an item from another one of the same conversation, and only while it is on screen', () => {
  vi.spyOn(document, 'hasFocus').mockReturnValue(true);
  const told = vi.fn();
  const off = onItemWatched(told);
  const hidden = watchItem(['session_request:1'], element(false));
  expect(isItemWatched('session_request:1')).toBe(false);
  const open = watchItem(['session_request:1'], element(true));
  expect(told).toHaveBeenCalledTimes(2);
  expect(isItemWatched('session_request:1')).toBe(true);
  expect(isItemWatched('session_request:2')).toBe(false);
  open();
  hidden();
  off();
  expect(isItemWatched('session_request:1')).toBe(false);
});
