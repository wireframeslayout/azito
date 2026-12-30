// @vitest-environment jsdom
// The real creation of the quick add: what is looked at is where it asks for the window to be made.
import { act, fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import '../../../../i18n';
import { HotkeyProvider } from '../../../../hooks/useHotkeys';
import type { ThreadDetail } from '../../../threads/threadTypes';
import NewTerminal from './NewTerminal';

const state = vi.hoisted(() => ({
  created: [] as { path: string; body: any }[],
  registered: [] as { path: string; body: any }[],
  keys: [] as { path: string; body: any }[],
  /** Projects whose servers are not answered until called. */
  held: new Map<string, () => void>(),
  answer: null as null | (() => void),
  refuseRegistration: false,
  refuseCreation: false,
}));

const servers: Record<string, { serverName: string; workingDirectory: string }[]> = {
  '1': [{ serverName: 'alpha', workingDirectory: '/work/one' }],
  '2': [{ serverName: 'beta', workingDirectory: '/work/two' }],
};

vi.mock('../../../../api/client', () => ({
  api: async (path: string, options: { body: string }) => { state.keys.push({ path, body: JSON.parse(options.body) }); return {}; },
  apiWithStatus: async (path: string, options: { body: string }) => {
    const body = JSON.parse(options.body);
    if (path.includes('send-keys')) state.keys.push({ path, body });
    else {
      state.created.push({ path, body });
      if (state.refuseCreation) return { status: 400, body: { error: 'That folder cannot be opened' } };
      if (state.answer === null) await new Promise<void>((resolve) => { state.answer = resolve; });
    }
    return { status: 200, body: { windowName: 'w', target: 'p:w', ref: '{"kind":"tmux","workspace":"p","window":"w"}' } };
  },
}));
vi.mock('../../../../api/contractClient', () => {
  const projectServers = async (id: string) => {
    if (state.held.has(id)) await new Promise<void>((resolve) => state.held.set(id, resolve));
    return { status: 200, body: servers[id] };
  };
  return {
    callApiAt: async () => [],
    callApiWithStatus: async (_route: string, args: { params: { id: string } }) => ({ status: 200, body: { id: Number(args.params.id), name: 'P', slug: `p${args.params.id}`, windows: [] } }),
    callApiWithStatusAt: async (route: string, path: string, options?: { body: unknown }) => {
      if (route === 'GET /api/projects/:id/servers') return projectServers(path.split('/')[2]);
      state.registered.push({ path, body: options!.body });
      return state.refuseRegistration ? { status: 500, body: { error: 'no' } } : { status: 201, body: { ok: true, id: 31 } };
    },
  };
});
vi.mock('../../../../lib/fetchServerSessions', () => ({ fetchSessionsForServers: async () => ({ data: {}, offline: [] }) }));
vi.mock('../../../../hooks/useServerStatuses', () => ({
  useServerStatuses: () => ({ servers: [{ name: 'alpha', defaultMux: 'tmux' }, { name: 'beta', defaultMux: 'tmux' }], statuses: {} }),
}));
vi.mock('../../../../hooks/useWorkspaceCatalog', () => ({
  useWorkspaceCatalog: () => ({ allProjects: [{ id: 1, name: 'One' }, { id: 2, name: 'Two' }], allTasks: [], projectsLoaded: true, error: null, refresh: async () => {} }),
}));
vi.mock('../../../../hooks/useChatSessions', () => ({ useChatSessions: () => [], useChatSessionsRead: () => true }));
vi.mock('../../../../hooks/useAgentDefinitions', () => ({ useAgentDefinitions: () => ({ agents: [], loading: false, error: null }) }));
vi.mock('../../../../hooks/useMuxKindAvailability', () => ({ useMuxKindAvailability: () => ({}) }));
vi.mock('../../../../lib/muxKindChoice', () => ({ muxKindSelectModel: () => null, muxCreateFailureText: () => null }));
vi.mock('../../../../hooks/useMisaoInstallOffer', () => ({ useMisaoInstallOffer: () => (_server: string, run: () => unknown) => run() }));
vi.mock('../../../../hooks/useToast', () => ({ useToast: () => ({ showToast: vi.fn() }) }));
const confirm = vi.fn(async () => true);
vi.mock('../../../../hooks/useConfirm', () => ({ useConfirm: () => confirm }));
vi.mock('../../../DirectoryInput', () => ({ default: ({ value, serverName }: { value: string; serverName: string }) => <output>{`${serverName}:${value}`}</output> }));
vi.mock('../../../files/RootSwitcher', () => ({ RootSwitcher: () => null }));

const open = vi.fn();
const onClose = vi.fn();
const thread = { id: 612, projectId: null, mainSessionId: null, conversationList: [], subthreads: [] } as unknown as ThreadDetail;
const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
const create = () => screen.getByRole('button', { name: /Create|Adding/ });
const choose = async (project: string) => {
  await act(async () => { fireEvent.change(screen.getByRole('combobox', { name: 'Project' }), { target: { value: project } }); });
  await settle();
};
const submit = async () => { await act(async () => { fireEvent.click(create()); }); await settle(); };
const finish = async () => { await act(async () => { state.answer!(); await new Promise((resolve) => setTimeout(resolve, 650)); }); };

beforeEach(async () => {
  Object.assign(state, { created: [], registered: [], keys: [], held: new Map(), answer: null, refuseRegistration: false, refuseCreation: false });
  open.mockClear();
  onClose.mockClear();
  confirm.mockClear();
  render(<HotkeyProvider><NewTerminal thread={thread} open={open} place="right" onClose={onClose} /></HotkeyProvider>);
  await settle();
});

describe('a new terminal from "+"', () => {
  it('cannot be made before a place is chosen, and is made of the chosen project in its folder', async () => {
    expect(create()).toBeDisabled();
    await choose('1');
    await submit();
    await finish();
    expect(state.created).toMatchObject([{ path: '/servers/alpha/mux/workspaces', body: { name: 'p1' } }]);
    expect(state.registered).toMatchObject([{ path: '/projects/1/windows', body: { server_name: 'alpha' } }]);
    expect(state.created[0].body.cwd).toBe('/work/one');
    expect(state.keys).toEqual([]);
    expect(open).toHaveBeenCalledWith('terminal', { serverName: 'alpha', windowId: 31, pane: 1, projectId: 1 }, null, 'right');
  });

  it('is not made where it was before while the newly chosen project is still being read', async () => {
    await choose('1');
    state.held.set('2', () => {});
    await choose('2');
    expect(create()).toBeDisabled();
    await submit();
    expect(state.created).toEqual([]);
    await act(async () => { state.held.get('2')!(); });
    await settle();
    await submit();
    await finish();
    expect(state.created).toMatchObject([{ path: '/servers/beta/mux/workspaces', body: { name: 'p2' } }]);
    expect(state.created[0].body.cwd).toBe('/work/two');
  });

  it('is made once however often it is pressed', async () => {
    await choose('1');
    await submit();
    await submit();
    await finish();
    expect(state.created).toHaveLength(1);
  });

  it('says in the dialog why no window was made, and stays open', async () => {
    state.refuseCreation = true;
    await choose('1');
    await submit();
    expect(screen.getByRole('alert')).toHaveTextContent('That folder cannot be opened');
    expect(state.registered).toEqual([]);
    expect(onClose).not.toHaveBeenCalled();
  });

  it('says what did and did not happen when registering fails, and makes no second window', async () => {
    state.refuseRegistration = true;
    await choose('1');
    await submit();
    await finish();
    expect(state.created).toHaveLength(1);
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(open).not.toHaveBeenCalled();
    expect(onClose).toHaveBeenCalled();
  });

  it('keeps the window and takes no screen when the dialog was put away meanwhile', async () => {
    await choose('1');
    await submit();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Cancel' })); });
    await finish();
    expect(state.registered).toHaveLength(1);
    expect(open).not.toHaveBeenCalled();
  });
});
