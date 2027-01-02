// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import i18n from '../../../i18n';
import { callApiWithStatus, callApiWithStatusAt } from '../../../api/contractClient';
import { recordScope } from '../../../lib/browserScope';
import { automation } from '../testAutomations';
import AutomationForm from './AutomationForm';

vi.mock('../../../api/contractClient', () => ({
  callApiWithStatus: vi.fn(), callApiWithStatusAt: vi.fn(), callApiAt: vi.fn(async () => ({ branches: [] })),
  contractPathAt: (_key: string, path: string) => path,
}));
const confirm = vi.hoisted(() => vi.fn());
vi.mock('../../../hooks/useConfirm', () => ({ useConfirm: () => confirm }));
vi.mock('../../../hooks/useServerStatuses', () => ({ useServerStatuses: () => ({ servers: [{ name: 'local', type: 'local' }] }) }));

const workflow = (name: string, allow: string[]) => ({
  layer: 'global',
  workflow: { name, label: name.toUpperCase(), standalone: true, target: { many: false }, trigger: { allow, events: ['issue.labeled'] }, input: { kind: 'request' } },
});
const repository = { id: 5, provider: 'github', owner: 'o', repoName: 'r', url: 'https://github.com/o/r' };

let answers: Record<string, () => { status: number; body: unknown }>;
let publicRepository: boolean;
let servers: object[];
const props = { onWorkflowTaken: vi.fn(), onSaved: vi.fn(), onMadeWithMore: vi.fn(), onCancel: vi.fn(), onOpenThread: vi.fn(), onProjectSettings: vi.fn(), onProfileSettings: vi.fn() };
const bodies = (route: string) => vi.mocked(callApiWithStatus).mock.calls.filter(([called]) => called === route)
  .map(([, input]) => (input as { body: Record<string, unknown> }).body);

beforeEach(async () => {
  await i18n.changeLanguage('en');
  localStorage.clear();
  recordScope('full');
  vi.useFakeTimers();
  publicRepository = false;
  servers = [{ serverName: 'local', workingDirectory: '/p' }];
  answers = {
    'GET /api/workflows': () => ({ status: 200, body: { workflows: [workflow('fix', ['schedule', 'event']), workflow('manual', ['now'])], problems: [] } }),
    'GET /api/execution-profiles': () => ({ status: 200, body: [{ name: 'std', label: 'Standard' }] }),
    'GET /api/automations/repository-check': () => ({ status: 200, body: { public: publicRepository } }),
    'POST /api/automations/next-runs': () => ({ status: 200, body: { times: ['2027-01-02T00:00:00.000Z', '2027-01-03T00:00:00.000Z', '2027-01-04T00:00:00.000Z'] } }),
    'GET /api/automations': () => ({ status: 200, body: { automations: [] } }),
    'POST /api/automations': () => ({ status: 201, body: automation() }),
  };
  vi.mocked(callApiWithStatus).mockImplementation((async (route: string) => answers[route]()) as never);
  vi.mocked(callApiWithStatusAt).mockImplementation((async (route: string) => {
    if (route === 'GET /api/projects/:id/servers') return { status: 200, body: servers };
    if (route === 'GET /api/projects/:id') return { status: 200, body: { id: 1, repositories: [repository] } };
    return { status: 200, body: { issues: [{ labels: [{ name: 'ready' }] }] } };
  }) as never);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.clearAllMocks();
});

const settle = () => act(() => vi.advanceTimersByTimeAsync(500));
async function show(saved: ReturnType<typeof automation> | null = null) {
  render(<AutomationForm projectId={1} automation={saved} {...props} />);
  await settle();
}
const type = (name: string | RegExp, value: string) => fireEvent.change(screen.getByRole('textbox', { name }), { target: { value } });
const choose = (name: string | RegExp, value: string) => fireEvent.change(screen.getByRole('combobox', { name }), { target: { value } });
async function fill() {
  type('Name', 'Nightly');
  choose('Workflow', 'fix');
  choose('Default execution profile', 'std');
  type('Request', 'Look for stale files');
  await settle();
}
const create = () => screen.getByRole('button', { name: 'Create' }) as HTMLButtonElement;

it('says why a workflow and a choice cannot be had before they are pressed', async () => {
  await show();
  expect((screen.getByRole('option', { name: /MANUAL — This workflow cannot be started by this trigger/ }) as HTMLOptionElement).disabled).toBe(true);
  choose('Workflow', 'fix');
  fireEvent.click(screen.getByRole('radio', { name: 'When an issue is labelled' }));
  await settle();
  const fixed = screen.getByRole('radio', { name: /A fixed request/ }) as HTMLInputElement;
  expect(fixed.disabled).toBe(true);
  expect(screen.getByText('An issue trigger needs issues as the target')).toBeTruthy();
  expect((screen.getByRole('radio', { name: 'Issues of a repository' }) as HTMLInputElement).checked).toBe(true);
});

it('shows the three next times the hub reckons, and sends what is shown', async () => {
  await show();
  await fill();
  expect(screen.getAllByRole('listitem').length).toBeGreaterThanOrEqual(3);
  await act(async () => fireEvent.click(create()));
  expect(bodies('POST /api/automations')).toEqual([expect.objectContaining({
    projectId: 1, name: 'Nightly', workflow: 'fix', defaultProfile: 'std',
    trigger: expect.objectContaining({ kind: 'schedule', times: ['09:00'] }), target: { kind: 'fixed', request: 'Look for stale files' },
  })]);
  expect(props.onSaved).toHaveBeenCalled();
  expect(localStorage.getItem('azito.automation.draft.new:1')).toBeNull();
});

it('keeps what was written when the form is made anew', async () => {
  await show();
  await fill();
  cleanup();
  await show();
  expect((screen.getByRole('textbox', { name: 'Request' }) as HTMLTextAreaElement).value).toBe('Look for stale files');
});

it('will not send a public repository without a label', async () => {
  publicRepository = true;
  await show();
  await fill();
  fireEvent.click(screen.getByRole('radio', { name: 'Issues of a repository' }));
  choose('Repository', '5');
  await settle();
  expect(screen.getByText('A public repository needs at least one label.')).toBeTruthy();
  expect(create().disabled).toBe(true);
  fireEvent.click(screen.getByRole('button', { name: '+ ready' }));
  await settle();
  expect(create().disabled).toBe(false);
});

it('says what a project lacks and where to put it right', async () => {
  servers = [];
  await show();
  fireEvent.click(screen.getByRole('button', { name: 'Register a server' }));
  expect(props.onProjectSettings).toHaveBeenCalledWith('settings');
});

it('says why none of the servers of a project can be used', async () => {
  servers = [{ serverName: 'far', workingDirectory: '/p' }];
  await show();
  expect(document.querySelector('.automation-missing-server')!.textContent).toBe('far (not the hub\'s machine)');
  expect(screen.queryByText('This project has no usable server (working folder).')).toBeNull();
});

it('offers the one that was made when no answer came, without opening it by itself', async () => {
  let made = false;
  answers['POST /api/automations'] = () => { made = true; throw new Error('gone'); };
  answers['GET /api/automations'] = () => ({ status: 200, body: { automations: [automation({ id: 1, threadId: 4 }), ...(made ? [automation({ id: 2, threadId: 9 })] : [])] } });
  await show();
  await fill();
  await act(async () => fireEvent.click(create()));
  expect(props.onOpenThread).not.toHaveBeenCalled();
  expect(screen.queryByRole('button', { name: /#4/ })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Open "Nightly" (#9)' }));
  expect(props.onOpenThread).toHaveBeenCalledWith(9);
});

it('does not overwrite what was saved elsewhere, and loads it when asked', async () => {
  const current = automation({ rev: 2, name: 'Renamed' });
  answers['PUT /api/automations/:id'] = () => ({ status: 409, body: { error: 'changed', code: 'rev_conflict', automation: current } });
  await show(automation({ enabled: true }));
  expect(screen.getByText('Saving disables it. Check it and enable it again.')).toBeTruthy();
  type('Name', 'Mine');
  await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Save' })));
  expect(props.onSaved).not.toHaveBeenCalled();
  expect((screen.getByRole('textbox', { name: 'Name' }) as HTMLInputElement).value).toBe('Mine');
  fireEvent.click(screen.getByRole('button', { name: 'Load what is there now' }));
  expect((screen.getByRole('textbox', { name: 'Name' }) as HTMLInputElement).value).toBe('Renamed');
});

it('keeps what is written while a save is on its way, and does not close', async () => {
  let answer!: (value: { status: number; body: unknown }) => void;
  answers['PUT /api/automations/:id'] = () => new Promise((resolve) => { answer = resolve; }) as never;
  await show(automation());
  type('Name', 'Sent');
  await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Save' })));
  type('Name', 'Written since');
  await act(async () => answer({ status: 200, body: automation({ rev: 2, name: 'Sent' }) }));
  expect(props.onSaved).not.toHaveBeenCalled();
  expect((screen.getByRole('textbox', { name: 'Name' }) as HTMLInputElement).value).toBe('Written since');
  expect(screen.getByText(/You changed things after saving/)).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Load what is there now' })).toBeNull();
  answers['PUT /api/automations/:id'] = () => ({ status: 200, body: automation({ rev: 3, name: 'Written since' }) });
  await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Save' })));
  expect(bodies('PUT /api/automations/:id').at(-1)).toMatchObject({ name: 'Written since', rev: 2 });
  expect(props.onSaved).toHaveBeenCalled();
});

it('drops the conflict once what is there is loaded, and saves over that', async () => {
  answers['PUT /api/automations/:id'] = () => ({ status: 409, body: { error: 'changed', code: 'rev_conflict', automation: automation({ rev: 2, name: 'Renamed' }) } });
  await show(automation());
  type('Name', 'Mine');
  await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Save' })));
  fireEvent.click(screen.getByRole('button', { name: 'Load what is there now' }));
  expect(screen.queryByRole('button', { name: 'Load what is there now' })).toBeNull();
  expect((screen.getByRole('textbox', { name: 'Name' }) as HTMLInputElement).value).toBe('Renamed');
  answers['PUT /api/automations/:id'] = () => ({ status: 200, body: automation({ rev: 3 }) });
  await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Save' })));
  expect(bodies('PUT /api/automations/:id').at(-1)).toMatchObject({ name: 'Renamed', rev: 2 });
});

it('says a refused field in the person\'s own language, whatever the hub wrote', async () => {
  answers['POST /api/automations'] = () => ({
    status: 400,
    body: { error: 'x', code: 'invalid_automation', fields: [{ field: 'target.request', code: 'author_not_found', value: 'alice', message: 'raw' }] },
  });
  await show();
  await fill();
  await act(async () => fireEvent.click(create()));
  expect(screen.getByText('There is no user "alice" who can be chosen')).toBeTruthy();
  expect(screen.queryByText('raw')).toBeNull();
});

it('takes a save whose answer was lost as saved when what is there is what was sent', async () => {
  answers['PUT /api/automations/:id'] = () => { throw new Error('Failed to fetch'); };
  answers['GET /api/automations/:id'] = () => ({ status: 200, body: automation({ rev: 2, name: 'Sent' }) });
  await show(automation());
  type('Name', 'Sent');
  await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Save' })));
  expect(props.onSaved).toHaveBeenCalledWith(expect.objectContaining({ rev: 2 }));
});

it('says a save whose answer was lost did not arrive, without the wording of the browser', async () => {
  answers['PUT /api/automations/:id'] = () => { throw new Error('Failed to fetch'); };
  answers['GET /api/automations/:id'] = () => ({ status: 200, body: automation() });
  await show(automation());
  type('Name', 'Sent');
  await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Save' })));
  expect(screen.getByText('No answer came and it is not saved. Save again.')).toBeTruthy();
  expect(screen.queryByText(/Failed to fetch/)).toBeNull();
});

it('asks before what was changed is thrown away, and only then', async () => {
  confirm.mockResolvedValue(false);
  await show(automation());
  await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Cancel' })));
  expect(confirm).not.toHaveBeenCalled();
  expect(props.onCancel).toHaveBeenCalledTimes(1);
  type('Name', 'Changed');
  await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Cancel' })));
  expect(confirm).toHaveBeenCalled();
  expect(props.onCancel).toHaveBeenCalledTimes(1);
});

it('narrows the label suggestions by what is typed, and drops it when one is taken', async () => {
  await show();
  await fill();
  fireEvent.click(screen.getByRole('radio', { name: 'Issues of a repository' }));
  choose('Repository', '5');
  await settle();
  const field = screen.getByRole('textbox', { name: 'Labels input' }) as HTMLInputElement;
  fireEvent.change(field, { target: { value: 'zzz' } });
  expect(screen.queryByRole('button', { name: '+ ready' })).toBeNull();
  fireEvent.change(field, { target: { value: 'rea' } });
  const suggestion = screen.getByRole('button', { name: '+ ready' });
  expect(fireEvent.mouseDown(suggestion)).toBe(false);
  fireEvent.blur(field, { relatedTarget: suggestion });
  fireEvent.click(suggestion);
  expect(screen.getAllByRole('listitem').map((item) => item.textContent)).not.toContain('rea×');
  expect(field.value).toBe('');
});

it('takes the workflow it is asked for with once, and leaves what is chosen after it', async () => {
  answers['GET /api/workflows'] = () => ({ status: 200, body: { workflows: [workflow('fix', ['schedule']), workflow('other', ['schedule'])], problems: [] } });
  const form = (asked?: string) => <AutomationForm projectId={1} automation={null} workflow={asked} {...props} />;
  const view = render(form('other'));
  await settle();
  const chosen = () => (screen.getByRole('combobox', { name: 'Workflow' }) as HTMLSelectElement).value;
  expect(chosen()).toBe('other');
  expect(props.onWorkflowTaken).toHaveBeenCalledTimes(1);
  view.rerender(form(undefined));
  choose('Workflow', 'fix');
  cleanup();
  render(form(undefined));
  await settle();
  expect(chosen()).toBe('fix');
});

it('counts a save as arrived when the provider spells an author\'s name in other letters', async () => {
  const target = (login: string) => ({ kind: 'issues' as const, repositoryId: 5, labels: ['ready'], allowedAuthors: [{ provider: 'github' as const, host: 'github.com', userId: 1, kind: 'user' as const, login }] });
  const saved = automation({ trigger: { kind: 'issue' }, target: target('bob') });
  answers['PUT /api/automations/:id'] = () => { throw new Error('gone'); };
  answers['GET /api/automations/:id'] = () => ({ status: 200, body: { ...saved, rev: 2, target: target('alice') } });
  await show(saved);
  type('Author 1', 'Alice');
  await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Save' })));
  expect(props.onSaved).toHaveBeenCalled();
});
