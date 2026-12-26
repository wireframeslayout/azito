import { fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { WindowStatusDropdown } from './WindowStatusDropdown';

vi.mock('../hooks/useServerStatuses', () => ({ useServerStatuses: () => ({ statuses: {} }) }));
vi.mock('../hooks/useToast', () => ({ useToast: () => ({ showToast: vi.fn() }) }));
vi.mock('../api/client', () => ({ api: vi.fn() }));
vi.mock('../hooks/useAgentDefinitions', () => ({ useAgentDefinitions: () => ({ agents: [] }) }));
vi.mock('react-i18next', async (importOriginal) => {
  const t = (key: string) => key;
  return { ...await importOriginal<typeof import('react-i18next')>(), useTranslation: () => ({ t }) };
});

it('P0047: ウィンドウの状態のドロップダウンから、結びついたタスクを開く', () => {
  const onOpenTask = vi.fn();
  const win = { id: 1, ownerType: 'task', taskId: 3, serverName: 'local', tmuxTarget: 'main:1', windowType: 'agent', workerType: 'claude' };
  render(<WindowStatusDropdown serverName="local" target="main:1" project={{ id: 1, name: 'P', windows: [win] } as never}
    allTasks={[{ id: 3, title: 'the task', status: 'review', windows: [] } as never]} onOpenTask={onOpenTask} />);
  fireEvent.click(screen.getByRole('button', { expanded: false }));
  fireEvent.click(screen.getByText(/the task|#3/));
  expect(onOpenTask.mock.calls[0]?.[0]).toBe(3);
});
