import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import TaskPanel from './TaskPanel';
import { HotkeyProvider } from '../../hooks/useHotkeys';

const mocks = vi.hoisted(() => ({ api: vi.fn() }));
vi.mock('../../api/client', () => ({ api: mocks.api, apiWithStatus: vi.fn() }));
vi.mock('react-i18next', async (importOriginal) => {
  const t = (key: string) => key;
  return { ...await importOriginal<typeof import('react-i18next')>(), useTranslation: () => ({ t, i18n: { language: 'ja' } }) };
});
vi.mock('../../hooks/useToast', () => ({ useToast: () => ({ showToast: vi.fn() }) }));
vi.mock('../../hooks/useConfirm', () => ({ useConfirm: () => async () => true }));
vi.mock('../../hooks/useNotificationChannel', () => ({ useNotificationChannel: () => ({ connected: false }) }));
vi.mock('../../hooks/useAgentActivity', () => ({ useAgentActivity: () => ({ windowIndicator: () => null, findFinished: () => undefined, entries: new Map() }) }));
vi.mock('../../hooks/useWorkspaceTargets', () => ({ useWorkspaceTargets: () => ({ setFocusedTarget: () => {} }) }));
vi.mock('../../hooks/useUnitTypes', () => ({ useUnitTypes: () => ({ unitTypes: [] }), findUnitType: () => undefined }));
vi.mock('../../hooks/useServerStatuses', () => ({ useServerStatuses: () => ({ servers: [], statuses: {}, serversError: null }) }));
vi.mock('../TaskLogView', () => ({ default: () => null }));
vi.mock('../TerminalContainer', () => ({ TerminalContainer: () => null }));
vi.mock('../BrowserView', () => ({ default: () => null }));

const questions = JSON.stringify([{ text: 'Which?', type: 'text' }, { text: 'Pick', type: 'select', options: ['a', 'b'] }]);
const task = (id: number, status: string) => ({ id, title: `task ${id}`, status, unitId: 5, projectId: 1, pendingQuestions: questions, description: '' });

const sent = (part: string) => mocks.api.mock.calls.filter(([path]) => String(path).includes(part)).map(([, o]) => JSON.parse((o as RequestInit).body as string));

function renderTwo(status: string) {
  const tasks = [task(1, status), task(2, status)];
  mocks.api.mockImplementation(async (path: string, options?: RequestInit) => {
    if (options?.method) return {};
    const match = /^\/tasks\/(\d+)$/.exec(path);
    return match ? { ...tasks[Number(match[1]) - 1], windows: [] } : [];
  });
  const panel = (id: number) => (
    <section aria-label={`panel ${id}`}>
      <TaskPanel taskId={id} allUnits={[{ id: 5, name: 'u' } as never]} tasks={tasks as never} allTasks={tasks as never} projects={[]} sessionData={{}}
        executeTask={vi.fn()} stopTask={vi.fn()} onRefresh={vi.fn()} />
    </section>
  );
  render(<HotkeyProvider>{panel(1)}{panel(2)}</HotkeyProvider>);
  return (id: number) => within(screen.getByRole('region', { name: `panel ${id}` }));
}

beforeEach(() => {
  mocks.api.mockReset();
  localStorage.clear();
  Element.prototype.scrollIntoView = vi.fn();
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  window.matchMedia = ((query: string) => ({ matches: false, media: query, addEventListener: vi.fn(), removeEventListener: vi.fn() })) as unknown as typeof window.matchMedia;
});

it('sends the plan feedback typed in this task, not in another task tab', async () => {
  const panel = renderTwo('phase_review');
  await act(async () => {});
  fireEvent.change(panel(1).getByPlaceholderText('planReview.placeholder'), { target: { value: 'for task 1' } });
  fireEvent.change(panel(2).getByPlaceholderText('planReview.placeholder'), { target: { value: 'for task 2' } });
  await act(async () => { fireEvent.click(panel(2).getByRole('button', { name: 'planReview.approve' })); });
  expect(sent('approve-plan')).toEqual([{ taskId: 2, approved: true, feedback: 'for task 2' }]);
  expect(panel(1).getByPlaceholderText('planReview.placeholder')).toHaveValue('for task 1');
});

it('sends the answers typed in this task, not in another task tab', async () => {
  const panel = renderTwo('waiting_input');
  await act(async () => {});
  for (const id of [1, 2]) {
    fireEvent.change(panel(id).getByPlaceholderText('questions.answerPlaceholder'), { target: { value: `answer ${id}` } });
    fireEvent.change(panel(id).getByPlaceholderText('questions.additionalCommentsPlaceholder'), { target: { value: `note ${id}` } });
  }
  fireEvent.change(panel(2).getByDisplayValue('a'), { target: { value: '1' } });
  await act(async () => { fireEvent.click(panel(2).getByRole('button', { name: 'questions.submitAnswers' })); });
  expect(sent('/tasks/2/answer')).toEqual([{ answers: [{ index: 0, value: 'answer 2' }, { index: 1, value: 1 }], additionalComment: 'note 2' }]);
});
