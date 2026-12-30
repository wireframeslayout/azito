// @vitest-environment jsdom
import { act, render, renderHook, screen } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import i18n from '../i18n';
import DiffFileList from '../components/diff/DiffFileList';
import EditorStatusBar from '../components/editor/EditorStatusBar';
import IssueDetailPanel from '../components/IssueDetailPanel';
import { useTabPersistence } from '../hooks/useTabPersistence';

const api = vi.hoisted(() => vi.fn());
vi.mock('../api/client', async (importOriginal) => ({ ...(await importOriginal<object>()), api }));

beforeAll(async () => { await i18n.changeLanguage('ja'); });
afterEach(() => localStorage.clear());

describe('日本語の画面に英語を残さない', () => {
  it('差分のファイル一覧の「エディタで開く」', () => {
    const files = [
      { file: 'a.ts', status: 'M', additions: 1, deletions: 0 },
      { file: 'b.ts', status: 'D', additions: 0, deletions: 1 },
    ] as never;
    render(<DiffFileList files={files} activeFile={null} onFileClick={() => {}} onOpenFile={() => {}} />);
    expect(screen.getByRole('button', { name: 'a.ts をエディタで開く' })).toHaveAttribute('title', 'エディタで開く');
    expect(screen.getByRole('button', { name: '削除されたファイルは開けません' })).toBeInTheDocument();
  });

  it('エディタのステータスバー', () => {
    render(<EditorStatusBar vimModeDisplay="" line={3} col={5} vimEnabled={false} onVimToggle={() => {}} saveStatus="dirty" lineEnding="LF" />);
    const bar = screen.getByRole('status', { name: 'エディタの状態' });
    expect(bar).toHaveTextContent('● 未保存');
    expect(bar).toHaveTextContent('3 行 5 列');
    expect(screen.getByRole('button', { name: 'VIM' })).toHaveAttribute('title', 'Vim モードを有効にする');
  });

  it('Issue の読み込み失敗', async () => {
    api.mockRejectedValue(new Error('boom'));
    render(<IssueDetailPanel projectId={1} repoId={1} issueNumber={2} owner="o" repo="r" onImportAsTask={() => {}} />);
    expect(await screen.findByText('Issue を読み込めませんでした: boom')).toBeInTheDocument();
  });

  it('開いたタブの名前', async () => {
    const { result } = renderHook(() => useTabPersistence('lang-test'));
    await act(async () => { result.current.openSettings(1, 'P'); });
    expect(result.current.tabs.at(-1)?.label).toBe('P の設定');
    await act(async () => { result.current.openTaskForm({ mode: 'create', projectId: 1 }); });
    expect(result.current.tabs.at(-1)?.label).toBe('新しいタスク');
  });
});
