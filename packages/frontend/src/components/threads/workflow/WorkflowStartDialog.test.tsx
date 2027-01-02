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

const mocks = vi.hoisted(() => ({ toast: vi.fn(), navigate: vi.fn(), notify: (_id: number): void => {} }));
vi.mock('../../../api/contractClient', () => ({
  callApiWithStatus: vi.fn(), callApiWithStatusAt: vi.fn(), callApiAt: vi.fn(async () => ({ branches: [] })),
  contractPathAt: (_key: string, path: string) => path,
}));
vi.mock('../../../hooks/useNotificationChannel', () => ({
  useNotificationChannel: (handlers: { onThreadUpdated?: (id: number) => void }) => { if (handlers.onThreadUpdated) mocks.notify = handlers.onThreadUpdated; },
}));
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
  target: { serverName: 'here', workingDirectory: '/p', baseBranch: 'main', targetBranch: null, workBranch: null, taskSkipPr: false, skipPr: Boolean((body as { skipPr?: boolean }).skipPr), continues: null, repository: null },
  previousWorktree: null,
  externalText: null,
  notices: [],
  problems: [
    ...(body.workspace ? [] : [{ stepId: null, code: 'workspace_required', message: 'choose' }]),
    ...(body.request ? [] : [{ stepId: null, code: 'request_required', message: 'write it' }]),
  ],
  ...more,
});

let profiles: object[];
let previewMore: object;
let runs: object[];
let withdraw: () => Promise<{ status: number; body: unknown }>;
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
  runs = [];
  withdraw = async () => ({ status: 200, body: { run: null } });
  start = async () => ({ status: 201, body: { run: { id: 9 } } });
  vi.mocked(callApiWithStatus).mockImplementation((async (route: string, input?: { body?: object }) => {
    if (route === 'GET /api/workflows') return { status: 200, body: { workflows: [{ workflow: { name: 'flow', label: 'Flow', standalone: true } }, { workflow: { name: 'part', label: 'Part', standalone: false } }], problems: [{ name: 'bad', layer: 'global', reason: 'no steps' }] } };
    if (route === 'GET /api/execution-profiles') return { status: 200, body: profiles };
    if (route === 'GET /api/tasks/:id/runs') return { status: 200, body: runs };
    if (route === 'POST /api/threads/:id/workflow-runs/preview') return { status: 200, body: preview(input!.body!, previewMore) };
    if (route === 'POST /api/threads/:id/workflow-runs/withdraw') return withdraw();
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
  // Run by other workflows only: not offered.
  expect(screen.queryByRole('option', { name: 'Part' })).toBeNull();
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

it('adds the chosen PR behavior to the checked preview and the start request', async () => {
  await mount();
  const choice = screen.getByRole('checkbox', { name: /Do not create a PR/ });
  expect(choice).not.toBeChecked();
  fireEvent.click(choice);
  await wait(TYPING_PAUSE_MS);
  await wait();
  expect(screen.getAllByText('Do not create a PR')).toHaveLength(2);
  await write('Do it');
  await press();
  expect(starts()[0]).toMatchObject({ skipPr: true });
});

it('keeps an explicit PR choice in the draft when the dialog is reopened', async () => {
  await mount();
  fireEvent.click(screen.getByRole('checkbox', { name: /Do not create a PR/ }));
  cleanup();
  await mount();
  expect(screen.getByRole('checkbox', { name: /Do not create a PR/ })).toBeChecked();
  expect(vi.mocked(callApiWithStatus).mock.calls.some(([route, input]) =>
    route === 'POST /api/threads/:id/workflow-runs/preview' && (input as { body?: { skipPr?: boolean } }).body?.skipPr === true)).toBe(true);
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

it('does not start changed content with a second press, and marks what changed', async () => {
  const step = (id: string, label: string) => ({ id, label, kind: 'agent', after: [], skill: 's', profiles: [], writes: false, confirm: false, conversation: 'new' });
  const changed = { fingerprint: 'b'.repeat(64), steps: [step('plan', 'Plan it again'), step('ship', 'Ship it')] };
  start = async () => ({ status: 409, body: { error: 'changed', code: 'workflow_changed', preview: preview({ request: 'Do it', workspace: 'new' }, changed) } });
  await mount();
  await write('Do it');
  await press();
  await press();
  await act(async () => { fireEvent.keyDown(screen.getByRole('textbox', { name: 'Request' }), { key: 'Enter', ctrlKey: true }); });
  expect(starts()).toHaveLength(1);
  expect(submit()).toBeDisabled();
  expect(screen.getByText('Changed')).toBeInTheDocument();
  expect(screen.getByText('Added')).toBeInTheDocument();
  // The first of what is marked, not the whole list.
  expect(document.activeElement).toHaveTextContent('Plan it again');
  expect(document.activeElement).not.toHaveTextContent('Ship it');
  expect(document.activeElement).toHaveAccessibleName(/Plan it again/);
  expect(screen.getByRole('group', { name: 'What would run' })).toContainElement(document.activeElement as HTMLElement);
  await tap('I have seen it');
  expect(submit()).toBeEnabled();
});

it('asks for the same look when a notice changes what is on screen, not when the person does', async () => {
  await mount();
  await write('Do it');
  await write('Do it differently');
  expect(submit()).toBeEnabled();
  previewMore = { fingerprint: 'c'.repeat(64), steps: [] };
  await act(async () => { mocks.notify(612); });
  await wait(1_000);
  await wait();
  expect(submit()).toBeDisabled();
  expect(screen.getByText(/Steps that are gone: Plan it/)).toBeInTheDocument();
  // Nothing is marked: the keyboard goes to what says what happened.
  expect(document.activeElement).toHaveTextContent('Steps that are gone: Plan it');
});

it('takes the person to the head of the outside text, from the button and from the keyboard', async () => {
  previewMore = { externalText: { title: 'Outside title', description: 'Outside words' } };
  await mount();
  await write('Do it');
  const head = screen.getByText('Written by someone outside');
  await act(async () => { fireEvent.keyDown(screen.getByRole('textbox', { name: 'Request' }), { key: 'Enter', ctrlKey: true }); });
  expect(head).toHaveFocus();
  screen.getByRole('textbox', { name: 'Request' }).focus();
  fireEvent.click(screen.getByRole('button', { name: 'Go to that text' }));
  expect(head).toHaveFocus();
  const outsideCheck = screen.getByRole('checkbox', { name: /This text goes to the workflow/ });
  expect(outsideCheck).toHaveAccessibleDescription(/Outside title.*Outside words/);
  expect(screen.getByRole('group', { name: 'Written by someone outside' })).toContainElement(outsideCheck);
});

it('sends a start that had no answer again under the same ID', async () => {
  start = () => new Promise(() => {});
  await mount();
  await write('Do it');
  await press();
  await wait(START_TIMEOUT_MS);
  start = async () => ({ status: 201, body: { run: { id: 9 } } });
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Send this again' })); });
  await wait();
  const [first, second] = starts();
  expect(second).toEqual(first);
  expect(open).toHaveBeenCalledWith('workflow', { threadId: 612, runId: 9 }, null, 'here');
});

it('shows what was sent, unchangeable, while a start has no answer', async () => {
  start = () => new Promise(() => {});
  await mount();
  await write('Request A');
  await press();
  await wait(START_TIMEOUT_MS);
  // Nothing else can be written for a send of A.
  expect(screen.getByRole('textbox', { name: 'Request' })).toHaveAttribute('readonly');
  expect(screen.getByRole('textbox', { name: 'Request' })).toHaveValue('Request A');
  expect(screen.queryByRole('button', { name: 'Start' })).toBeNull();
  expect(screen.getByRole('button', { name: 'Send this again' })).toBeInTheDocument();
  expect(document.activeElement).toHaveTextContent('The start has had no answer');
  expect(screen.queryByText('Choose Continue or Start fresh.')).toBeNull();
});

/** A start of "Request A" that is never answered, and the dialog opened anew. */
async function reopenUnanswered() {
  start = () => new Promise(() => {});
  await mount();
  await write('Request A');
  await press();
  await wait(START_TIMEOUT_MS);
  cleanup();
  await mount();
}
const tap = async (name: string) => {
  await act(async () => { fireEvent.click(screen.getByRole('button', { name })); });
  for (let i = 0; i < 4; i++) await wait();
};

it('keeps showing what was sent when the dialog is opened anew, and gives it back to the fields when given up', async () => {
  await reopenUnanswered();
  expect(screen.getByRole('textbox', { name: 'Request' })).toHaveValue('Request A');
  await tap('Cancel and go back');
  await wait(TYPING_PAUSE_MS);
  expect(screen.getByRole('textbox', { name: 'Request' })).toHaveValue('Request A');
  expect(screen.getByRole('textbox', { name: 'Request' })).not.toHaveAttribute('readonly');
  expect(screen.getByRole('combobox', { name: 'Workflow' })).toHaveValue('flow');
  expect(open).not.toHaveBeenCalled();
});

it('opens the run instead of giving up on a start that did begin', async () => {
  await reopenUnanswered();
  withdraw = async () => ({ status: 200, body: { run: { id: 7 } } });
  await tap('Cancel and go back');
  expect(open).toHaveBeenCalledWith('workflow', { threadId: 612, runId: 7 }, null, 'here');
});

it('leaves what was written since when a pending start is given up', async () => {
  await reopenUnanswered();
  localStorage.setItem('azito.transcript.draft.workflow-612', 'Request B');
  await tap('Cancel and go back');
  expect(screen.getByRole('textbox', { name: 'Request' })).toHaveValue('Request B');
  expect(localStorage.getItem('azito.transcript.draft.workflow-612')).toBe('Request B');
});

it('does not take a run someone else started for its own', async () => {
  await reopenUnanswered();
  runs = [{ id: 7, engine: 'steps' }];
  await tap('Cancel and go back');
  await wait(TYPING_PAUSE_MS);
  expect(open).not.toHaveBeenCalled();
  expect(screen.getByRole('textbox', { name: 'Request' })).toHaveValue('Request A');
  expect(localStorage.getItem('azito.transcript.draft.workflow-612')).toBe('Request A');
});

it('takes an answer that comes after the wait for the answer of the pending start', async () => {
  let answer!: (value: { status: number; body: unknown }) => void;
  start = () => new Promise((resolve) => { answer = resolve; });
  await mount();
  await write('Request A');
  await press();
  await wait(START_TIMEOUT_MS);
  await act(async () => { answer({ status: 201, body: { run: { id: 9 } } }); });
  await wait();
  expect(open).toHaveBeenCalledWith('workflow', { threadId: 612, runId: 9 }, null, 'here');
  expect(mocks.toast).toHaveBeenCalledWith('The workflow has started');
});

it('keeps what was sent where the hub does not say that it was withdrawn', async () => {
  await reopenUnanswered();
  withdraw = async () => ({ status: 500, body: { error: 'broken' } });
  await tap('Cancel and go back');
  expect(screen.getByRole('textbox', { name: 'Request' })).toHaveAttribute('readonly');
  expect(screen.getByText(/Could not check whether it started: broken/)).toBeInTheDocument();
});

it('says that it is sending, not that there is no answer, while another tab of the browser waits', async () => {
  localStorage.setItem('azito.transcript.newRequest.workflow-612', JSON.stringify({
    id: '11111111-1111-1111-1111-111111111111', target: JSON.stringify({ body: { workflow: 'flow', defaultProfile: 'std', request: 'Request A', workspace: 'new' }, sentAt: Date.now() }),
  }));
  await mount();
  expect(screen.getByRole('alert')).toHaveTextContent('Sending');
  expect(screen.getByRole('button', { name: 'Cancel and go back' })).toBeDisabled();
  await wait(START_TIMEOUT_MS);
  expect(screen.getByRole('alert')).toHaveTextContent('The start has had no answer');
});

it('drops the late answer of an earlier send while the same start is sent again, and keeps what was written since', async () => {
  const answers: Array<(value: { status: number; body: unknown }) => void> = [];
  start = () => new Promise((resolve) => { answers.push(resolve); });
  await mount();
  await write('Request A');
  await press();
  await wait(START_TIMEOUT_MS);
  cleanup();
  await mount();
  await tap('Send this again');
  // The answer of the first send arrives while the second is out.
  await act(async () => { answers[0]({ status: 201, body: { run: { id: 9 } } }); });
  await wait();
  expect(open).not.toHaveBeenCalled();
  expect(localStorage.getItem('azito.transcript.newRequest.workflow-612')).not.toBeNull();
  // Another tab of the browser writes something else meanwhile.
  localStorage.setItem('azito.transcript.draft.workflow-612', 'Request B');
  await act(async () => { answers[1]({ status: 409, body: { error: 'busy', code: 'run_active' } }); });
  await wait();
  expect(localStorage.getItem('azito.transcript.draft.workflow-612')).toBe('Request B');
  expect(screen.getByRole('textbox', { name: 'Request' })).toHaveValue('Request B');
});

it('stops saying that it is sending although the clock was set back', async () => {
  localStorage.setItem('azito.transcript.newRequest.workflow-612', JSON.stringify({
    id: '11111111-1111-1111-1111-111111111111',
    target: JSON.stringify({ body: { workflow: 'flow', defaultProfile: 'std', request: 'Request A', workspace: 'new' }, sentAt: Date.now() + 3_600_000 }),
  }));
  await mount();
  expect(screen.getByRole('alert')).toHaveTextContent('Sending');
  await wait(START_TIMEOUT_MS);
  expect(screen.getByRole('alert')).toHaveTextContent('The start has had no answer');
});

it('shows the steps of what was sent when sending it again is refused', async () => {
  const other = [{ id: 'x', label: 'Another step', kind: 'agent', after: [], skill: 's', profiles: [], writes: false, confirm: false, conversation: 'new' }];
  await reopenUnanswered();
  start = async () => ({ status: 409, body: { error: 'changed', code: 'workflow_changed', preview: preview({ request: 'Request A', workspace: 'new' }, { steps: other }) } });
  await tap('Send this again');
  await wait(TYPING_PAUSE_MS);
  await wait();
  expect(screen.getByRole('textbox', { name: 'Request' })).toHaveValue('Request A');
  expect(screen.getByRole('combobox', { name: 'Workflow' })).toHaveValue('flow');
  // What the refusal came with is of what is now in the fields.
  expect(screen.getByText('Another step')).toBeInTheDocument();
  expect(screen.getByText(/What would run has changed/)).toBeInTheDocument();
});

it('does not take the preview of what was sent for another request that is kept', async () => {
  const other = [{ id: 'x', label: 'Another step', kind: 'agent', after: [], skill: 's', profiles: [], writes: false, confirm: false, conversation: 'new' }];
  await reopenUnanswered();
  localStorage.setItem('azito.transcript.draft.workflow-612', 'Request B');
  start = async () => ({ status: 409, body: { error: 'changed', code: 'workflow_changed', preview: preview({ request: 'Request A', workspace: 'new' }, { steps: other }) } });
  await tap('Send this again');
  await wait(TYPING_PAUSE_MS);
  await wait();
  expect(screen.getByRole('textbox', { name: 'Request' })).toHaveValue('Request B');
  expect(screen.queryByText('Another step')).toBeNull();
  expect(screen.getByText('Plan it')).toBeInTheDocument();
});

it('does not start text written by someone outside until it is said to have been read', async () => {
  previewMore = { externalText: { title: 'Outside title', description: 'Outside words' } };
  await mount();
  await write('Do it');
  await act(async () => { fireEvent.keyDown(screen.getByRole('textbox', { name: 'Request' }), { key: 'Enter', ctrlKey: true }); });
  await wait();
  expect(starts()).toHaveLength(0);
  expect(submit()).toBeDisabled();
  expect(screen.getByText('You have not confirmed the text written by someone outside.')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Go to that text' }));
  expect(screen.getByText('Written by someone outside')).toHaveFocus();
  const outsideCheck = () => screen.getByRole('checkbox', { name: /This text goes to the workflow/ });
  fireEvent.click(outsideCheck());
  // Another choice does not take the confirmation away.
  await write('Do it differently');
  expect(outsideCheck()).toBeChecked();
  // A text that changed does.
  previewMore = { externalText: { title: 'Outside title', description: 'Other words' } };
  await write('Do it');
  expect(outsideCheck()).not.toBeChecked();
  expect(submit()).toBeDisabled();
  fireEvent.click(outsideCheck());
  // It changed by itself, so it is also to be looked at again.
  expect(submit()).toBeDisabled();
  await tap('I have seen it');
  await press();
  expect(starts()).toHaveLength(1);
});

it('starts from the keyboard only when the button is seen', async () => {
  await mount();
  await write('Do it');
  const rect = vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    return (this.querySelector('button.btn-primary') && this.tagName === 'SPAN' ? { top: 2000, bottom: 2040 } : { top: 0, bottom: 700 }) as DOMRect;
  });
  await act(async () => { fireEvent.keyDown(screen.getByRole('textbox', { name: 'Request' }), { key: 'Enter', ctrlKey: true }); });
  expect(starts()).toHaveLength(0);
  expect(document.activeElement).toHaveTextContent('Plan it');
  rect.mockRestore();
});

it('asks to choose between going on and starting fresh only after an earlier run', async () => {
  previewMore = { previousWorktree: { path: '/p/.worktrees/g2-612', branch: 'task/g2-612', serverName: 'here', skipPr: true } };
  await mount();
  expect(screen.getAllByRole('radio').map((radio) => (radio as HTMLInputElement).checked)).toEqual([false, false]);
  expect(screen.getByText('Choose Continue or Start fresh.')).toBeInTheDocument();
  await write('Do it');
  expect(submit()).toBeDisabled();
  await act(async () => { fireEvent.click(screen.getByRole('radio', { name: /Continue/ })); });
  await wait();
  await wait();
  expect(submit()).toBeEnabled();
  expect(vi.mocked(callApiWithStatus).mock.calls.some(([route, input]) =>
    route === 'POST /api/threads/:id/workflow-runs/preview' && (input as { body?: { skipPr?: boolean } }).body?.skipPr === true)).toBe(true);
});

it('uses the previous run choice only while continuing and returns to the task default for a fresh start', async () => {
  previewMore = { previousWorktree: { path: '/p/.worktrees/g2-612', branch: 'task/g2-612', serverName: 'here', skipPr: true } };
  await mount();
  const skipPr = screen.getByRole('checkbox', { name: /do not create a pr/i });
  await act(async () => { fireEvent.click(screen.getByRole('radio', { name: /continue/i })); });
  await wait();
  await wait();
  expect(skipPr).toBeChecked();

  await act(async () => { fireEvent.click(screen.getByRole('radio', { name: /start fresh/i })); });
  await wait();
  await wait();
  expect(skipPr).not.toBeChecked();
});

it('leads to the settings when there is no execution profile', async () => {
  profiles = [];
  await mount();
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Open settings' })); });
  expect(close).toHaveBeenCalled();
  expect(mocks.navigate).toHaveBeenCalledWith('/settings/execution-profiles');
});

it.each([
  ['push_no_remote', false, 'Pushing and opening the PR will stop at the step “Plan it”.'],
  ['push_no_remote', true, 'Pushing will stop at the step “Plan it”.'],
  ['pr_not_possible', false, 'The step “Plan it” can push, but no PR can be opened.'],
  ['pr_uncertain', false, 'pushes, but may not be able to open the PR.'],
])('says %s before the start and lets it start', async (code, skipPr, said) => {
  previewMore = {
    notices: [{ code, stepId: 'plan' }],
    target: { serverName: 'here', workingDirectory: '/p', baseBranch: 'main', targetBranch: null, workBranch: null, skipPr, continues: null, repository: null },
  };
  await mount();
  await write('Do it');
  expect(screen.getByText(said, { exact: false })).toBeInTheDocument();
  expect(submit()).toBeEnabled();
  // Nothing is said to be opened, or where to, where nothing can be.
  const cannot = code !== 'pr_uncertain';
  expect(screen.queryByText('Create a PR') === null).toBe(true);
  expect(screen.queryByText(/Pull request into/) === null).toBe(cannot);
});

it('says who opens the PR only as far as one can be opened', async () => {
  previewMore = { notices: [{ code: 'pr_uncertain', stepId: 'plan' }, { code: 'pr_by_hub', stepId: 'plan' }] };
  await mount();
  await write('Do it');
  expect(screen.getByText('If one can be opened, the hub opens it', { exact: false })).toBeInTheDocument();
});

it.each([
  ['a step pushes', true, false],
  ['no step pushes', false, true],
])('speaks of the PR only where one can come of it: %s', async (_what, pushes, silent) => {
  previewMore = { pushes };
  await mount();
  await write('Do it');
  expect(screen.queryByText('Create a PR') === null).toBe(silent);
  expect(screen.queryByText(/Pull request into/) === null).toBe(silent);
});

it('begins with the only workflow of one thread, though one of several sub-threads is there too', async () => {
  const entry = (name: string, more: object = {}) => ({ workflow: { name, label: name, standalone: true, ...more } });
  const answer = vi.mocked(callApiWithStatus).getMockImplementation()!;
  let listed = [entry('flow'), entry('batch', { target: { many: true } })];
  vi.mocked(callApiWithStatus).mockImplementation((async (route: string, input: unknown) => (
    route === 'GET /api/workflows' ? { status: 200, body: { workflows: listed, problems: [] } } : answer(route as never, input as never)
  )) as never);
  await mount();
  expect(screen.getByRole('combobox', { name: 'Workflow' })).toHaveValue('flow');
  cleanup();
  listed = [entry('flow'), entry('other'), entry('batch', { target: { many: true } })];
  await mount();
  expect(screen.getByRole('combobox', { name: 'Workflow' })).toHaveValue('');
});
