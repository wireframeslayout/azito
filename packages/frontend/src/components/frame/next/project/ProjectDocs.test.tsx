// @vitest-environment jsdom
// The wiki, workflows and skills of the tab of a project.
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { useState } from 'react';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import i18n from 'i18next';
import '../../../../i18n';
import { ConfirmProvider } from '../../../../hooks/useConfirm';
import { HotkeyProvider } from '../../../../hooks/useHotkeys';
import { watchClosables, type Closable } from '../../../../lib/closeOnBack';
import { ToastProvider } from '../../../../hooks/useToast';
import type { TabData } from '../tabs/tabTypes';
import ProjectTab from './ProjectTab';

const mocks = vi.hoisted(() => ({ call: vi.fn(), newThread: vi.fn(), readOnly: false }));

vi.mock('../../../../api/contractClient', () => ({ callApiWithStatus: mocks.call }));
vi.mock('../../../../hooks/useAuthSelf', () => ({ useAuthSelf: () => ({ loading: false }), useIsReadOnly: () => mocks.readOnly }));
vi.mock('../../../../hooks/useWorkspaceCatalog', () => ({
  useWorkspaceCatalog: () => ({ allProjects: [{ id: 1, name: 'alpha' }], projectsLoaded: true }),
}));
vi.mock('../useOpenNewThread', () => ({ useOpenNewThread: () => mocks.newThread }));
vi.mock('../../../threads/ThreadTree', () => ({ default: () => <p>the threads</p> }));
vi.mock('../../../editor/CodeEditorView', () => ({
  default: ({ value, onChange }: { value: string; onChange: (next: string) => void }) => <textarea aria-label="editor" value={value} onChange={(e) => onChange(e.target.value)} />,
}));

const PAGE = { scope: { type: 'project', projectId: 1 }, pageId: 'ports', title: 'Ports', kind: 'fact', reviewedOn: '2026-12-01', locked: false, unreviewedAutoUpdate: false, version: 'v1' };
const agent = (id: string, extra: object = {}) => ({ id, label: `Step ${id}`, kind: 'agent', after: [], confirm: false, skill: 'plan', writes: false, conversation: 'run', ...extra });
const definition = (name: string, extra: object = {}) => ({
  workflow: {
    name, label: `Flow ${name}`, standalone: true,
    steps: [agent('a', { profiles: ['gone-profile'] }), agent('b', { after: ['a'], skill: 'no-such-skill', writes: true, onFail: 'a', maxRetries: 2 })],
    ...extra,
  },
  layer: 'global', overrides: ['builtin'], version: 'v', source: `/data/workflows/${name}.toml`,
});
const skill = (name: string) => ({ name, description: `About ${name}`, tags: ['planning'], isDefault: false, layer: 'builtin', overridesBuiltin: false, dir: '/s', hasScripts: false, hasReferences: false });

let workflows: ReturnType<typeof definition>[];
let asked: string[];

function answer(key: string, input?: { params?: { name?: string }; query?: { status?: string } }): { status: number; body: unknown } {
  asked.push(key);
  const ok = (body: unknown) => ({ status: 200, body });
  if (key === 'GET /api/workflows') return ok({ workflows, problems: [{ name: 'broken', layer: 'project', reason: 'broken.toml: no steps' }] });
  if (key === 'GET /api/workflows/:name') {
    const found = workflows.find((one) => one.workflow.name === input!.params!.name);
    return found ? ok({ workflow: found, raw: 'name = "x"' }) : { status: 404, body: { error: 'Workflow not found' } };
  }
  if (key === 'GET /api/sidekicks') return ok([skill('plan')]);
  if (key === 'GET /api/sidekicks/:name') return ok({ ...skill('plan'), body: 'The body of the skill' });
  if (key === 'GET /api/execution-profiles') return ok([{ name: 'kept', extraArgs: ['--token=SECRET'] }]);
  if (key === 'GET /api/wiki/status') return ok({ available: true });
  if (key === 'GET /api/projects') return ok([{ id: 1, name: 'alpha' }]);
  if (key === 'GET /api/wiki/pages') return ok([PAGE]);
  if (key === 'GET /api/wiki/pages/:pageId') {
    return ok({ ...PAGE, source: 'docs', body: 'old\n', unreviewedChanges: [], autoApplyBlocked: false, changesSinceSeen: [] });
  }
  if (key.startsWith('GET /api/wiki/')) return ok([]);
  throw new Error(`unexpected request ${key}`);
}

let data: TabData['project'];
let path: string;
const dirty = vi.fn();

function Tab({ initial, isVisible }: { initial: TabData['project']; isVisible: boolean }) {
  const [value, setValue] = useState(initial);
  data = value;
  path = useLocation().pathname;
  return (
    <ProjectTab data={value} isVisible={isVisible} open={vi.fn()} setData={(next) => setValue((current) => ({ ...current, ...next }))}
      setDirty={dirty} close={() => {}} replace={vi.fn()} setTitle={() => {}} setWatched={() => {}} setHidesRow={() => {}} closeThrough={() => {}} />
  );
}

async function mount(initial: TabData['project']) {
  const tree = (isVisible: boolean) => (
    <MemoryRouter><HotkeyProvider><ToastProvider><ConfirmProvider><Tab initial={initial} isVisible={isVisible} /></ConfirmProvider></ToastProvider></HotkeyProvider></MemoryRouter>
  );
  const view = render(tree(true));
  await act(async () => {});
  return { see: async (isVisible: boolean) => { await act(async () => { view.rerender(tree(isVisible)); }); } };
}

const click = (element: HTMLElement) => act(async () => { fireEvent.click(element); });
const section = (name: string) => click(screen.getByRole('tab', { name }));
const row = (name: string) => screen.getByText(name, { selector: '.list-row *' }).closest('button')!;

beforeEach(async () => {
  await i18n.changeLanguage('en');
  Object.assign(window, { matchMedia: () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }) });
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  localStorage.clear();
  mocks.readOnly = false;
  mocks.newThread.mockReset();
  dirty.mockReset();
  workflows = [definition('alpha'), definition('beta')];
  asked = [];
  mocks.call.mockReset().mockImplementation(async (key: string, input?: never) => answer(key, input));
});

describe('a device that may only read', () => {
  it.each(['wiki', 'workflows', 'skills'] as const)('asks for nothing in %s', async (name) => {
    mocks.readOnly = true;
    await mount({ projectId: 1, section: name });
    expect(asked).toEqual([]);
  });
});

describe('the workflows', () => {
  it('lists the definitions and the broken ones, and shows the steps of the chosen one without what a profile holds', async () => {
    await mount({ projectId: 1, section: 'workflows' });
    expect(screen.getByText('broken.toml: no steps')).toBeInTheDocument();
    await click(row('Flow alpha'));
    expect(data.workflows).toEqual({ name: 'alpha' });
    // The one that is used of a name defined twice says what it stands over.
    expect(within(screen.getByRole('article')).getByText('Overrides Built-in')).toBeInTheDocument();
    const steps = screen.getByRole('list', { name: 'Steps' });
    expect(within(steps).getAllByText('Not found')).toHaveLength(2);
    expect(within(steps).getByText('On failure, back to “Step a” (up to 2 times)')).toBeInTheDocument();
    expect(screen.getByText('/data/workflows/alpha.toml')).toBeInTheDocument();
    expect(document.body.textContent).not.toContain('SECRET');

    await click(screen.getByRole('button', { name: 'Start with this workflow' }));
    expect(mocks.newThread).toHaveBeenCalledWith({ projectId: 1 });
    await click(within(steps).getByRole('button', { name: 'Open execution profiles' }));
    expect(path).toBe('/settings/execution-profiles');
  });

  it('marks a definition that other workflows run and starts nothing from it, and says what a threads step runs', async () => {
    workflows = [definition('part', {
      standalone: false,
      steps: [{ id: 'items', label: 'Items', kind: 'threads', after: [], confirm: false, writes: true, workflow: 'dev-standard' }],
    })];
    await mount({ projectId: 1, section: 'workflows' });
    expect(screen.getByText('Used by other workflows')).toBeInTheDocument();
    await click(row('Flow part'));
    const steps = screen.getByRole('list', { name: 'Steps' });
    expect(within(steps).getByText('Sub-threads')).toBeInTheDocument();
    expect(within(steps).getByText('Runs “dev-standard” for each sub-thread')).toBeInTheDocument();
    expect(within(steps).queryByText('The execution profile is chosen at the start')).toBeNull();
    expect(screen.getByText('Other workflows use this one; it cannot be started by itself.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Start with this workflow' })).toBeNull();
  });

  it('says that a chosen definition is gone, with the way back', async () => {
    await mount({ projectId: 1, section: 'workflows', workflows: { name: 'removed' } });
    expect(screen.getByText('This workflow was not found')).toBeInTheDocument();
    await click(screen.getByRole('button', { name: 'Back to the list' }));
    expect(data.workflows).toEqual({});
  });

  it('gives the keyboard to the first row where the one that was gone has none', async () => {
    await mount({ projectId: 1, section: 'workflows', workflows: { name: 'removed' } });
    await click(screen.getByRole('button', { name: 'Back to the list' }));
    expect(row('Flow alpha')).toHaveFocus();
  });

  it('starts nothing from the tab of all projects', async () => {
    await mount({ section: 'workflows', workflows: { name: 'alpha' } });
    expect(screen.queryByRole('button', { name: 'Start with this workflow' })).not.toBeInTheDocument();
  });

  it('is read again only when seen again, and a press is not taken by the row that came under it', async () => {
    const view = await mount({ projectId: 1, section: 'workflows' });
    const reads = () => asked.filter((key) => key === 'GET /api/workflows').length;
    await view.see(false);
    expect(reads()).toBe(1);
    const pressed = row('Flow beta');
    fireEvent.pointerDown(pressed);
    workflows = [definition('aaa'), ...workflows];
    await view.see(true);
    expect(reads()).toBe(2);
    await click(row('Flow alpha'));
    expect(data.workflows?.name).toBe('beta');
  });
});

describe('the skills', () => {
  it('shows the body of the chosen one and where it is used', async () => {
    await mount({ projectId: 1, section: 'skills' });
    await click(row('plan'));
    expect(screen.getByText('The body of the skill')).toBeInTheDocument();
    expect(screen.getAllByText('Step a')).toHaveLength(2);
    expect(screen.getByText('Definitions that cannot be used are not counted.')).toBeInTheDocument();
    await click(screen.getByRole('button', { name: 'Edit' }));
    expect(path).toBe('/sidekicks/plan/edit');
  });
});

describe('the wiki', () => {
  it('starts with the scope of the project, or of the whole for all', async () => {
    await mount({ projectId: 1, section: 'wiki' });
    expect(screen.getByRole('combobox', { name: 'Scope' })).toHaveValue('1');
    expect(screen.queryByRole('tab', { name: 'Settings', selected: false })).toBeInTheDocument();
    await click(screen.getByRole('button', { name: 'Wiki settings' }));
    expect(path).toBe('/settings/wiki');
  });

  it('keeps what is written while another section is looked at, and marks the tab', async () => {
    await mount({ projectId: 1, section: 'wiki' });
    await click(screen.getByText('Ports'));
    expect(data.wiki?.page).toEqual({ projectId: 1, pageId: 'ports' });
    expect(JSON.stringify(data)).not.toContain('Ports');
    await click(screen.getByRole('button', { name: 'Edit' }));
    const editor = await screen.findByRole('textbox', { name: 'editor' });
    fireEvent.change(editor, { target: { value: 'written' } });
    expect(dirty).toHaveBeenLastCalledWith(true, ['Wiki']);
    await section('Threads');
    await section('Wiki');
    expect(screen.getByRole('textbox', { name: 'editor' })).toHaveValue('written');
  });

  it('lets "back" leave the editor and then the page, but not what has been written, which also stays when seen again', async () => {
    const open = new Set<Closable>();
    const stop = watchClosables({ opened: (item) => open.add(item), closed: (item) => open.delete(item) });
    const back = () => act(async () => { [...open].at(-1)!.close(); });
    const view = await mount({ projectId: 1, section: 'wiki' });
    await click(screen.getByRole('button', { name: 'New page' }));
    await back();
    expect(screen.queryByRole('textbox', { name: 'editor' })).not.toBeInTheDocument();
    await click(screen.getByText('Ports'));
    await click(screen.getByRole('button', { name: 'Edit' }));
    fireEvent.change(await screen.findByRole('textbox', { name: 'editor' }), { target: { value: 'written' } });
    await back();
    // The question, which "back" takes back.
    await back();
    await view.see(false);
    await view.see(true);
    expect(screen.getByRole('textbox', { name: 'editor' })).toHaveValue('written');
    expect(data.wiki?.page).toEqual({ projectId: 1, pageId: 'ports' });
    stop();
  });

  it('shows every scope when the kept one is of a project that is gone', async () => {
    await mount({ projectId: 1, section: 'wiki', wiki: { scope: '9' } });
    expect(screen.getByRole('combobox', { name: 'Scope' })).toHaveValue('all');
    expect(screen.getByText('Ports')).toBeInTheDocument();
  });

  it('keeps what is written when a reading that had begun fails later, and says so', async () => {
    const view = await mount({ projectId: 1, section: 'wiki', wiki: { page: { projectId: 1, pageId: 'ports' } } });
    let fail!: (error: Error) => void;
    const answered = mocks.call.getMockImplementation()!;
    mocks.call.mockImplementation((key: string, input?: unknown) => (key === 'GET /api/wiki/history' && input === undefined
      ? new Promise((_resolve, reject) => { fail = reject; })
      : answered(key, input)));
    await view.see(false);
    await view.see(true);
    await click(screen.getByRole('button', { name: 'Edit' }));
    fireEvent.change(await screen.findByRole('textbox', { name: 'editor' }), { target: { value: 'written' } });
    await act(async () => { fail(new Error('offline')); });
    expect(screen.getByRole('textbox', { name: 'editor' })).toHaveValue('written');
    expect(screen.getByText('Could not reload: offline')).toBeInTheDocument();
    mocks.call.mockImplementation(answered);
    await click(screen.getByRole('button', { name: 'Retry' }));
    expect(screen.queryByText('Could not reload: offline')).not.toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: 'editor' })).toHaveValue('written');
  });

  it('keeps what is written when the wiki cannot be used at a later reading', async () => {
    const view = await mount({ projectId: 1, section: 'wiki' });
    await click(screen.getByRole('button', { name: 'New page' }));
    fireEvent.change(await screen.findByRole('textbox', { name: 'editor' }), { target: { value: 'written' } });
    const answered = mocks.call.getMockImplementation()!;
    mocks.call.mockImplementation(async (key: string, input?: unknown) => (key === 'GET /api/wiki/status'
      ? { status: 200, body: { available: false, reason: 'no git' } }
      : answered(key, input)));
    await view.see(false);
    await view.see(true);
    expect(screen.getByRole('textbox', { name: 'editor' })).toHaveValue('written');
    expect(screen.getByText('Could not reload: no git')).toBeInTheDocument();
  });

  it('asks before "back" leaves what is written', async () => {
    const open = new Set<Closable>();
    const stop = watchClosables({ opened: (item) => open.add(item), closed: (item) => open.delete(item) });
    await mount({ projectId: 1, section: 'wiki' });
    await click(screen.getByRole('button', { name: 'New page' }));
    fireEvent.change(await screen.findByRole('textbox', { name: 'editor' }), { target: { value: 'written' } });
    await act(async () => { expect([...open].at(-1)!.close()).toBe(false); });
    const question = screen.getByRole('alertdialog');
    await click(within(question).getByRole('button', { name: 'Discard' }));
    expect(screen.queryByRole('textbox', { name: 'editor' })).not.toBeInTheDocument();
    stop();
  });

  it('says so when the unfolded proposal is decided somewhere else, but not when it is decided here', async () => {
    const proposal = {
      id: 9, scope: PAGE.scope, pageId: 'ports', title: 'A change', status: 'pending', isNewPage: false, provenance: { by: 'agent', source: 's' },
      external: false, manualReasons: [], conflict: 'none', secretFindings: [], revision: 1, createdAt: '2026-12-25T00:00:00Z', decidedAt: null,
    };
    let pending = [proposal];
    const answered = mocks.call.getMockImplementation()!;
    mocks.call.mockImplementation(async (key: string, input?: { query?: { status?: string } }) => {
      if (key === 'GET /api/wiki/proposals') return { status: 200, body: input!.query!.status === 'pending' ? pending : [] };
      if (key === 'GET /api/wiki/proposals/:id') return { status: 200, body: { ...proposal, diff: [], requiresUnseenConfirmation: false, unseenChanges: [] } };
      if (key === 'POST /api/wiki/proposals/:id/reject') { pending = []; return { status: 200, body: {} }; }
      return answered(key, input as never);
    });
    const view = await mount({ projectId: 1, section: 'wiki', wiki: { view: 'proposals', proposalId: 9 } });
    await click(screen.getByRole('button', { name: 'Reject' }));
    expect(data.wiki?.proposalId).toBeUndefined();
    expect(screen.queryByText(/This proposal was not found/)).not.toBeInTheDocument();

    pending = [proposal];
    await view.see(false);
    await view.see(true);
    await click(screen.getByText('A change'));
    pending = [];
    await view.see(false);
    await view.see(true);
    expect(screen.getByText(/This proposal was not found/)).toBeInTheDocument();
  });

  it('says that a restored proposal is no longer there', async () => {
    await mount({ projectId: 1, section: 'wiki', wiki: { view: 'proposals', proposalId: 9 } });
    expect(screen.getByText(/This proposal was not found/)).toBeInTheDocument();
  });
});
