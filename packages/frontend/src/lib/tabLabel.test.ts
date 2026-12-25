// @vitest-environment jsdom
import { beforeAll, describe, expect, it } from 'vitest';
import i18n from '../i18n';
import { resolveTabLabel } from './tabLabel';
import type { PersistedTab } from '../hooks/useTabPersistence';

beforeAll(async () => { await i18n.changeLanguage('ja'); });

const projects = [{ id: 1, name: 'P' }];
const label = (tab: Partial<PersistedTab>): string =>
  resolveTabLabel({ id: 'x', label: 'saved', ...tab } as PersistedTab, projects, i18n.getFixedT(null, 'workspace'));

describe('resolveTabLabel', () => {
  it('種類から名前を作れるタブは、保存された名前でなく今の言語で出す', () => {
    expect(label({ type: 'settings', projectId: 1 })).toBe('P の設定');
    expect(label({ type: 'project-tasks', projectId: 1 })).toBe('P のタスク');
    expect(label({ type: 'diff', diffData: { serverName: 's', path: '/r' } })).toBe('差分: HEAD');
    expect(label({ type: 'browser', browserData: { serverName: 's', pageId: 'p' } })).toBe('ブラウザ (s)');
  });

  it('プロジェクトが分からない間と、ほかの種類は保存された名前のまま', () => {
    expect(label({ type: 'settings', projectId: 2 })).toBe('saved');
    expect(label({ type: 'file' })).toBe('saved');
    expect(label({ type: 'task' })).toBe('saved');
  });
});
