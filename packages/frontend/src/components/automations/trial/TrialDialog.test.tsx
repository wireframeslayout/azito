// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import i18n from '../../../i18n';
import { callApiWithStatus, callApiWithStatusAt } from '../../../api/contractClient';
import { aFire, automation, previewOf } from '../testAutomations';
import { HotkeyProvider } from '../../../hooks/useHotkeys';
import TrialDialog from './TrialDialog';

const mocks = vi.hoisted(() => ({ openThread: vi.fn(), openActions: vi.fn(), requestOpen: vi.fn() }));
vi.mock('../../../api/contractClient', () => ({ callApiWithStatus: vi.fn(), callApiWithStatusAt: vi.fn(), contractPathAt: (_route: string, path: string) => path }));
vi.mock('../../../hooks/useToast', () => ({ useToast: () => ({ showToast: vi.fn() }) }));
vi.mock('../../actions/useWaitingItems', () => ({ useActionStore: () => ({ requestOpen: mocks.requestOpen }) }));
vi.mock('../../frame/next/useOpenThread', () => ({ useOpenThread: () => mocks.openThread }));
vi.mock('../../frame/next/useOpenActions', () => ({ useOpenActions: () => mocks.openActions }));

const issues = automation({ target: { kind: 'issues', repositoryId: 2, labels: ['auto'], allowedAuthors: [] } });
const preview = (text = 'Please fix it', fingerprint = 'a') => {
  const { workflow, steps, target, issueRepository, contents, problems } = previewOf();
  return {
    automation: issues, workflow, steps, target, issueRepository, contents, problems, number: 2, fingerprint: fingerprint.repeat(64),
    issue: { number: 8, title: 'Broken link', author: 'ann', url: null, text, notes: ['closed'] },
  };
};
const api = vi.mocked(callApiWithStatus);
const sent = (route: string) => (api.mock.calls as unknown as [string, { body: Record<string, unknown> }][]).filter(([called]) => called === route).map(([, input]) => input.body);
let answers: { preview: () => unknown; start: () => Promise<unknown> };

beforeEach(async () => {
  await i18n.changeLanguage('en');
  answers = {
    preview: () => ({ status: 200, body: preview() }),
    start: async () => ({ status: 201, body: { fire: aFire(2, { childThreadId: 30 }) } }),
  };
  api.mockImplementation((async (route: string) => (route.endsWith('/trial/preview') ? answers.preview() : answers.start())) as never);
  vi.mocked(callApiWithStatusAt).mockResolvedValue({ status: 200, body: { issues: [{ number: 8, title: 'Broken link' }] } } as never);
});
afterEach(() => { cleanup(); vi.clearAllMocks(); });

const click = (element: Element) => act(async () => { fireEvent.click(element); });
const button = (name: string) => screen.getByRole('button', { name }) as HTMLButtonElement;
const check = () => screen.getByRole('checkbox') as HTMLInputElement;
async function pickIssue() {
  render(<HotkeyProvider><TrialDialog automation={issues} onClose={vi.fn()} onGo={vi.fn()} /></HotkeyProvider>);
  await act(async () => {});
  await act(async () => { fireEvent.change(screen.getByRole('combobox'), { target: { value: '8' } }); });
}

describe('trying once', () => {
  it('shows the whole issue and what it acts on, and starts only once the text is said to be read', async () => {
    await pickIssue();
    for (const words of ['A try really pushes', 'View this number', 'Please fix it', 'This issue is closed.', 'A tried issue is still taken later']) {
      expect(document.body).toHaveTextContent(words);
    }
    expect(button('Try').disabled).toBe(true);
    await click(check());
    await click(button('Try'));
    expect(sent('POST /api/automations/:id/trial')).toMatchObject([{ issue: 8, fingerprint: 'a'.repeat(64) }]);
    await click(button('Open the run'));
    expect(mocks.openThread).toHaveBeenCalledWith({ threadId: 30, focus: true, showRun: 202 });
  });

  it('shows the request the fingerprint is of, not the one the screen held', async () => {
    const saved = (request: string) => automation({ target: { kind: 'fixed', request } });
    const of = (request: string, fingerprint: string) => ({ ...preview('', fingerprint), issue: null, automation: saved(request) });
    answers.preview = () => ({ status: 200, body: of('Delete the old files', 'a') });
    answers.start = async () => ({ status: 409, body: { error: 'x', code: 'workflow_changed', preview: of('Delete every file', 'b') } });
    // What was read before another screen saved the request.
    render(<HotkeyProvider><TrialDialog automation={saved('Look for old files')} onClose={vi.fn()} onGo={vi.fn()} /></HotkeyProvider>);
    await act(async () => {});
    expect(document.body).toHaveTextContent('Delete the old files');
    expect(document.body).not.toHaveTextContent('Look for old files');
    await click(button('Try'));
    const changes = screen.getByRole('list', { name: 'Request' });
    expect(changes).toHaveTextContent('Delete every file');
    expect(button('Try').disabled).toBe(true);
    await click(button('I have checked'));
    expect(button('Try').disabled).toBe(false);
  });

  it('leaves out who needs no approval, and warns by whether anything is pushed', async () => {
    const authors = automation({ target: { kind: 'issues', repositoryId: 2, labels: ['auto'], allowedAuthors: [{ provider: 'github', host: 'github.com', userId: 1, kind: 'user', login: 'bob' }] } });
    const quiet = preview().contents!;
    answers.preview = () => ({ status: 200, body: { ...preview(), automation: authors, contents: { ...quiet, steps: [{ id: 'plan', label: 'Plan' }] } } });
    await pickIssue();
    expect(document.body).toHaveTextContent('A try really runs commands and changes files');
    expect(document.body).not.toHaveTextContent('bob');
  });

  it('asks to read again when the issue changed just before', async () => {
    answers.start = async () => ({ status: 409, body: { error: 'x', code: 'workflow_changed', preview: preview('New words', 'b') } });
    await pickIssue();
    await click(check());
    await click(button('Try'));
    expect(document.body).toHaveTextContent('The issue text changed');
    expect(document.body).toHaveTextContent('New words');
    expect(check().checked).toBe(false);
    expect(button('Try').disabled).toBe(true);
  });

  it('sends the same request again where no answer came', async () => {
    let tries = 0;
    answers.start = async () => {
      if (tries++ === 0) throw new Error('lost');
      return { status: 201, body: { fire: aFire(2) } };
    };
    await pickIssue();
    await click(check());
    await click(button('Try'));
    expect(document.body).toHaveTextContent('Sending again does not run it twice');
    await click(button('Send again'));
    const [first, second] = sent('POST /api/automations/:id/trial');
    expect(second.requestId).toBe(first.requestId);
    expect(document.body).toHaveTextContent('Started #2');
  });

  it('says why an issue with a run not ended cannot be tried, with the way to that run', async () => {
    answers.preview = () => ({ status: 409, body: { error: 'x', code: 'issue_has_open_fire', fire: aFire(1, { state: 'waiting_approval' }) } });
    await pickIssue();
    expect(document.body).toHaveTextContent('A run of this issue has not ended');
    await click(button('Go to run #1'));
    expect(mocks.requestOpen).toHaveBeenCalledWith({ source: 'automation_fire', id: '1' }, 7);
  });

  it('runs a fire again on the whole text, whoever wrote it', async () => {
    render(<HotkeyProvider><TrialDialog automation={issues} rerun={aFire(5)} onClose={vi.fn()} onGo={vi.fn()} /></HotkeyProvider>);
    await act(async () => {});
    expect(sent('POST /api/automations/:id/trial/preview')).toEqual([{ rerunOf: 5 }]);
    expect(document.body).toHaveTextContent('whoever wrote it');
    expect(document.body).not.toHaveTextContent('still taken later');
    expect(button('Run again').disabled).toBe(true);
  });
});
