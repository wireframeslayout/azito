// @vitest-environment jsdom
// What the container is handed: the buttons it draws act on exactly what is given to it here.
import { act, render } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import '../../../../i18n';
import type { TabData } from '../tabs/tabTypes';
import TerminalTab from './TerminalTab';

const state = vi.hoisted(() => ({ props: null as any, windows: [] as unknown[], status: 200, lookProjectId: undefined as number | null | undefined }));

vi.mock('../../../../hooks/useTerminalLook', () => ({
  ProjectTerminalLook: ({ projectId, children }: { projectId?: number; children: React.ReactNode }) => { state.lookProjectId = projectId; return children; },
}));
vi.mock('../../../TerminalContainer', () => ({ TerminalContainer: (props: unknown) => { state.props = props; return null; } }));
vi.mock('../../../../lib/fetchServerSessions', async (original) => ({
  ...await original<typeof import('../../../../lib/fetchServerSessions')>(),
  fetchSessionListing: async () => ({ sessions: [], unavailable: [] }),
}));
vi.mock('../../../../api/contractClient', () => ({ callApiWithStatus: async () => ({ status: state.status, body: { id: 1, name: 'P', windows: state.windows } }) }));
vi.mock('../../../../hooks/useWorkspaceCatalog', () => ({
  useWorkspaceCatalog: () => ({ allProjects: [{ id: 1, name: 'P', windows: state.windows }], allTasks: [], projectsLoaded: true, error: null, refresh: async () => {} }),
}));
vi.mock('../../../../hooks/useNotificationChannel', () => ({ useNotificationChannel: () => {} }));
vi.mock('../../../../hooks/useAuthSelf', () => ({ useAuthSelf: () => ({ loading: false }), useIsReadOnly: () => false }));
vi.mock('../../../../hooks/useToast', () => ({ useToast: () => ({ showToast: vi.fn() }) }));
vi.mock('../../../../hooks/useAgentActivity', () => ({ useAgentActivity: () => ({ entries: new Map() }) }));
vi.mock('../../../../hooks/useWorkspaceTargets', () => ({ useWorkspaceTargets: () => ({ onOpenTask: null }) }));

const row = (id: number) => ({ id, ownerType: 'project', projectId: 1, serverName: 'local', tmuxTarget: 'main:w', windowType: 'terminal', label: `n${id}` });
const replace = vi.fn();
const close = vi.fn();

async function mount(data: TabData['terminal']) {
  render(
    <div className="next-tab-panel">
      <TerminalTab data={data} isVisible open={vi.fn()} close={close} replace={replace}
        setData={vi.fn()} setTitle={vi.fn()} setDirty={vi.fn()} setWatched={vi.fn()} setHidesRow={vi.fn()} closeThrough={() => {}} />
    </div>,
  );
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
  return state.props;
}

beforeEach(() => {
  state.props = null;
  state.lookProjectId = undefined;
  state.status = 200;
  state.windows = [row(8), row(7)];
  replace.mockClear();
});

describe('a terminal tab', () => {
  it('wears the look of the project of its window', async () => {
    await mount({ serverName: 'local', pane: 1, windowId: 7 });
    expect(state.lookProjectId).toBe(1);
  });

  it('keeps the screen colors for a window with no row, though its tab names a project', async () => {
    await mount({ serverName: 'local', pane: 1, windowId: 99, projectId: 1 });
    expect(state.lookProjectId).toBeUndefined();
  });

  it('hands on no window but its own, also with another of the same name', async () => {
    const props = await mount({ serverName: 'local', pane: 1, windowId: 7 });
    expect(props.project.windows.map((w: { id: number }) => w.id)).toEqual([7]);
    expect(props.registeredWindow).toMatchObject({ id: 7 });
  });

  it('hands on no window for one that has no row any more', async () => {
    state.windows = [row(8)];
    const props = await mount({ serverName: 'local', pane: 1, windowId: 7 });
    expect(props.project?.windows ?? []).toEqual([]);
  });

  it('still knows its window when the project cannot be read', async () => {
    state.status = 500;
    const props = await mount({ serverName: 'local', pane: 1, windowId: 7 });
    expect(props.project.windows.map((w: { id: number }) => w.id)).toEqual([7]);
  });

  it('puts another tab in its place for another pane or window, and stays for the same one', async () => {
    const props = await mount({ serverName: 'local', pane: 2, windowId: 7, projectId: 1 });
    props.onRetargetPane(2);
    props.onRetargetTab('local', 7, [{ name: 'main', windows: [{ windowId: 7, panes: [{ ordinal: 1 }, { ordinal: 2 }] }] }]);
    expect(replace).not.toHaveBeenCalled();
    props.onRetargetPane(1);
    expect(replace).toHaveBeenCalledWith('terminal', { serverName: 'local', pane: 1, windowId: 7, projectId: 1 });
  });
});
