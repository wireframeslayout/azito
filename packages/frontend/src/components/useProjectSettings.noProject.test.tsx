// @vitest-environment jsdom
import { cleanup, renderHook, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import '../i18n';
import { useProjectSettings } from './ProjectSettings';

const asked = vi.hoisted(() => [] as string[]);
vi.mock('../api/client', () => ({
  api: vi.fn(async (path: string) => {
    asked.push(path);
    return path.startsWith('/projects/') ? { error: 'Project not found' } : [];
  }),
}));
vi.mock('../hooks/useToast', () => ({ useToast: () => ({ showToast: () => {} }) }));
vi.mock('../hooks/useConfirm', () => ({ useConfirm: () => async () => false }));

afterEach(() => { cleanup(); asked.length = 0; });

const open = (projectId: number | null) => renderHook(() => useProjectSettings(projectId, [], () => {}), { wrapper: MemoryRouter });

describe('useProjectSettings without a project', () => {
  it('asks nothing about a project on a page that has none', async () => {
    open(null);
    await waitFor(() => expect(asked).toContain('/servers'));
    expect(asked.filter((path) => path.startsWith('/projects'))).toEqual([]);
  });

  it('asks nothing further about a project the hub does not have', async () => {
    const view = open(7);
    await waitFor(() => expect(asked).toContain('/projects/7'));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(view.result.current.project).toBeNull();
    expect(asked.filter((path) => path.startsWith('/projects'))).toEqual(['/projects/7']);
  });
});
