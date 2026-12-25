// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { isChatWatched, watchChat } from './watchedChats';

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
