import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import OverviewSection from './OverviewSection';

const mocks = vi.hoisted(() => ({ callApiWithStatus: vi.fn(), refreshServerList: vi.fn() }));
vi.mock('../../../api/contractClient', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../../api/contractClient')>(),
  callApiWithStatus: mocks.callApiWithStatus,
}));
vi.mock('../../../hooks/useServerStatuses', () => ({ useServerStatuses: () => ({ refresh: mocks.refreshServerList }) }));
vi.mock('../../../hooks/useIsolationDoctor', () => ({ useIsolationDoctor: () => ({ running: false, runDoctor: vi.fn() }) }));
vi.mock('react-i18next', async (importOriginal) => {
  const t = (key: string, options?: Record<string, unknown>) =>
    options ? `${key} ${Object.entries(options).map(([k, v]) => `${k}=${v}`).join(' ')}` : key;
  return { ...await importOriginal<typeof import('react-i18next')>(), useTranslation: () => ({ t }) };
});

beforeEach(() => {
  mocks.callApiWithStatus.mockReset();
  mocks.refreshServerList.mockReset().mockResolvedValue([]);
});

function overviewProps(maxChats: number | null, refresh: () => void) {
  return {
    server: {
      name: 'box', type: 'agent', host: '100.64.0.7', agentPort: 3002, hasAgentToken: true,
      defaultMux: 'tmux', muxRuntime: 'system', maxChats,
    } as never,
    status: { status: 'online' } as never,
    installStatus: null,
    sessions: [],
    isolationReport: null,
    isolationReportUnavailable: false,
    isolationCleanupReport: null,
    isolationCleanupReportUnavailable: false,
    muxDriverStatus: 'ok' as const,
    refresh,
    onEdit: vi.fn(),
  };
}

it('reads only the server list again after saving the limit, so the field and its Saved message stay', async () => {
  mocks.callApiWithStatus.mockResolvedValue({ status: 200, body: { ok: true } });
  const refreshDetail = vi.fn();
  const { rerender } = render(<OverviewSection {...overviewProps(8, refreshDetail)} />);

  fireEvent.click(screen.getByRole('button', { name: 'overview.maxChatsEdit' }));
  fireEvent.change(screen.getByLabelText('overview.maxChatsLabel'), { target: { value: '3' } });
  fireEvent.click(screen.getByRole('button', { name: 'common:actions.save' }));

  await waitFor(() => expect(mocks.refreshServerList).toHaveBeenCalledTimes(1));
  expect(refreshDetail).not.toHaveBeenCalled();
  expect(screen.getByText('overview.maxChatsSaved')).toBeInTheDocument();

  // The refreshed list brings the new value: the same field shows it and keeps saying it was saved.
  rerender(<OverviewSection {...overviewProps(3, refreshDetail)} />);
  expect(screen.getByText('3')).toBeInTheDocument();
  expect(screen.getByText('overview.maxChatsSaved')).toBeInTheDocument();
});
