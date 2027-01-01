// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import i18n from '../../../i18n';
import { callApiWithStatus } from '../../../api/contractClient';
import { HotkeyProvider } from '../../../hooks/useHotkeys';
import { automation, contents, previewOf } from '../testAutomations';
import AutomationReviewDialog from './AutomationReviewDialog';

const mocks = vi.hoisted(() => ({ toast: vi.fn() }));
vi.mock('../../../api/contractClient', () => ({ callApiWithStatus: vi.fn() }));
vi.mock('../../../hooks/useToast', () => ({ useToast: () => ({ showToast: mocks.toast }) }));

const props = { onClose: vi.fn(), onEnabled: vi.fn(), onGo: vi.fn() };
let previews: Array<() => Promise<{ status: number; body: unknown }>>;
let enable: () => { status: number; body: unknown };
const read = (view: ReturnType<typeof previewOf>) => async () => ({ status: 200, body: view });

beforeEach(async () => {
  await i18n.changeLanguage('en');
  previews = [read(previewOf())];
  enable = () => ({ status: 200, body: automation({ enabled: true }) });
  vi.mocked(callApiWithStatus).mockImplementation((async (route: string) => (
    route === 'POST /api/automations/:id/preview' ? (previews.length > 1 ? previews.shift()! : previews[0])() : enable()
  )) as never);
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const show = async () => {
  await act(async () => { render(<HotkeyProvider><AutomationReviewDialog automation={automation()} {...props} /></HotkeyProvider>); });
};
const button = () => screen.getByRole('button', { name: 'Turn on' }) as HTMLButtonElement;
const press = (name: string) => act(async () => fireEvent.click(screen.getByRole('button', { name })));

it('says what it waits for, and shows nothing to turn on before it has read', async () => {
  previews = [() => new Promise(() => {})];
  await show();
  expect(screen.getByText(/Reading the workflow, skills, modules and repository issues/)).toBeTruthy();
  expect(button().disabled).toBe(true);
});

it('can be asked again when reading failed', async () => {
  previews = [async () => ({ status: 500, body: { error: 'boom' } }), read(previewOf())];
  await show();
  expect(screen.getByText('The contents could not be read')).toBeTruthy();
  await press('Try again');
  expect(button().disabled).toBe(false);
});

it('leads with when, what, permissions and what acts outside, and draws a long text only when opened', async () => {
  previews = [read(previewOf({ contents: contents('long text\n'.repeat(5000)) }))];
  await show();
  expect(screen.getByText('std: runs commands without checking')).toBeTruthy();
  expect(screen.getByText('A step pushes and opens a pull request')).toBeTruthy();
  expect(screen.queryByText(/long text/)).toBeNull();
  const fold = screen.getByText('Skill plan-skill').closest('details')!;
  await act(async () => { fold.open = true; fireEvent(fold, new Event('toggle')); });
  expect(screen.getByText(/long text/)).toBeTruthy();
});

it('cannot be turned on with problems, each leading to where it is put right', async () => {
  previews = [read(previewOf({ fingerprint: null, problems: [{ stepId: null, code: 'trigger_not_allowed', message: 'x', detail: 'trigger.kind' }, { stepId: null, code: 'server_required', message: 'y' }] }))];
  await show();
  expect(button().disabled).toBe(true);
  expect(screen.queryByText('trigger.kind')).toBeNull();
  await press('Edit');
  expect(props.onGo).toHaveBeenLastCalledWith('form');
  await press('Server settings');
  expect(props.onGo).toHaveBeenLastCalledWith('servers');
});

it('sends what was read with the choice over the issues open now', async () => {
  const view = previewOf({
    automation: automation({ trigger: { kind: 'issue' }, target: { kind: 'issues', repositoryId: 5, labels: ['ready'], allowedAuthors: [{ provider: 'github', host: 'github.com', userId: 1, kind: 'user', login: 'alice' }] } }),
    issues: { matching: 4, unhandled: 3, overLimit: false, unattended: { count: 2, authors: [{ userId: 1, login: 'alice', count: 2 }], unchecked: 0, movesPartlyHidden: false } },
  });
  previews = [read(view)];
  await show();
  expect(screen.getByText(/Issues by authors who need no approval \(alice\)/)).toBeTruthy();
  expect(screen.getByText('alice: 2')).toBeTruthy();
  expect((screen.getByRole('radio', { name: 'Only those labelled from now on' }) as HTMLInputElement).checked).toBe(true);
  fireEvent.click(screen.getByRole('radio', { name: 'Those open now too' }));
  await press('Turn on');
  expect(vi.mocked(callApiWithStatus)).toHaveBeenCalledWith('POST /api/automations/:id/enable', expect.objectContaining({ body: { fingerprint: 'a'.repeat(64), includeExisting: true } }));
});

it('does not turn on what changed while it was read, and shows what changed', async () => {
  previews = [read(previewOf()), read(previewOf({ fingerprint: 'b'.repeat(64), contents: contents('Look once') }))];
  enable = () => ({ status: 409, body: { error: 'changed', code: 'settings_changed' } });
  await show();
  await press('Turn on');
  expect(screen.getByText(/changed while you were reading\. Check what changed/)).toBeTruthy();
  expect(screen.getAllByText('Skill plan-skill').length).toBeGreaterThan(0);
  expect(button().disabled).toBe(true);
  expect(props.onEnabled).not.toHaveBeenCalled();
  await press('I have checked');
  expect(button().disabled).toBe(false);
});

it('says it was turned off elsewhere', async () => {
  enable = () => ({ status: 409, body: { error: 'x', code: 'turned_off_meanwhile' } });
  await show();
  await press('Turn on');
  expect(screen.getByText('It was turned off on another screen. It is not on')).toBeTruthy();
});

it('shows what changed since it was last turned on, or says that what is shown is the same', async () => {
  const approved = { at: '2027-01-01', workflow: previewOf().workflow, steps: previewOf().steps, target: previewOf().target, issueRepository: null, contents: contents('Look twice') };
  previews = [read(previewOf({ approved, contents: contents('Look once') }))];
  await show();
  expect(screen.getByRole('list', { name: 'Skill plan-skill' }).textContent).toContain('Look once');
  cleanup();
  previews = [read(previewOf({ approved }))];
  await show();
  expect(screen.getByText('No difference from what you last turned on is found.')).toBeTruthy();
  cleanup();
  previews = [read(previewOf({ approved, automation: automation({ pausedReason: 'changed' }) }))];
  await show();
  expect(screen.getByText('What changed cannot be shown. Read all of it again.')).toBeTruthy();
});

const author = (login: string, userId: number) => ({ provider: 'github' as const, host: 'github.com', userId, kind: 'user' as const, login });
const overIssues = (more: Partial<ReturnType<typeof automation>>, authors: string[]) => automation({
  trigger: { kind: 'issue' },
  target: { kind: 'issues', repositoryId: 5, labels: ['ready'], allowedAuthors: authors.map((login, index) => author(login, index + 1)) },
  ...more,
});

it.each([
  ['the request', automation(), automation({ target: { kind: 'fixed', request: 'Delete everything' } }), 'Request', 'Delete everything'],
  ['the authors who need no approval', overIssues({}, []), overIssues({}, ['mallory']), 'Authors who need no approval', 'mallory'],
  ['the time it starts', automation(), automation({ trigger: { kind: 'schedule', days: 'daily', times: ['03:00'], timeZone: 'Asia/Tokyo' } }), 'When it starts', '03:00'],
  ['how many run at once', automation(), automation({ maxParallel: 3 }), 'Runs at once', '3'],
])('shows that %s changed while it was read', async (_, before, after, title, text) => {
  previews = [read(previewOf({ automation: before })), read(previewOf({ automation: after, fingerprint: 'b'.repeat(64) }))];
  enable = () => ({ status: 409, body: { error: 'changed', code: 'settings_changed' } });
  await show();
  await press('Turn on');
  expect(screen.getByRole('list', { name: title }).textContent).toContain(text);
  expect(button().disabled).toBe(true);
});

it('does not say it is the same where it cannot show what changed', async () => {
  previews = [read(previewOf()), read(previewOf({ fingerprint: 'b'.repeat(64) }))];
  enable = () => ({ status: 409, body: { error: 'changed', code: 'settings_changed' } });
  await show();
  await press('Turn on');
  expect(screen.getByText('What changed cannot be shown. Read all of it again.')).toBeTruthy();
});

it('leads with the steps that wait for a person, and the first lines of the request', async () => {
  const view = previewOf({ automation: automation({ target: { kind: 'fixed', request: 'one\ntwo\nthree\nfour' } }) });
  previews = [read({ ...view, steps: [{ ...view.steps[0], confirm: true }] })];
  await show();
  expect(screen.getByText('It asks for your confirmation at: Plan')).toBeTruthy();
  expect(screen.getByText(/^one\s+two\s+three…$/)).toBeTruthy();
  expect(screen.getByText('The whole request')).toBeTruthy();
});

it('says nothing of waiting where no step does', async () => {
  await show();
  expect(screen.queryByText(/It asks for your confirmation/)).toBeNull();
});

it('says a problem of several steps once, naming them', async () => {
  const view = previewOf();
  const steps = [view.steps[0], { ...view.steps[0], id: 'test', label: 'Test' }];
  const problem = (stepId: string) => ({ stepId, code: 'profile_not_found', message: 'x', detail: 'gone' });
  previews = [read({ ...view, steps, fingerprint: null, problems: [problem('plan'), problem('test')] })];
  await show();
  expect(screen.getAllByRole('button', { name: 'Execution profiles' })).toHaveLength(1);
  expect(screen.getByText('Steps: Plan, Test')).toBeTruthy();
});

it('names the authors who need no approval whatever the permissions, and sends no choice it does not show', async () => {
  const view = previewOf({ automation: overIssues({}, ['alice']), contents: { ...contents(), profiles: [{ ...contents().profiles[0], permissionMode: 'default' }] } });
  const counts = { matching: 1, unhandled: 1, overLimit: false, unattended: { count: 0, authors: [], unchecked: 0, movesPartlyHidden: false } };
  previews = [read({ ...view, issues: counts }), read({ ...view, issues: null })];
  enable = () => ({ status: 500, body: { error: 'boom' } });
  await show();
  expect(screen.getByText('Start without approval')).toBeTruthy();
  expect(screen.getByText('alice')).toBeTruthy();
  fireEvent.click(screen.getByRole('radio', { name: 'Those open now too' }));
  await press('Turn on');
  await press('Turn on');
  expect(vi.mocked(callApiWithStatus).mock.calls.at(-2)![1]).toMatchObject({ body: { includeExisting: false } });
});
