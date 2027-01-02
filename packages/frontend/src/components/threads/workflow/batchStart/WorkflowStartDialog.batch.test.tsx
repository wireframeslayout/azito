// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BatchCandidate, WorkflowRunPreview, WorkflowRunRequest } from '@azito/contract';
import i18n from '../../../../i18n';
import { callApiAt, callApiWithStatus, callApiWithStatusAt } from '../../../../api/contractClient';
import { HotkeyProvider } from '../../../../hooks/useHotkeys';
import type { ThreadDetail } from '../../threadTypes';
import { TYPING_PAUSE_MS } from '../useWorkflowPreview';
import { saveDraft } from '../../../transcript/transcriptDrafts';
import { workflowDraftKey } from '../workflowKey';
import WorkflowStartDialog from '../WorkflowStartDialog';

const mocks = vi.hoisted(() => ({ navigate: vi.fn(), notify: [] as Array<(id: number) => void> }));
vi.mock('../../../../api/contractClient', () => ({
  callApiWithStatus: vi.fn(), callApiWithStatusAt: vi.fn(), callApiAt: vi.fn(async () => ({ branches: [] })),
  contractPathAt: (_key: string, path: string) => path,
}));
vi.mock('../../../../hooks/useNotificationChannel', () => ({
  useNotificationChannel: (handlers: { onThreadUpdated?: (id: number) => void }) => {
    if (handlers.onThreadUpdated) mocks.notify.push(handlers.onThreadUpdated);
  },
}));
vi.mock('../../../../hooks/useServerStatuses', () => ({ useServerStatuses: () => ({ servers: [{ name: 'here', type: 'local' }] }) }));
vi.mock('../../../../hooks/useConfirm', () => ({ useConfirm: () => async () => true }));
vi.mock('../../../../hooks/useToast', () => ({ useToast: () => ({ showToast: vi.fn() }) }));
vi.mock('react-router-dom', () => ({ useNavigate: () => mocks.navigate }));

type Item = NonNullable<WorkflowRunPreview['batch']>['items'][number];
type Resume = NonNullable<Item['resume']>;

const step = (id: string, more: object = {}) => ({
  id, label: id, kind: 'agent' as const, after: [], skill: `${id}-skill`, writes: true, confirm: true, conversation: 'new' as const,
  profiles: [{ name: 'std', harness: 'claude' as const, model: null, effort: null, permissionMode: 'default' as const }], ...more,
});

let candidates: BatchCandidate[];
let external: Record<number, string>;
let pushes: boolean;
/** A start gets no answer; withdrawing it says it had made the run. */
let startLost: boolean;
let fromIssue: object;
let ownText: WorkflowRunPreview['externalText'];
let resume: Record<number, Resume>;
/** For what the hub makes of a sub-thread by what is sent for it. */
let resumeOf: ((request: string) => Resume) | null;
let previous: NonNullable<WorkflowRunPreview['batch']>['previous'];
let problems: WorkflowRunPreview['problems'];
let previousWorktree: WorkflowRunPreview['previousWorktree'];
let asked: WorkflowRunRequest[];

const candidate = (threadId: number, more: Partial<BatchCandidate> = {}): BatchCandidate => (
  { threadId, title: `Sub ${threadId}`, description: `text of ${threadId}`, issueNumber: null, unavailable: null, ...more }
);

const preview = (body: WorkflowRunRequest): WorkflowRunPreview => {
  const items = (body.items ?? []).map(({ threadId, request, after }): Item => ({
    threadId, title: `Sub ${threadId}`, request, after,
    external: external[threadId] === undefined ? null : { title: `Sub ${threadId}`, description: external[threadId] },
    resume: resumeOf ? resumeOf(request) : resume[threadId] ?? null,
  }));
  const found = [
    ...problems,
    ...(items.length === 0 ? [{ stepId: null, code: 'items_required', message: 'choose' }] : []),
    ...(body.workspace ? [] : [{ stepId: null, code: 'workspace_required', message: 'choose' }]),
    ...(body.request ? [] : [{ stepId: null, code: 'request_required', message: 'write it' }]),
  ];
  return {
    // Another list of sub-threads is another fingerprint.
    fingerprint: found.length === 0 ? JSON.stringify(body).length.toString(16).padStart(8, '0') + [...JSON.stringify(body)].reduce((sum, letter) => (sum * 31 + letter.charCodeAt(0)) >>> 0, 7).toString(16) : null,
    workflow: { name: 'batch', label: 'Batch', layer: 'global' },
    steps: [step('items', { kind: 'threads', workflow: 'each', skill: null, profiles: [] })],
    pushes,
    target: { serverName: 'here', workingDirectory: '/p', baseBranch: 'main', targetBranch: null, workBranch: null, taskSkipPr: false, skipPr: false, continues: null, repository: null },
    previousWorktree,
    externalText: ownText,
    notices: [],
    problems: found,
    batch: {
      maxParallel: body.maxParallel ?? 2, pushes, items, previous: body.workspace === 'continue' ? previous : [],
      workflow: { name: 'each', label: 'Each', layer: 'global', steps: [step('plan'), step('work')] },
      fix: { name: 'merge-fix', label: 'Fix', layer: 'builtin', steps: [step('resolve')] },
    },
  };
};

const open = vi.fn();
const close = vi.fn();
const sent = () => vi.mocked(callApiWithStatus).mock.calls.filter(([route]) => route === 'POST /api/threads/:id/workflow-runs')
  .map(([, input]) => (input as { body: WorkflowRunRequest }).body);

beforeEach(async () => {
  await i18n.changeLanguage('en');
  localStorage.clear();
  vi.useFakeTimers();
  candidates = [candidate(1), candidate(2), candidate(3, { unavailable: { code: 'item_run_active' } })];
  external = {};
  pushes = true;
  startLost = false;
  ownText = null;
  resume = {};
  resumeOf = null;
  previous = [];
  problems = [];
  previousWorktree = null;
  asked = [];
  mocks.notify = [];
  vi.mocked(callApiWithStatus).mockImplementation((async (route: string, input?: { body?: WorkflowRunRequest }) => {
    if (route === 'GET /api/workflows') return { status: 200, body: { workflows: [{ workflow: { name: 'batch', label: 'Batch', standalone: true, target: { many: true } } }], problems: [] } };
    if (route === 'GET /api/execution-profiles') return { status: 200, body: [{ name: 'std', label: 'Standard' }] };
    if (route === 'GET /api/threads/:id/batch-candidates') return { status: 200, body: { items: candidates } };
    if (route === 'POST /api/threads/:id/workflow-runs/preview') {
      asked.push(input!.body!);
      return { status: 200, body: preview(input!.body!) };
    }
    if (route === 'POST /api/threads/:id/subthreads/from-issue') return { status: 200, body: fromIssue };
    if (route === 'POST /api/threads/:id/workflow-runs/withdraw') return { status: 200, body: { run: { id: 9 } } };
    if (startLost) throw new Error('lost');
    return { status: 201, body: { run: { id: 9 } } };
  }) as never);
  vi.mocked(callApiWithStatusAt).mockResolvedValue({ status: 200, body: [{ serverName: 'here', workingDirectory: '/p' }] } as never);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.clearAllMocks();
});

const wait = (ms = 0) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
/** Until what was chosen has been waited for and previewed, also where the preview changes what is chosen. */
const settle = async () => {
  for (let i = 0; i < 3; i++) {
    await wait(TYPING_PAUSE_MS);
    await wait();
  }
};
async function mount(thread: Partial<ThreadDetail> = {}, initial?: Parameters<typeof WorkflowStartDialog>[0]['initial']) {
  render(
    <HotkeyProvider>
      <WorkflowStartDialog thread={{ id: 612, projectId: 1, parentId: null, ...thread } as ThreadDetail} open={open} place="here" onClose={close}
        initial={initial} />
    </HotkeyProvider>,
  );
  for (let i = 0; i < 5; i++) await wait();
  // A workflow of several sub-threads is chosen by the person, also where it is the only one.
  // Not there over a start that has had no answer.
  const workflow = screen.queryByRole('combobox', { name: 'Workflow' });
  if (workflow) fireEvent.change(workflow, { target: { value: 'batch' } });
  for (let i = 0; i < 5; i++) await wait();
}
const submit = () => screen.getByRole('button', { name: 'Start' });
const card = (id: number) => [...document.querySelectorAll<HTMLElement>('.batch-item')]
  .find((item) => item.querySelector('.batch-item-title')!.textContent === `Sub ${id}`)!;
const chooser = (id: number) => card(id).querySelector<HTMLInputElement>('.batch-item-choice input')!;
const choose = async (...ids: number[]) => {
  for (const id of ids) fireEvent.click(chooser(id));
  await settle();
};
async function writeRequest() {
  fireEvent.change(screen.getByRole('textbox', { name: /^Request (for this batch|for after the batch)/ }), { target: { value: 'Carry them out' } });
  await settle();
}
const press = async (element: HTMLElement) => {
  await act(async () => { fireEvent.click(element); });
  await wait();
};

describe('choosing the sub-threads', () => {
  it('offers them with why one cannot be chosen, and starts what was chosen', async () => {
    await mount();
    expect(chooser(3)).toBeDisabled();
    expect(within(card(3)).getByText(/A run is at work/)).toBeInTheDocument();
    await writeRequest();
    expect(submit()).toBeDisabled();
    expect(screen.getByText('Choose the sub-threads.')).toBeInTheDocument();
    await choose(1, 2);
    expect(within(card(1)).getByRole('textbox', { name: 'Request for this sub-thread', hidden: true })).toHaveValue('text of 1');
    const summary = screen.getByRole('region', { name: 'Check' });
    expect(within(summary).getByText('2 sub-threads')).toBeInTheDocument();
    expect(within(summary).queryByText('default')).toBeNull();
    expect(within(summary).getByText('Each: Each (2 steps)')).toBeInTheDocument();
    expect(within(summary).getByText('On conflict: Fix (1 step)')).toBeInTheDocument();
    expect(within(summary).getByText('No PR for each sub-thread: one for the whole.')).toBeInTheDocument();
    expect(screen.getByText('2 sub-threads · 2 at once · one PR at the end')).toBeInTheDocument();
    expect(submit()).toBeEnabled();
    // The screen closes as soon as the run is started.
    close.mockImplementationOnce(() => cleanup());
    await press(submit());
    expect(sent()[0]).toMatchObject({ items: [{ threadId: 1, request: 'text of 1', after: [] }, { threadId: 2, request: 'text of 2', after: [] }] });
    expect(localStorage.getItem('azito.workflow.batch.612')).toBeNull();
  });

  it('does not promise a PR where no step after the batch pushes', async () => {
    pushes = false;
    await mount();
    await choose(1);
    expect(screen.getByText('1 sub-thread · 2 at once · no PR')).toBeInTheDocument();
  });

  it('forgets the choice also where a start without an answer turns out to have made the run', async () => {
    startLost = true;
    await mount();
    await writeRequest();
    await choose(1);
    await press(submit());
    cleanup();
    await mount();
    await press(screen.getByRole('button', { name: 'Cancel and go back' }));
    expect(open).toHaveBeenCalled();
    expect(localStorage.getItem('azito.workflow.batch.612')).toBeNull();
  });

  it('says that an added issue already had its sub-thread', async () => {
    vi.mocked(callApiWithStatusAt).mockImplementation((async (route: string) => (route === 'GET /api/projects/:id'
      ? { status: 200, body: { repositories: [{ id: 4, provider: 'github', owner: 'acme', repoName: 'app', name: null }] } }
      : { status: 200, body: [{ serverName: 'here', workingDirectory: '/p' }] })) as never);
    vi.mocked(callApiAt).mockImplementation((async (route: string) => (route === 'GET /api/projects/:id/remote-issues'
      ? { issues: [{ number: 5, title: 'Issue 5', body: 'b', htmlUrl: 'https://github.com/acme/app/issues/5', isPullRequest: false }], hasMore: false }
      : { branches: [] })) as never);
    fromIssue = { threadId: 2, created: false, archived: false };
    await mount();
    await press(screen.getByRole('button', { name: 'Add from issues' }));
    for (let i = 0; i < 4; i++) await wait();
    fireEvent.click(screen.getByRole('checkbox', { name: /Issue 5/ }));
    await press(screen.getByRole('button', { name: /^Add \(1\)/ }));
    await settle();
    expect(within(card(2)).getByText('Using the sub-thread that is already there.')).toBeInTheDocument();
    expect(chooser(2)).toBeChecked();
  });

  it('says the issue a sub-thread was made from', async () => {
    candidates = [candidate(1, { issueNumber: 12 })];
    await mount();
    expect(within(card(1)).getByText('#12')).toBeInTheDocument();
  });

  it('keeps the choice until it starts, and takes out what is no longer there', async () => {
    await mount();
    await choose(1, 2);
    fireEvent.change(within(card(1)).getByRole('textbox', { hidden: true }), { target: { value: 'mine' } });
    cleanup();
    candidates = [candidate(1)];
    await mount();
    await settle();
    expect(within(card(1)).getByRole('textbox', { hidden: true })).toHaveValue('mine');
    expect(screen.getByText('Removed, as they no longer exist: #2')).toBeInTheDocument();
  });

  it('does not offer a circle, and says whose waiting went with what was taken out', async () => {
    await mount();
    await choose(1, 2);
    fireEvent.click(within(card(2)).getByRole('button', { name: 'Request and order' }));
    fireEvent.click(within(card(2)).getByRole('checkbox', { name: 'Sub 1' }));
    fireEvent.click(within(card(1)).getByRole('button', { name: 'Request and order' }));
    expect(within(card(1)).getByRole('checkbox', { name: /Sub 2/ })).toBeDisabled();
    await choose(1);
    expect(screen.getByText('Removed “Sub 1”, so Sub 2 no longer wait for it.')).toBeInTheDocument();
    expect(asked.at(-1)!.items).toEqual([{ threadId: 2, request: 'text of 2', after: [] }]);
  });

  it('waits out what is typed for a sub-thread before asking again', async () => {
    await mount();
    await choose(1);
    const before = asked.length;
    for (const value of ['a', 'ab', 'abc']) {
      fireEvent.change(within(card(1)).getByRole('textbox', { hidden: true }), { target: { value } });
      await wait(TYPING_PAUSE_MS / 4);
    }
    expect(asked).toHaveLength(before);
    await settle();
    expect(asked).toHaveLength(before + 1);
  });

  it('is not moved onto another row by what is added while it is pressed', async () => {
    await mount();
    const first = chooser(1);
    const second = chooser(2);
    fireEvent.pointerDown(first, { pointerId: 1 });
    candidates = [candidate(0), ...candidates];
    act(() => mocks.notify.forEach((notify) => notify(612)));
    await wait(1_000);
    await wait();
    fireEvent.click(second);
    expect(second).not.toBeChecked();
  });

  it('says so on a thread that is itself a sub-thread', async () => {
    await mount({ parentId: 5 });
    expect(screen.getByText(/A sub-thread has no sub-threads of its own/)).toBeInTheDocument();
    // Nothing is left to be chosen or waited for.
    expect(screen.queryByText(/Choose a workflow, a profile/)).toBeNull();
    expect(screen.queryByText(/Checking/)).toBeNull();
    expect(screen.queryByRole('checkbox', { name: 'Sub 1' })).toBeNull();
  });

  it('shows the ways to add where there is no sub-thread', async () => {
    candidates = [];
    await mount();
    expect(screen.getByText(/No sub-threads yet/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Add from issues' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'New subthread' })).toBeInTheDocument();
  });
});

describe('what waits for what', () => {
  it('is said for each with how many go at once, not as groups that go together', async () => {
    await mount();
    await choose(1, 2);
    fireEvent.click(within(card(2)).getByRole('button', { name: 'Request and order' }));
    fireEvent.click(within(card(2)).getByRole('checkbox', { name: 'Sub 1' }));
    await settle();
    const order = screen.getByRole('list', { name: 'What waits for what' });
    expect(within(order).getAllByRole('listitem').map((item) => item.textContent))
      .toEqual(['Waits for nothingSub 1', 'Sub 2After Sub 1']);
    expect(screen.getByText(/2 at a time at most/)).toBeInTheDocument();
  });
});

describe('the batch\'s own request', () => {
  it('is told apart from those of the sub-threads', async () => {
    await mount();
    await choose(1);
    expect(screen.getByRole('textbox', { name: 'Request for this batch (kept with the run)' })).toBeInTheDocument();
  });
});

describe('text written by someone outside', () => {
  it('has to be read for each, as the hub keeps it and as it is sent', async () => {
    external = { 1: 'from outside one', 2: 'from outside two' };
    await mount();
    await writeRequest();
    await choose(1, 2);
    expect(screen.getByText(/\(2 left\)/)).toBeInTheDocument();
    expect(submit()).toBeDisabled();
    for (const box of screen.getAllByRole('checkbox', { name: /I have read/ })) fireEvent.click(box);
    expect(submit()).toBeEnabled();
    // Written over: what is sent, outside text in it, has not been read.
    fireEvent.change(within(card(1)).getByRole('textbox', { hidden: true }), { target: { value: 'from outside one, and more' } });
    await settle();
    expect(screen.getByText(/\(1 left\)/)).toBeInTheDocument();
    expect(within(card(1)).getByText('Request to be sent')).toBeInTheDocument();
    await press(screen.getByRole('button', { name: 'Go to that text' }));
    expect(document.activeElement).toHaveTextContent(/outside/i);
  });
});

describe('the way to the next text to be read', () => {
  it('leads to one that is chosen, before the hub was asked again', async () => {
    external = { 1: 'from outside one', 2: 'from outside two' };
    await mount();
    await writeRequest();
    await choose(1, 2);
    fireEvent.click(chooser(1));
    await press(screen.getByRole('button', { name: 'Go to that text' }));
    expect(card(2)).toContainElement(document.activeElement as HTMLElement);
  });
});

describe('the thread\'s own outside text', () => {
  it('is marked as read while texts of sub-threads are still to be read', async () => {
    ownText = { title: 'Parent', description: 'from outside' };
    external = { 1: 'from outside one' };
    await mount();
    await writeRequest();
    await choose(1);
    const own = screen.getAllByRole('checkbox', { name: /I have read/ }).find((box) => !card(1).contains(box))!;
    fireEvent.click(own);
    expect(own).toBeChecked();
    expect(submit()).toBeDisabled();
  });
});

describe('a carried sub-thread with outside text', () => {
  it('asks for nothing to be read, as nothing of it is run', async () => {
    external = { 1: 'from outside one' };
    previousWorktree = { path: '/w', branch: 'b', serverName: 'here', skipPr: false };
    previous = [{ threadId: 1, title: 'Sub 1', state: 'done', request: 'did 1', after: [] }];
    resume = { 1: { verdict: 'carry', changed: [], choices: ['redo'], worktree: null, laterCommits: null } };
    await mount();
    await writeRequest();
    fireEvent.click(screen.getByRole('radio', { name: /continue/i }));
    await settle();
    expect(screen.queryByRole('checkbox', { name: /I have read/ })).toBeNull();
    expect(submit()).toBeEnabled();
  });
});

describe('what would run changes while it is looked at', () => {
  it('marks only the sub-thread that changed', async () => {
    external = { 1: 'before' };
    await mount();
    await writeRequest();
    await choose(1, 2);
    fireEvent.click(screen.getByRole('checkbox', { name: /I have read/ }));
    external = { 1: 'after' };
    act(() => mocks.notify.forEach((notify) => notify(1)));
    await wait(1_000);
    await settle();
    expect(card(1)).toHaveAttribute('data-marked');
    expect(card(2)).not.toHaveAttribute('data-marked');
    expect(submit()).toBeDisabled();
  });
});

describe('a sub-thread whose text is changed elsewhere', () => {
  const rewrite = async (id: number, description: string) => {
    candidates = candidates.map((each) => (each.threadId === id ? { ...each, description } : each));
    act(() => mocks.notify.forEach((notify) => notify(id)));
    await wait(1_000);
    await settle();
  };

  it('is shown with the new text, and nothing starts until it was seen', async () => {
    await mount();
    await writeRequest();
    await choose(1, 2);
    await rewrite(1, 'something else');
    expect(card(1)).toHaveAttribute('data-marked');
    expect(card(2)).not.toHaveAttribute('data-marked');
    expect(within(card(1)).getByRole('textbox')).toHaveValue('something else');
    expect(submit()).toBeDisabled();
    await press(within(card(1)).getByRole('button', { name: 'I have seen it' }));
    await settle();
    expect(submit()).toBeEnabled();
  });

  it('is noticed while something is typed for another one', async () => {
    await mount();
    await writeRequest();
    await choose(1, 2);
    candidates = candidates.map((each) => (each.threadId === 1 ? { ...each, description: 'something else' } : each));
    act(() => mocks.notify.forEach((notify) => notify(1)));
    fireEvent.click(within(card(2)).getByRole('button', { name: 'Request and order' }));
    fireEvent.change(within(card(2)).getByRole('textbox'), { target: { value: 'typed' } });
    await wait(1_000);
    await settle();
    expect(card(1)).toHaveAttribute('data-marked');
    expect(submit()).toBeDisabled();
  });

  it('is noticed when the screen is opened again', async () => {
    await mount();
    await choose(1);
    cleanup();
    candidates = candidates.map((each) => (each.threadId === 1 ? { ...each, description: 'something else' } : each));
    await mount();
    await writeRequest();
    expect(card(1)).toHaveAttribute('data-marked');
    expect(submit()).toBeDisabled();
  });

  it('does not ask to look again for what the person types for a carried one', async () => {
    previousWorktree = { path: '/w', branch: 'b', serverName: 'here', skipPr: false };
    previous = [{ threadId: 1, title: 'Sub 1', state: 'done', request: 'did 1', after: [] }];
    await mount();
    await writeRequest();
    // What the hub says of it follows from what is typed.
    resumeOf = (request) => ({ verdict: 'carry', changed: request === 'did 1' ? [] : ['fingerprint'], choices: ['redo'], worktree: null, laterCommits: null });
    fireEvent.click(screen.getByRole('radio', { name: /continue/i }));
    await settle();
    fireEvent.click(within(card(1)).getByRole('button', { name: 'Request and order' }));
    const box = within(card(1)).getByRole('textbox');
    box.focus();
    fireEvent.change(box, { target: { value: 'did 1, and more' } });
    await settle();
    expect(document.activeElement).toBe(box);
    expect(screen.queryByRole('button', { name: 'I have seen it' })).toBeNull();
    expect(submit()).toBeEnabled();
  });
});

describe('outside text that is changed elsewhere', () => {
  const rewrite = async (id: number, text: string, noticeOf = id) => {
    external = { ...external, [id]: text };
    candidates = candidates.map((each) => (each.threadId === id ? { ...each, description: text } : each));
    act(() => mocks.notify.forEach((notify) => notify(noticeOf)));
    await wait(1_000);
    await settle();
  };
  const read = () => fireEvent.click(within(card(1)).getByRole('checkbox', { name: /I have read/ }));

  beforeEach(() => {
    external = { 1: 'before' };
    candidates = [candidate(1, { description: 'before' }), candidate(2)];
  });

  it('asks for one look: reading it all', async () => {
    await mount();
    await writeRequest();
    await choose(1);
    read();
    await rewrite(1, 'after');
    expect(submit()).toBeDisabled();
    read();
    await wait();
    expect(screen.queryByRole('button', { name: 'I have seen it' })).toBeNull();
    expect(submit()).toBeEnabled();
  });

  it('is read again also where the request was rewritten and the notice was of another sub-thread', async () => {
    await mount();
    await writeRequest();
    await choose(1);
    fireEvent.click(within(card(1)).getByRole('button', { name: 'Request and order' }));
    fireEvent.change(within(card(1)).getByRole('textbox'), { target: { value: 'mine' } });
    await settle();
    read();
    await rewrite(1, 'after', 2);
    expect(within(card(1)).getByText('after')).toBeInTheDocument();
    expect(within(card(1)).getByRole('checkbox', { name: /I have read/ })).not.toBeChecked();
    expect(submit()).toBeDisabled();
  });
});

describe('what is said about what does not happen or need not be chosen', () => {
  it('says that a rewritten request of a carried one does not run', async () => {
    previousWorktree = { path: '/w', branch: 'b', serverName: 'here', skipPr: false };
    previous = [{ threadId: 1, title: 'Sub 1', state: 'done', request: 'did 1', after: [] }];
    resume = { 1: { verdict: 'carry', changed: [], choices: ['redo'], worktree: null, laterCommits: null } };
    await mount();
    fireEvent.click(screen.getByRole('radio', { name: /continue/i }));
    await settle();
    expect(screen.queryByText(/will not run as it is/)).toBeNull();
    fireEvent.click(within(card(1)).getByRole('button', { name: 'Request and order' }));
    fireEvent.change(within(card(1)).getByRole('textbox'), { target: { value: 'something new' } });
    expect(within(card(1)).getByText(/will not run as it is/)).toBeInTheDocument();
  });

  it('offers no choice about a PR where no step would make one', async () => {
    pushes = false;
    await mount();
    await choose(1);
    expect(screen.queryByRole('checkbox', { name: /Do not create a PR/ })).toBeNull();
  });

  it('asks to look, not to put right, where only a text changed', async () => {
    await mount();
    await writeRequest();
    await choose(1);
    candidates = candidates.map((each) => (each.threadId === 1 ? { ...each, description: 'else' } : each));
    act(() => mocks.notify.forEach((notify) => notify(1)));
    await wait(1_000);
    await settle();
    expect(screen.getByText('1 thing has to be looked at.')).toBeInTheDocument();
  });
});

describe('the problems', () => {
  it('are counted beside the button, with the way to the first', async () => {
    problems = [{ stepId: null, code: 'item_run_active', message: 'at work', threadId: 2 }];
    await mount();
    await writeRequest();
    await choose(1, 2);
    expect(screen.getByText('1 thing has to be put right.')).toBeInTheDocument();
    await press(screen.getByRole('button', { name: 'Go there' }));
    expect(document.activeElement).toBe(card(2));
  });

  it('are said on the sub-thread they are of, and the others above', async () => {
    problems = [
      { stepId: null, code: 'item_run_active', message: 'at work', threadId: 1 },
      { stepId: null, code: 'previous_batch_unsettled', message: 'not over', detail: 'running', threadId: 3 },
    ];
    await mount();
    await choose(1);
    expect(within(card(1)).getByText(/A run is at work/)).toBeInTheDocument();
    await press(screen.getByRole('button', { name: 'Open “Sub 3”' }));
    expect(close).toHaveBeenCalled();
    expect(mocks.navigate).toHaveBeenCalledWith(expect.anything(), { state: { openThread: { threadId: 3, title: 'Sub 3', focus: true } } });
  });
});

describe('going on from the batch before', () => {
  const carried = (more: Partial<Resume> = {}): Resume => (
    { verdict: 'carry', changed: [], choices: ['carry', 'redo'], worktree: null, laterCommits: null, ...more }
  );

  beforeEach(() => {
    previousWorktree = { path: '/w', branch: 'b', serverName: 'here', skipPr: false };
    previous = [
      { threadId: 1, title: 'Sub 1', state: 'done', request: 'did 1', after: [] },
      { threadId: 2, title: 'Sub 2', state: 'running', request: 'did 2', after: [1] },
    ];
  });

  const goOn = async () => {
    fireEvent.click(screen.getByRole('radio', { name: /continue/i }));
    await settle();
  };

  it('takes in what the batch before had, with what it asked', async () => {
    resume = { 1: carried(), 2: carried({ verdict: 'continue', choices: ['continue'] }) };
    await mount();
    await goOn();
    expect(asked.at(-1)!.items).toEqual([{ threadId: 1, request: 'did 1', after: [] }, { threadId: 2, request: 'did 2', after: [1] }]);
    expect(within(card(1)).getByText('Already done')).toBeInTheDocument();
    expect(within(card(2)).getByText('Go on', { selector: '.batch-resume-head *' })).toBeInTheDocument();
  });

  it('says how much waits to be chosen, offers only what may be chosen, and only the notes that apply', async () => {
    resume = {
      1: carried({
        verdict: 'choose', changed: ['ran_since'], laterCommits: 2,
        worktree: { branch: 'b1', baseBranch: 'side', commits: 3, otherBase: true },
      }),
    };
    await mount();
    await goOn();
    expect(screen.getByText('1 sub-thread needs your choice.')).toBeInTheDocument();
    const one = within(card(1));
    expect(one.getByText('It has run since.')).toBeInTheDocument();
    expect(one.getByText('3 commits will be brought in.')).toBeInTheDocument();
    expect(one.getByText('It started from another branch (side).')).toBeInTheDocument();
    expect(one.getByText(/2 commits were made after it/)).toBeInTheDocument();
    expect(one.getByRole('button', { name: 'Run again' })).toBeInTheDocument();
    expect(one.queryByRole('button', { name: 'Go on' })).toBeNull();
    fireEvent.click(one.getByRole('button', { name: 'Run again' }));
    await settle();
    expect(asked.at(-1)!.items![0]).toMatchObject({ threadId: 1, previous: 'redo' });
  });

  it('leaves out what the person removes, with the waiting for it, and keeps it out', async () => {
    resume = { 1: carried(), 2: carried({ verdict: 'continue', choices: ['continue'] }) };
    await mount();
    await goOn();
    fireEvent.click(within(card(1)).getByRole('button', { name: 'Remove' }));
    await settle();
    expect(asked.at(-1)!.items).toEqual([{ threadId: 2, request: 'did 2', after: [] }]);
    // Chosen again, it does not bring the waiting back.
    await choose(1);
    expect(asked.at(-1)!.items).toEqual([{ threadId: 1, request: 'did 1', after: [] }, { threadId: 2, request: 'did 2', after: [] }]);
  });

  it('names doing a finished one again as on top of its work, and says what stays when it is removed', async () => {
    resume = { 1: carried({ verdict: 'continue', choices: ['redo'] }), 2: carried({ verdict: 'continue', choices: [] }) };
    await mount();
    await goOn();
    expect(within(card(1)).getByText('Do again on the earlier work')).toBeInTheDocument();
    expect(within(card(2)).queryByRole('button', { name: 'Go on' })).toBeNull();
    fireEvent.click(within(card(1)).getByRole('button', { name: 'Remove' }));
    await settle();
    expect(within(card(1)).getByText('What was brought in before stays on the branch.')).toBeInTheDocument();
  });

  it.each([['merge', 'Only bring in'], ['new', 'Start anew']] as const)('says %s in words', async (verdict, words) => {
    resume = { 1: carried({ verdict, choices: ['redo'] }) };
    await mount();
    await goOn();
    expect(within(card(1)).getByText(words)).toBeInTheDocument();
  });
});

it('says a PR is not checked, not that none is made, where a step after the batch writes and none pushes', async () => {
  pushes = false;
  const answer = vi.mocked(callApiWithStatus).getMockImplementation()!;
  vi.mocked(callApiWithStatus).mockImplementation((async (route: string, input?: { body?: WorkflowRunRequest }) => {
    if (route !== 'POST /api/threads/:id/workflow-runs/preview') return answer(route as never, input as never);
    const shown = preview(input!.body!);
    return { status: 200, body: { ...shown, steps: [...shown.steps, step('after')] } };
  }) as never);
  await mount();
  await writeRequest();
  await choose(1);
  expect(screen.getByText('The hub checks no PR. The agent may open one.')).toBeInTheDocument();
  expect(screen.queryByText('No PR is created.')).toBeNull();
});

describe('going on from a run', () => {
  const initial = { workflow: 'batch', workspace: 'continue' as const, request: 'Carry them on', profile: 'std', items: [{ threadId: 1, after: [] }, { threadId: 2, after: [1] }] };
  const request = () => screen.getByRole('textbox', { name: /^Request (for this batch|for after the batch)/ });
  const profiles = (...names: string[]) => {
    const answer = vi.mocked(callApiWithStatus).getMockImplementation()!;
    vi.mocked(callApiWithStatus).mockImplementation((async (route: string, input: never) => (route === 'GET /api/execution-profiles'
      ? { status: 200, body: names.map((name) => ({ name, label: name })) } : answer(route as never, input))) as never);
  };
  beforeEach(() => { localStorage.clear(); previousWorktree = { path: '/w', branch: 'b', serverName: 'here', skipPr: false }; });

  it('puts in its request and its profile, and says which request that is', async () => {
    profiles('other', 'std');
    await mount({}, initial);
    await settle();
    expect(request()).toHaveValue('Carry them on');
    expect(screen.getByText('This is the request of the run before.')).toBeInTheDocument();
    expect(screen.getByRole('combobox', { name: 'Default execution profile' })).toHaveValue('std');
    expect(asked.at(-1)!.items!.map((item) => item.threadId)).toEqual([1, 2]);
  });

  it('keeps what was being written, and says so', async () => {
    saveDraft(workflowDraftKey(612), 'Half written');
    await mount({}, initial);
    expect(request()).toHaveValue('Half written');
    expect(screen.getByText('This is the request you were writing, not that of the run before.')).toBeInTheDocument();
  });

  it('asks for a profile where that one is gone, with the sub-threads of the run still chosen', async () => {
    profiles('other');
    await mount({}, initial);
    await settle();
    expect(screen.getByRole('combobox', { name: 'Default execution profile' })).toHaveValue('');
    expect(screen.getByText('The profile of the run before, “std”, is not there any more. Choose one.')).toBeInTheDocument();
    expect([chooser(1).checked, chooser(2).checked, chooser(3).checked]).toEqual([true, true, false]);
    expect(asked).toEqual([]);
  });

  it('leaves out a sub-thread that cannot be chosen now, with why', async () => {
    await mount({}, { ...initial, items: [{ threadId: 1, after: [] }, { threadId: 3, after: [] }] });
    await settle();
    expect([chooser(1).checked, chooser(3).checked]).toEqual([true, false]);
    expect(within(card(3)).getByText(/A run is at work/)).toBeInTheDocument();
  });

  it('says which sub-threads of the run are no longer there, and whose waiting went with them', async () => {
    await mount({}, { ...initial, items: [{ threadId: 9, after: [] }, { threadId: 2, after: [9] }] });
    await settle();
    expect(screen.getByText('Removed, as they no longer exist: #9')).toBeInTheDocument();
    expect(screen.getByText('No longer waiting for them: Sub 2')).toBeInTheDocument();
    expect(chooser(2).checked).toBe(true);
  });

  it('still asks to read what someone outside wrote', async () => {
    ownText = { title: 'Outside', description: 'Do this' };
    await mount({}, initial);
    await settle();
    expect(submit()).toBeDisabled();
  });
});
