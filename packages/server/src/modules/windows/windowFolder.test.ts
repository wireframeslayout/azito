import { describe, expect, it, vi } from 'vitest';
import { locateWindowFolder, windowProjectId, type WindowFolderDeps } from './windowFolder';
import type { Window } from './Window';

const win = (overrides: Partial<Window> = {}): Window => ({
  id: 3, projectId: 7, taskId: null, serverName: 'local', workingDirectory: '/work/feature', ...overrides,
} as Window);

function deps(options: { taskProjectId?: number; projectFolder?: string } = {}) {
  const resolve = vi.fn(async () => ({}));
  const instance = {
    taskRepo: { findById: () => options.taskProjectId === undefined ? undefined : { projectId: options.taskProjectId } },
    projectServerRepo: { find: () => options.projectFolder === undefined ? undefined : { workingDirectory: options.projectFolder } },
    locations: { resolve },
  } as unknown as WindowFolderDeps;
  return { instance, resolve };
}

describe('windowProjectId', () => {
  it("is the window's own, else its task's, else none", () => {
    expect(windowProjectId(deps({ taskProjectId: 9 }).instance, win())).toBe(7);
    expect(windowProjectId(deps({ taskProjectId: 9 }).instance, win({ projectId: null, taskId: 4 }))).toBe(9);
    expect(windowProjectId(deps().instance, win({ projectId: null, taskId: 4 }))).toBeNull();
    expect(windowProjectId(deps({ taskProjectId: 9 }).instance, win({ projectId: null }))).toBeNull();
  });
});

describe('locateWindowFolder', () => {
  it.each([
    ['the recorded working folder', '/work/feature', '/work/project', '/work/feature'],
    ['else the project folder of the server', null, '/work/project', '/work/project'],
    ['else nothing, for the policy to refuse', null, undefined, null],
  ])('asks for %s', async (_name, workingDirectory, projectFolder, requested) => {
    const { instance, resolve } = deps({ projectFolder });
    await locateWindowFolder(instance, win({ workingDirectory }), 7);
    expect(resolve).toHaveBeenCalledWith(7, 'local', requested);
  });
});
