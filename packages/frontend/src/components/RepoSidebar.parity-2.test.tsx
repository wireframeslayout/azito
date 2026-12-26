import { act, fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import RepoSidebar from './RepoSidebar';

const m = vi.hoisted(() => ({ api: vi.fn(), confirm: vi.fn() }));
vi.mock('../api/client', () => ({ api: m.api }));
vi.mock('react-i18next', async (importOriginal) => {
  const t = (key: string) => key;
  return { ...await importOriginal<typeof import('react-i18next')>(), useTranslation: () => ({ t }) };
});
vi.mock('../hooks/useToast', () => ({ useToast: () => ({ showToast: vi.fn() }) }));
vi.mock('../hooks/useConfirm', () => ({ useConfirm: () => m.confirm }));
vi.mock('./settings/RepositoryModals', () => ({
  AddRepositoryModal: ({ open, projectId, onAdded }: { open: boolean; projectId: number; onAdded: () => void }) =>
    (open ? <button onClick={onAdded}>register into {projectId}</button> : null),
}));

beforeEach(() => { vi.clearAllMocks(); m.api.mockResolvedValue({ ok: true }); });
const repos = [{ id: 5, url: 'https://git.invalid/a/b.git', name: 'b' }];
const view = (onRefresh = vi.fn(), onSelect = vi.fn()) => {
  render(<RepoSidebar projectId={3} repositories={repos} selectedRepoId={null} onSelectRepo={onSelect} onRefresh={onRefresh} />);
  return { onRefresh, onSelect };
};

it('P0769: 「＋」で登録のモーダルを開き、登録したら一覧を取り直して閉じる', () => {
  const { onRefresh } = view();
  expect(screen.queryByText('register into 3')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'repo.addRepository' }));
  fireEvent.click(screen.getByText('register into 3'));
  expect(onRefresh).toHaveBeenCalled();
  expect(screen.queryByText('register into 3')).toBeNull();
});

it('P0771: × は確認してから DELETE を送る（取り消せば送らない）', async () => {
  m.confirm.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
  const { onRefresh, onSelect } = view();
  await act(async () => { fireEvent.click(screen.getByTitle('common:actions.remove')); });
  expect(m.api).not.toHaveBeenCalled();
  await act(async () => { fireEvent.click(screen.getByTitle('common:actions.remove')); });
  expect(m.api).toHaveBeenCalledWith('/projects/3/repositories/5', { method: 'DELETE' });
  expect(onRefresh).toHaveBeenCalled();
  expect(onSelect).not.toHaveBeenCalled();
});
