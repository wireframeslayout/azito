import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { SIDEBAR_KEY, useSidebarLayout } from './useSidebarLayout';

const load = () => renderHook(() => useSidebarLayout());
const saved = () => JSON.parse(localStorage.getItem(SIDEBAR_KEY)!);

beforeEach(() => localStorage.clear());
afterEach(() => vi.restoreAllMocks());

it.each([
  '{', 'null', '[1]', '"x"',
  JSON.stringify({ v: 2, collapsed: true, width: 400 }),
  JSON.stringify({ v: 1, collapsed: 'yes', width: 199 }),
  JSON.stringify({ v: 1, width: 601 }),
  JSON.stringify({ v: 1, width: '400' }),
])('starts from the defaults for %s', (value) => {
  localStorage.setItem(SIDEBAR_KEY, value);
  expect(load().result.current).toMatchObject({ collapsed: false, width: 320 });
});

it('reads what was saved, and writes back the fields it does not know', () => {
  localStorage.setItem(SIDEBAR_KEY, JSON.stringify({ v: 1, collapsed: true, width: 400, later: 'kept' }));
  const { result } = load();
  expect(result.current).toMatchObject({ collapsed: true, width: 400 });
  act(() => result.current.setCollapsed(false));
  expect(saved()).toEqual({ v: 1, collapsed: false, width: 400, later: 'kept' });
});

it('saves a width only when it is committed', () => {
  const { result } = load();
  act(() => result.current.resize(500));
  expect(result.current.width).toBe(500);
  expect(localStorage.getItem(SIDEBAR_KEY)).toBeNull();
  act(() => result.current.commitWidth(480));
  expect(saved()).toEqual({ v: 1, collapsed: false, width: 480 });
});

it('goes on for this display when the browser cannot save', () => {
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('quota'); });
  const { result } = load();
  act(() => result.current.commitWidth(420));
  act(() => result.current.setCollapsed(true));
  expect(result.current).toMatchObject({ collapsed: true, width: 420 });
});
