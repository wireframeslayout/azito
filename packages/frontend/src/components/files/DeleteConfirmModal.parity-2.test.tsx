import { fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import DeleteConfirmModal from './DeleteConfirmModal';
import { HotkeyProvider } from '../../hooks/useHotkeys';

vi.mock('react-i18next', async (importOriginal) => {
  const t = (key: string) => key;
  return { ...await importOriginal<typeof import('react-i18next')>(), useTranslation: () => ({ t }) };
});

it.each([
  ['file', 'explorer.deleteFileTitle', 'explorer.deleteConfirmFile'],
  ['directory', 'explorer.deleteFolderTitle', 'explorer.deleteConfirmFolder'],
] as const)('P0373: 削除の前に対象のパスとサーバー名を出して確認する（%s）', (type, title, message) => {
  window.matchMedia = ((query: string) => ({ matches: false, media: query, addEventListener: vi.fn(), removeEventListener: vi.fn() })) as unknown as typeof window.matchMedia;
  const onConfirm = vi.fn();
  render(<HotkeyProvider><DeleteConfirmModal target={{ path: '/srv/work/notes', type }} contextLabel="build-box" onConfirm={onConfirm} onClose={vi.fn()} /></HotkeyProvider>);
  for (const text of [title, message, '/srv/work/notes', 'build-box']) expect(screen.getByText(text)).toBeInTheDocument();
  expect(onConfirm).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'explorer.delete' }));
  expect(onConfirm).toHaveBeenCalled();
});
