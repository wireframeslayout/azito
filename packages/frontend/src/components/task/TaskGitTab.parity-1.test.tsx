import { act, fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import TaskGitTab from './TaskGitTab';

const mocks = vi.hoisted(() => ({ api: vi.fn() }));
vi.mock('../../api/client', () => ({ api: mocks.api }));
vi.mock('../../hooks/useToast', () => ({ useToast: () => ({ showToast: vi.fn() }) }));
vi.mock('../IssueImportModal', () => ({ default: () => null }));
vi.mock('react-i18next', async (importOriginal) => {
  const t = (key: string) => key;
  return { ...await importOriginal<typeof import('react-i18next')>(), useTranslation: () => ({ t }) };
});

const TASK = {
  id: 4, title: 't', source: 'github', sourceRef: 'o/r#12', baseBranch: 'main', worktreeBranch: 'task/4', worktreePath: '/wt/4',
  prUrl: 'https://github.com/o/r/pull/3', changedFiles: JSON.stringify([{ status: 'M', file: 'src/a.ts' }]),
};

beforeEach(() => {
  window.matchMedia = ((query: string) => ({ matches: false, media: query, addEventListener: vi.fn(), removeEventListener: vi.fn() })) as unknown as typeof window.matchMedia;
  mocks.api.mockReset().mockImplementation(async (path: string) => (path === '/projects/1'
    ? { repositories: [{ id: 1, provider: 'github', owner: 'o', repoName: 'r', url: 'https://github.com/o/r' }] }
    : [{ name: 'B_KEY' }, { name: 'A_KEY' }]));
});

async function open(task: Record<string, unknown> = TASK) {
  const diff = vi.fn();
  await act(async () => { render(<TaskGitTab task={task as never} projectId={1} onRefresh={vi.fn()} onSwitchToDiff={diff} />); });
  return diff;
}

describe('タスクの Git 欄', () => {
  it('P0532: 次の起動で渡すシークレットの名前を出す', async () => {
    await open();
    expect(mocks.api).toHaveBeenCalledWith('/projects/1/secrets');
    for (const name of ['A_KEY', 'B_KEY']) expect(screen.getByText(name, { exact: false })).toBeInTheDocument();
  });

  it('P0533: 紐づくイシューの番号を出し、押すと GitHub を開くリンクにする', async () => {
    await open();
    const link = screen.getByRole('link', { name: /o\/r#12/ });
    expect(link).toHaveAttribute('href', 'https://github.com/o/r/issues/12');
    expect(link).toHaveAttribute('target', '_blank');
  });

  it('P0535: ベース → 作業ブランチ、ワークツリーの場所、PR へのリンクを出す', async () => {
    await open();
    for (const text of ['main', 'task/4', '/wt/4']) expect(screen.getByText(text)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /git\.viewPr/ })).toHaveAttribute('href', TASK.prUrl);
  });

  it('P0536: 変更ファイルを押すと差分を開き、「すべて表示」もある', async () => {
    const diff = await open();
    fireEvent.click(screen.getByText('src/a.ts'));
    expect(diff).toHaveBeenLastCalledWith('src/a.ts');
    fireEvent.click(screen.getByRole('button', { name: 'git.viewAll' }));
    expect(diff).toHaveBeenLastCalledWith();
  });

  it('P0537: Git の情報が何も無いときはその旨を出す', async () => {
    mocks.api.mockImplementation(async (path: string) => (path === '/projects/1' ? { repositories: [] } : []));
    await open({ id: 4, title: 't' });
    expect(screen.getByText('git.noGitInfo')).toBeInTheDocument();
  });
});
