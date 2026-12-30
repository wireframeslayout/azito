import { renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { PersistedTab } from './useTabPersistence';
import { useRestoredTaskTabTitles } from './useRestoredTaskTabTitles';

const tab = (id: number, label: string): PersistedTab => ({ id: `task:${id}`, type: 'task', entityId: id, label });

describe('useRestoredTaskTabTitles', () => {
  it('names only the tabs that are named by their number', () => {
    const rename = vi.fn();
    renderHook(() => useRestoredTaskTabTitles([tab(1, '#1'), tab(2, 'as opened'), tab(3, '#3')], [{ id: 1, title: 'one' }, { id: 2, title: 'two' }], rename));
    expect(rename.mock.calls).toEqual([['task:1', 'one']]);
  });
});
