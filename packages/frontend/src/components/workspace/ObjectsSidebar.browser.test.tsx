import { act, fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import ObjectsSidebar from './ObjectsSidebar';
import type { ContextMenuItem } from '../ContextMenu';

const mocks = vi.hoisted(() => ({ api: vi.fn(), toast: vi.fn() }));
vi.mock('../../api/client', () => ({ api: mocks.api }));
vi.mock('../../hooks/useToast', () => ({ useToast: () => ({ showToast: mocks.toast }) }));
vi.mock('../../hooks/useAgentDefinitions', () => ({ useAgentDefinitions: () => ({ agents: [], loading: false, error: null }) }));
vi.mock('../../hooks/useAgentActivity', () => ({ useAgentActivity: () => ({ windowIndicator: () => null, activityStatus: () => 'idle', findFinished: () => undefined }) }));
vi.mock('../../hooks/useTerminalTargetOpener', () => ({ useOpenTerminalTarget: () => vi.fn() }));
vi.mock('react-i18next', async (importOriginal) => {
  const t = (key: string, options?: { error?: string }) => (options?.error ? `${key} ${options.error}` : key);
  return { ...await importOriginal<typeof import('react-i18next')>(), useTranslation: () => ({ t, i18n: { language: 'ja' } }) };
});

beforeEach(() => { vi.clearAllMocks(); localStorage.clear(); });

it('says why a shared browser could not be closed from its context menu', async () => {
  mocks.api.mockResolvedValue({ error: 'agent_close_group_failed', message: 'agent is offline' });
  const refresh = vi.fn();
  let menu: ContextMenuItem[] = [];
  render(<ObjectsSidebar
    project={{ id: 1, name: 'p', windows: [] } as never} sessionData={{}} activeTabId={null} mobile={false} projectServers={[{ serverName: 'local' }]}
    connectPane={vi.fn()} showWindowContextMenu={vi.fn()} onOpenAddWindow={vi.fn()} onOpenQuickAdd={vi.fn()} agentDefsLoading={false} agentDefsError={null}
    onCloseMobileSidebar={vi.fn()} tasks={[]} browserGroups={{ local: [{ groupId: 'g', pageCount: 1, urls: [] } as never] }} browserErrors={{}}
    refreshBrowserGroups={refresh} browserGroupsLoaded browserCapableServerNames={['local']} tabs={[]} closeTab={vi.fn()} openBrowser={vi.fn()} openTask={vi.fn()}
    showContextMenu={(_e, items) => { menu = items; }} showContextMenuAt={vi.fn()} onCapturePanes={vi.fn()} onStopOperation={vi.fn()} />);
  fireEvent.contextMenu(screen.getByText('local · g'));
  await act(async () => { await menu.find((item) => item.label === 'objects.closeGroupAction')!.onClick(); });
  expect(mocks.toast.mock.calls).toEqual([['objects.browserCloseFailed agent is offline']]);
  expect(refresh).not.toHaveBeenCalled();
});
