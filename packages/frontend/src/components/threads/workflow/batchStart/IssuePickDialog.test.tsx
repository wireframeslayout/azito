// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import i18n from '../../../../i18n';
import { callApiAt, callApiWithStatus, callApiWithStatusAt } from '../../../../api/contractClient';
import { HotkeyProvider } from '../../../../hooks/useHotkeys';
import IssuePickDialog from './IssuePickDialog';

vi.mock('../../../../api/contractClient', () => ({
  callApiWithStatus: vi.fn(), callApiWithStatusAt: vi.fn(), callApiAt: vi.fn(),
  contractPathAt: (_key: string, path: string) => path,
}));

const issue = (number: number, title = `Issue ${number}`) => ({
  number, title, body: `body ${number}`, htmlUrl: `https://github.com/acme/app/issues/${number}`, isPullRequest: false,
});

/** By issue number, the answers its adding gets, the last one again and again. */
let answers: Record<number, Array<{ status: number; body: unknown } | Error>>;
const added = vi.fn();
const close = vi.fn();
const openThread = vi.fn();
const bodies = () => vi.mocked(callApiWithStatus).mock.calls.map(([, input]) => (input as { body: { url: string } }).body.url);

beforeEach(async () => {
  await i18n.changeLanguage('en');
  vi.useFakeTimers();
  answers = {};
  vi.mocked(callApiWithStatusAt).mockResolvedValue({ status: 200, body: { repositories: [{ id: 4, provider: 'github', owner: 'acme', repoName: 'app', name: null }] } } as never);
  vi.mocked(callApiAt).mockImplementation((async () => ({ issues: [issue(1), issue(2)], hasMore: false })) as never);
  vi.mocked(callApiWithStatus).mockImplementation((async (_route: string, input: { body: { url: string } }) => {
    const queue = answers[Number(input.body.url.split('/').pop())];
    const answer = queue.length > 1 ? queue.shift()! : queue[0];
    if (answer instanceof Error) throw answer;
    return answer;
  }) as never);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.clearAllMocks();
});

const wait = (ms = 0) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const made = (threadId: number, more: object = {}) => ({ status: 200, body: { threadId, created: true, archived: false, ...more } });
async function mount() {
  render(
    <HotkeyProvider>
      <IssuePickDialog threadId={612} projectId={1} onAdded={added} onOpenThread={openThread} onClose={close} />
    </HotkeyProvider>,
  );
  for (let i = 0; i < 4; i++) await wait();
}
const tick = (name: RegExp) => fireEvent.click(screen.getByRole('checkbox', { name }));
const press = async (name: RegExp) => {
  await act(async () => { fireEvent.click(screen.getByRole('button', { name })); });
  await wait();
};

it('adds what was chosen one by one, with the issue\'s text, and closes', async () => {
  answers = { 1: [made(11)], 2: [made(12, { created: false })] };
  await mount();
  tick(/Issue 1/);
  tick(/Issue 2/);
  await press(/Add \(2\)/);
  expect(added.mock.calls).toEqual([[11, false], [12, true]]);
  expect(vi.mocked(callApiWithStatus).mock.calls[0][2]?.signal).toBeInstanceOf(AbortSignal);
  expect(vi.mocked(callApiWithStatus).mock.calls[0][1]).toEqual({
    params: { id: '612' }, body: { url: 'https://github.com/acme/app/issues/1', title: 'Issue 1', body: 'body 1' },
  });
  expect(close).toHaveBeenCalled();
});

it('says what was not made, and adds only that again', async () => {
  answers = { 1: [made(11)], 2: [new Error('lost'), made(12)] };
  await mount();
  tick(/Issue 1/);
  tick(/Issue 2/);
  await press(/Add \(2\)/);
  expect(screen.getByText(/No answer/)).toBeInTheDocument();
  expect(screen.getByText('Added.')).toBeInTheDocument();
  expect(close).not.toHaveBeenCalled();
  await press(/Add \(1\)/);
  expect(bodies().map((url) => url.split('/').pop())).toEqual(['1', '2', '2']);
  expect(close).toHaveBeenCalled();
});

it('leads to the archived sub-thread of an issue instead of choosing it', async () => {
  answers = { 1: [made(11, { created: false, archived: true })] };
  await mount();
  tick(/Issue 1/);
  await press(/Add \(1\)/);
  expect(added).not.toHaveBeenCalled();
  await press(/^Open$/);
  expect(openThread).toHaveBeenCalledWith(11, 'Issue 1');
  // Also once it is unticked.
  openThread.mockClear();
  tick(/Issue 1/);
  await press(/^Open$/);
  expect(openThread).toHaveBeenCalledWith(11, 'Issue 1');
});

it('shows nothing of an earlier search under a new one', async () => {
  const held: Array<(value: unknown) => void> = [];
  await mount();
  vi.mocked(callApiAt).mockImplementation((() => new Promise((resolve) => held.push(resolve))) as never);
  const search = screen.getByRole('textbox', { name: 'Search issues' });
  fireEvent.change(search, { target: { value: 'old' } });
  await wait(300);
  fireEvent.change(search, { target: { value: 'new' } });
  await wait(300);
  await act(async () => held[1]({ issues: [issue(5, 'found for new')] }));
  await act(async () => held[0]({ issues: [issue(6, 'found for old')] }));
  expect(screen.getByText(/found for new/)).toBeInTheDocument();
  expect(screen.queryByText(/found for old/)).toBeNull();
});

it('reads on past a page of nothing but pull requests', async () => {
  vi.mocked(callApiAt).mockImplementation((async (_route: string, path: string) => (path.includes('page=1&')
    ? { issues: [{ ...issue(7), isPullRequest: true }], hasMore: true }
    : { issues: [issue(8)], hasMore: false })) as never);
  await mount();
  await wait();
  expect(screen.getByText('Issue 8')).toBeInTheDocument();
  expect(screen.queryByText('No issues.')).toBeNull();
});

it('keeps what was chosen on the screen under a search that does not find it', async () => {
  await mount();
  tick(/Issue 1/);
  vi.mocked(callApiAt).mockImplementation((async () => ({ issues: [issue(5)] })) as never);
  fireEvent.change(screen.getByRole('textbox', { name: 'Search issues' }), { target: { value: 'five' } });
  await wait(300);
  await wait();
  expect(screen.getByRole('list', { name: 'Chosen issues' })).toHaveTextContent('Issue 1');
  expect(screen.getByRole('checkbox', { name: /Issue 1/ })).toBeChecked();
});
