// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { AutomationView } from '@azito/contract';
import i18n from '../../i18n';
import { callApiWithStatus } from '../../api/contractClient';
import { HotkeyProvider } from '../../hooks/useHotkeys';
import AutomationBar from './AutomationBar';
import { automation } from './testAutomations';
import { AUTOMATION_RELOAD_MS } from './useSeenReload';
import { useThreadAutomation } from './useThreadAutomation';

const mocks = vi.hoisted(() => ({ toast: vi.fn(), confirm: vi.fn(), updated: (_id: number): void => {}, paused: (_id: number): void => {} }));
vi.mock('../../api/contractClient', () => ({ callApiWithStatus: vi.fn() }));
vi.mock('../../hooks/useNotificationChannel', () => ({
  useNotificationChannel: (handlers: { onThreadUpdated?: (id: number) => void; onAutomationPaused?: (id: number) => void }) => {
    mocks.updated = handlers.onThreadUpdated!;
    mocks.paused = handlers.onAutomationPaused!;
  },
}));
vi.mock('../../hooks/useToast', () => ({ useToast: () => ({ showToast: mocks.toast }) }));
vi.mock('../../hooks/useConfirm', () => ({ useConfirm: () => mocks.confirm }));
vi.mock('react-router-dom', () => ({ useNavigate: () => vi.fn() }));

let current: AutomationView | null;
let running: number;
let disable: (running: string) => Promise<{ status: number; body: unknown }>;
let remove: (running: string | undefined) => { status: number; body: unknown };
const calls = (route: string) => vi.mocked(callApiWithStatus).mock.calls.filter(([called]) => called === route)
  .map(([, input]) => input as { body?: { running?: string }; query?: { running?: string } });
const open = vi.fn();

function Host({ isVisible = true }: { isVisible?: boolean }) {
  const state = useThreadAutomation(7, true, isVisible);
  return <HotkeyProvider><AutomationBar state={state} open={open} onDeleted={() => {}} /></HotkeyProvider>;
}

beforeEach(async () => {
  await i18n.changeLanguage('en');
  vi.useFakeTimers();
  current = automation({ enabled: true });
  running = 0;
  disable = async () => { current = automation({ enabled: false }); return { status: 200, body: { ...current, running } }; };
  remove = () => ({ status: 200, body: { ok: true } });
  mocks.confirm.mockResolvedValue(true);
  vi.mocked(callApiWithStatus).mockImplementation((async (route: string, input?: { body?: { running: string }; query?: { running?: string } }) => {
    if (route === 'GET /api/automations') return { status: 200, body: { automations: current ? [current] : [] } };
    if (route === 'POST /api/automations/:id/disable') return disable(input!.body!.running);
    return remove(input!.query?.running);
  }) as never);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.clearAllMocks();
});

const settle = (ms = 0) => act(() => vi.advanceTimersByTimeAsync(ms));
const show = async () => { const view = render(<Host />); await settle(); return view; };
const press = async (name: string) => { fireEvent.click(screen.getByRole('button', { name })); await settle(); };

it('does not say it is off before the hub has answered', async () => {
  disable = () => new Promise(() => {});
  await show();
  await press('Disable');
  expect(screen.getByText('Disabling…')).toBeTruthy();
  expect(screen.queryByText('Disabled')).toBeNull();
});

it('says it cannot tell after ten seconds without an answer, reads again and offers another try', async () => {
  disable = () => new Promise(() => {});
  await show();
  await press('Disable');
  const reads = calls('GET /api/automations').length;
  await settle(10_000);
  expect(screen.getByText('Cannot tell whether it is disabled')).toBeTruthy();
  expect(screen.queryByText('Disabled')).toBeNull();
  expect(calls('GET /api/automations').length).toBeGreaterThan(reads);
  disable = async () => { current = automation({ enabled: false }); return { status: 200, body: { ...current, running: 0 } }; };
  await press('Try again');
  expect(screen.getByText('Disabled')).toBeTruthy();
});

it('says it cannot tell when the request did not arrive', async () => {
  disable = async () => { throw new Error('Failed to fetch'); };
  await show();
  await press('Disable');
  expect(screen.getByText('Cannot tell whether it is disabled')).toBeTruthy();
  expect(screen.queryByText(/Failed to fetch/)).toBeNull();
});

it('asks about the runs at work the hub counts, and stops them only when told to', async () => {
  running = 2;
  await show();
  await press('Disable');
  expect(screen.getByRole('dialog', { name: 'Runs at work: 2' })).toBeTruthy();
  expect(calls('POST /api/automations/:id/disable').map((call) => call.body!.running)).toEqual(['keep']);
  await press('Stop them too');
  expect(calls('POST /api/automations/:id/disable').map((call) => call.body!.running)).toEqual(['keep', 'stop']);
});

it('deletes, asking what becomes of the runs at work when the hub says there are some', async () => {
  remove = (running) => (running
    ? { status: 200, body: { ok: true } }
    : { status: 409, body: { error: 'x', code: 'automation_has_running', fires: [{}, {}] } });
  await show();
  await press('Delete');
  await press('Delete and keep them going');
  expect(calls('DELETE /api/automations/:id').map((call) => call.query!.running)).toEqual([undefined, 'keep']);
});

it('reads once for notices in a row, no sooner than a second, and not while unseen', async () => {
  const { rerender } = await show();
  const reads = () => calls('GET /api/automations').length;
  const before = reads();
  act(() => { mocks.updated(7); mocks.updated(7); mocks.updated(8); });
  await settle(AUTOMATION_RELOAD_MS - 1);
  expect(reads()).toBe(before);
  await settle(1);
  expect(reads()).toBe(before + 1);
  rerender(<Host isVisible={false} />);
  act(() => mocks.updated(7));
  await settle(AUTOMATION_RELOAD_MS);
  expect(reads()).toBe(before + 1);
  rerender(<Host />);
  await settle();
  expect(reads()).toBe(before + 2);
});

it('says why the hub turned it off, with what to do next', async () => {
  await show();
  current = automation({ enabled: false, pausedReason: 'changed' });
  act(() => mocks.paused(7));
  await settle(AUTOMATION_RELOAD_MS);
  expect(screen.getByText(/Disabled because what it runs changed/)).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Check and enable again' })).toBeTruthy();
});

it('takes no click for a button that another has come in the place of', async () => {
  await show();
  const off = screen.getByRole('button', { name: 'Disable' });
  fireEvent.pointerDown(off, { pointerId: 1, isPrimary: true });
  current = automation({ enabled: false });
  act(() => mocks.updated(7));
  await settle(AUTOMATION_RELOAD_MS);
  fireEvent.click(screen.getByRole('button', { name: 'Enable' }));
  await settle();
  expect(screen.queryByRole('dialog')).toBeNull();
});

it('does not say again that it cannot tell, once read as off and turned on anew', async () => {
  disable = async () => { current = automation({ enabled: false }); throw new Error('gone'); };
  await show();
  await press('Disable');
  await settle(AUTOMATION_RELOAD_MS);
  expect(screen.getByText('Disabled')).toBeTruthy();
  current = automation({ enabled: true });
  act(() => mocks.updated(7));
  await settle(AUTOMATION_RELOAD_MS);
  expect(screen.getByText('Enabled')).toBeTruthy();
  expect(screen.queryByText('Cannot tell whether it is disabled')).toBeNull();
});
