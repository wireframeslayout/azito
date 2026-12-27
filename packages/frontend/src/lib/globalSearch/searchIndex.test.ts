import { describe, expect, it } from 'vitest';
import { buildSearchIndex, searchIndex } from './searchIndex';
import type { ProjectListItem, Task } from '../../pages/workspace/types';

const projects: ProjectListItem[] = [{ id: 1, name: 'Alpha', windows: [{ id: 806, ownerType: 'project', projectId: 1, serverName: 'host', tmuxTarget: 'a:1', label: 'Editor', labelSource: 'user', isPrimary: true, windowType: 'terminal' }] }];
const tasks: Task[] = [{ id: 371, title: 'Fix Search', status: 'running', projectId: 1, unitId: null, priority: 0, sourceRef: 'GH-42', createdAt: '', updatedAt: '' }];

describe('global search index', () => {
  const index = buildSearchIndex(projects, tasks, {}, new Set(), {});
  it('matches normalized identifiers and AND terms across fields', () => {
    expect(searchIndex(index, 'Ｗ-８０６')[0]?.title).toBe('Editor');
    expect(searchIndex(index, 'w806')[0]?.title).toBe('Editor');
    expect(searchIndex(index, '371 alpha')[0]?.title).toBe('Fix Search');
    expect(searchIndex(index, 'GH-42')[0]?.title).toBe('Fix Search');
    expect(searchIndex(index, 'editor missing')).toHaveLength(0);
  });
  it('ranks exact matches before partial matches', () => {
    expect(searchIndex(index, 'editor')[0]?.kind).toBe('window');
  });
});

describe('search ordering', () => {
  it('deduplicates windows and puts running results before idle matches', () => {
    const duplicate = projects[0].windows![0];
    const withWindow = [{ ...tasks[0], windows: [duplicate] }];
    const index = buildSearchIndex(projects, withWindow, {}, new Set([806]), {});
    expect(index.filter(item => item.kind === 'window')).toHaveLength(1);
    // The project is named by the query; among the items that only belong to it, the running window leads.
    expect(searchIndex(index, 'alpha').map(item => item.kind)).toEqual(['project', 'window', 'task']);
  });
  it('treats a running task as active', () => {
    const index = buildSearchIndex(projects, tasks, {}, new Set(), {});
    expect(index.find(item => item.kind === 'task')?.active).toBe(true);
  });
  it('uses the resolved name after a rename', () => {
    const renamed = [{ ...projects[0], windows: [{ ...projects[0].windows![0], label: 'Renamed' }] }];
    const index = buildSearchIndex(renamed, tasks, {}, new Set(), {});
    expect(searchIndex(index, 'renamed')[0]?.kind).toBe('window');
    expect(searchIndex(index, 'editor')).toHaveLength(0);
  });
});

describe('own identifiers', () => {
  const window = projects[0].windows![0];
  const linked = [{ ...tasks[0], windows: [window] }];
  const index = buildSearchIndex([{ id: 1, name: 'Alpha', windows: [] }], linked, {}, new Set([806]), {});
  it('puts the task first for #number even when its window also matches', () => {
    expect(searchIndex(index, '#371')[0]?.kind).toBe('task');
    expect(searchIndex(index, '＃371')[0]?.kind).toBe('task');
  });
  it('puts the window first for W-number, ahead of a title quoting it', () => {
    const quoting = buildSearchIndex(projects, [{ ...tasks[0], title: 'W-806' }], {}, new Set(), {});
    expect(searchIndex(quoting, 'W-806')[0]?.kind).toBe('window');
    expect(searchIndex(quoting, 'w806')[0]?.kind).toBe('window');
  });
});

describe('what the query names goes first', () => {
  const window = { ...projects[0].windows![0], id: 371 };
  const linked = { ...projects[0].windows![0], id: 900 };
  const index = buildSearchIndex([{ id: 1, name: 'Alpha', windows: [window] }], [{ ...tasks[0], windows: [linked] }], {}, new Set([371, 900]), {});
  it('lists the task and then the window of a bare number, ahead of a window that only links to it', () => {
    expect(searchIndex(index, '371').slice(0, 3).map(item => [item.kind, item.id])).toEqual([['task', 371], ['window', 371], ['window', 900]]);
  });
  it('puts a project named by the query, or the start of it, above what belongs to it', () => {
    expect(searchIndex(index, 'alpha')[0]?.kind).toBe('project');
    expect(searchIndex(index, 'alp')[0]?.kind).toBe('project');
  });
});

describe('chats', () => {
  it('are found by their name, within their project', () => {
    const index = buildSearchIndex(projects, [], {}, new Set(), {}, [{ id: 5, number: 1025, projectId: 1, title: 'Fix the login', untitled: false, activity: 'idle' }, { id: 6, number: 1026, projectId: 99, title: 'login elsewhere', untitled: false, activity: 'idle' }]);
    expect(searchIndex(index, 'login').map(item => [item.kind, item.id])).toEqual([['chat', 5]]);
  });
  it.each(['W-1025', 'w1025', '1025', 'Ｗ－１０２５'])('are found first by their W-number (%s)', (query) => {
    const mentioningWindow = { ...projects[0].windows![0], id: 900, label: 'W-1025 w1025 1025 notes' };
    const competingProjects = [{ ...projects[0], windows: [mentioningWindow] }];
    const index = buildSearchIndex(competingProjects, [], {}, new Set([900]), {}, [
      { id: 5, number: 1025, projectId: 1, title: 'Fix the login', untitled: false, activity: 'idle' },
      { id: 8, number: 2000, projectId: 1, title: 'Following W-1025 w1025 1025', untitled: false, activity: 'running' },
    ]);
    const results = searchIndex(index, query);
    expect(results[0]).toMatchObject({ kind: 'chat', id: 5, number: 1025 });
    expect(results[0]?.identifiers).toEqual(['w-1025', 'w1025', '1025']);
    expect(results.map(item => `${item.kind}:${item.id}`)).toEqual(expect.arrayContaining(['chat:8', 'window:900']));
  });
  it('find an untitled conversation by the name the screen gives it', () => {
    const index = buildSearchIndex(projects, [], {}, new Set(), {}, [{ id: 7, number: 1025, projectId: 1, title: 'Chat W-1025', untitled: true, activity: 'idle' }]);
    expect(searchIndex(index, 'W-1025')).toEqual([expect.objectContaining({ kind: 'chat', id: 7, title: 'Chat W-1025', untitled: true })]);
  });
  it('put a task with the same number first', () => {
    const sameNumber = [{ ...tasks[0], id: 1025, title: 'Same number' }];
    const index = buildSearchIndex(projects, sameNumber, {}, new Set(), {}, [{ id: 5, number: 1025, projectId: 1, title: 'Fix the login', untitled: false, activity: 'idle' }]);
    expect(searchIndex(index, '1025').slice(0, 2).map(item => item.kind)).toEqual(['task', 'chat']);
  });
});
