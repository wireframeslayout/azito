// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import i18n from '../../i18n';
import { callApiWithStatus } from '../../api/contractClient';
import { nextRunTimes } from './automationText';
import LastRun from './LastRun';

const mocks = vi.hoisted(() => ({ openThread: vi.fn() }));
vi.mock('../../api/contractClient', () => ({ callApiWithStatus: vi.fn() }));
vi.mock('../../hooks/useNotificationChannel', () => ({ useNotificationChannel: () => {} }));
vi.mock('../frame/next/useOpenThread', () => ({ useOpenThread: () => mocks.openThread }));

beforeEach(async () => { await i18n.changeLanguage('en'); });
afterEach(() => { cleanup(); vi.clearAllMocks(); });

it('says how the last run stands in one line, with the way to its thread', async () => {
  vi.mocked(callApiWithStatus).mockResolvedValue({ status: 200, body: { fires: [{ number: 2, state: 'ended', outcome: 'stopped', childThreadId: 12 }], nextBefore: null } } as never);
  await act(async () => { render(<LastRun automationId={3} threadId={7} />); });
  expect(screen.getByText('Last run #2: stopped')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Open' }));
  expect(mocks.openThread).toHaveBeenCalledWith({ threadId: 12, focus: true });
});

it('adds the time of the viewer only where their clock shows another', () => {
  const own = Intl.DateTimeFormat().resolvedOptions().timeZone;
  expect(nextRunTimes('2027-01-02T00:00:00.000Z', 'en', own).own).toBeNull();
  const far = own === 'Pacific/Kiritimati' ? 'UTC' : 'Pacific/Kiritimati';
  expect(nextRunTimes('2027-01-02T00:00:00.000Z', 'en', far).own).not.toBeNull();
});
