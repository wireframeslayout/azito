// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import i18n from '../../../i18n';
import { callApiWithStatus, callApiWithStatusAt } from '../../../api/contractClient';
import { HotkeyProvider } from '../../../hooks/useHotkeys';
import type { ThreadDetail } from '../threadTypes';
import { TYPING_PAUSE_MS } from './useWorkflowPreview';
import { START_TIMEOUT_MS } from './useWorkflowStart';
import WorkflowStartDialog from './WorkflowStartDialog';

const mocks = vi.hoisted(() => ({ toast: vi.fn(), navigate: vi.fn() }));
vi.mock('../../../api/contractClient', () => ({
  callApiWithStatus: vi.fn(), callApiWithStatusAt: vi.fn(), callApiAt: vi.fn(async () => ({ branches: [] })),
  contractPathAt: (_key: string, path: string) => path,
}));
vi.mock('../../../hooks/useNotificationChannel', () => ({ useNotificationChannel: () => {} }));
vi.mock('../../../hooks/useServerStatuses', () => ({
  useServerStatuses: () => ({ servers: [{ name: 'here', type: 'local' }, { name: 'far', type: 'ssh' }] }),
}));
vi.mock('../../../hooks/useConfirm', () => ({ useConfirm: () => async () => true }));
vi.mock('../../../hooks/useToast', () => ({ useToast: () => ({ showToast: mocks.toast }) }));
vi.mock('react-router-dom', () => ({ useNavigate: () => mocks.navigate }));

const preview = (body: { request?: string; workspace?: string }, more: object = {}) => ({
  fingerprint: body.request && body.workspace ? 'a'.repeat(64) : null,
  workflow: { name: 'flow', label: 'Flow', layer: 'global' },
  steps: [{ id: 'plan', label: 'Plan it', kind: 'agent', after: [], skill: 'plan-skill', profiles: [{ name: 'std', harness: 'claude', model: null, effort: null, permissionMode: 'default' }], writes: false, confirm: true, conversation: 'new' }],
  target: { serverName: 'here', workingDirectory: '/p', baseBranch: 'main', targetBranch: null, workBranch: null, skipPr: false, continues: null, repository: null },
  previousWorktree: null,
  externalText: null,
  problems: [
    ...(body.workspace ? [] : [{ stepId: null, code: 'workspace_required', message: 'choose' }]),
    ...(body.request ? [] : [{ stepId: null, code: 'request_required', message: 'write it' }]),
  ],
  ...more,
});

let profiles: object[];
let previewMore: object;
let start: () => Promise<{ status: number; body: unknown }>;
const starts = () => vi.mocked(callApiWithStatus).mock.calls.filter(([route]) => route === 'POST /api/threads/:id/workflow-runs')
  .map(([, input]) => (input as { body: { requestId: string; request: string } }).body);
const open = vi.fn();
const close = vi.fn();

beforeEach(async () => {
  await i18n.changeLanguage('en');
  localStorage.clear();
  vi.useFakeTimers();
  profiles = [{ name: 'std', label: 'Standard' }];
  previewMore = {};
  start = async () => ({ status: 201, body: { run: { id: 9 } } });
  vi.mocked(callApiWithStatus).mockImplementation((async (route: string, input?: { body?: object }) => {
    if (route === 'GET /api/workflows') return { status: 200, body: { workflows: [{ workflow: { name: 'flow', label: 'Flow' } }], problems: [{ name: 'bad', layer: 'global', reason: 'no steps' }] } };
    if (route === 'GET /api/execution-profiles') return { status: 200, body: profiles };
    if (route === 'POST /api/threads/:id/workflow-runs/preview') return { status: 200, body: preview(input!.body!, previewMore) };
    return start();
  }) as never);
  vi.mocked(callApiWithStatusAt).mockResolvedValue({ status: 200, body: [{ serverName: 'here', workingDirectory: '/p' }, { serverName: 'far', workingDirectory: '/q' }] } as never);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.clearAllMocks();
});

const wait = (ms = 0) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
async function mount() {
  render(
    <HotkeyProvider>
      <WorkflowStartDialog thread={{ id: 612, projectId: 1 } as ThreadDetail} open={open} place="here" onClose={close} />
    </HotkeyProvider>,
  );
  for (let i = 0; i < 5; i++) await wait();
}
const submit = () => screen.getByRole('button', { name: 'Start' });
async function write(text: string) {
  fireEvent.change(screen.getByRole('textbox', { name: 'Request' }), { target: { value: text } });
  await wait(TYPING_PAUSE_MS);
  await wait();
}
const press = async () => {
  await act(async () => { fireEvent.click(submit()); });
  await wait();
};

it('shows the steps before anything is written, and can be pressed only once the preview is of what is written', async () => {
  await mount();
  expect(screen.getByText('Plan it')).toBeInTheDocument();
  expect(screen.getByRole('option', { name: 'bad (broken definition)' })).toBeDisabled();
  expect(screen.getByRole('option', { name: 'far (not the hub\'s machine)' })).toBeDisabled();
  expect(submit()).toBeDisabled();
  await write('Do it');
  expect(submit()).toBeEnabled();
  // Written since: what is shown is not what would be sent.
  fireEvent.change(screen.getByRole('textbox', { name: 'Request' }), { target: { value: 'Do it now' } });
  expect(submit()).toBeDisabled();
});

it('starts, clears the draft and opens the tab of the run', async () => {
  await mount();
  await write('Do it');
  await press();
  expect(starts()).toHaveLength(1);
  expect(open).toHaveBeenCalledWith('workflow', { threadId: 612, runId: 9 }, null, 'here');
  expect(localStorage.getItem('azito.transcript.draft.workflow-612')).toBeNull();
});

it('does not start what has changed, and says so', async () => {
  start = async () => ({ status: 409, body: { error: 'changed', code: 'workflow_changed', preview: preview({ request: 'Do it', workspace: 'new' }, { externalText: { title: 'T', description: '<b>outside</b>' } }) } });
  await mount();
  await write('Do it');
  await press();
  expect(screen.getByText(/What would run has changed/)).toBeInTheDocument();
  expect(screen.getByText('Written by someone outside')).toBeInTheDocument();
  expect(screen.getByText('<b>outside</b>')).toBeInTheDocument();
  expect(open).not.toHaveBeenCalled();
  expect(localStorage.getItem('azito.transcript.draft.workflow-612')).toBe('Do it');
});

it('sends a start that had no answer again under the same ID', async () => {
  start = () => new Promise(() => {});
  await mount();
  await write('Do it');
  await press();
  await wait(START_TIMEOUT_MS);
  start = async () => ({ status: 201, body: { run: { id: 9 } } });
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Send again' })); });
  await wait();
  const [first, second] = starts();
  expect(second).toEqual(first);
  expect(open).toHaveBeenCalledWith('workflow', { threadId: 612, runId: 9 }, null, 'here');
});

it('asks to choose between going on and starting fresh only after an earlier run', async () => {
  previewMore = { previousWorktree: { path: '/p/.worktrees/g2-612', branch: 'task/g2-612', serverName: 'here' } };
  await mount();
  expect(screen.getAllByRole('radio').map((radio) => (radio as HTMLInputElement).checked)).toEqual([false, false]);
  expect(screen.getByText('Choose Continue or Start fresh.')).toBeInTheDocument();
  await write('Do it');
  expect(submit()).toBeDisabled();
  await act(async () => { fireEvent.click(screen.getByRole('radio', { name: /Continue/ })); });
  await wait();
  await wait();
  expect(submit()).toBeEnabled();
});

it('leads to the settings when there is no execution profile', async () => {
  profiles = [];
  await mount();
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Open settings' })); });
  expect(close).toHaveBeenCalled();
  expect(mocks.navigate).toHaveBeenCalledWith('/settings/execution-profiles');
});
