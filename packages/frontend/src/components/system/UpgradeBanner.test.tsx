// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import '../../i18n';
import { UpgradeBanner } from './UpgradeBanner';

const api = vi.fn();
const apiWithStatus = vi.fn();
vi.mock('../../api/client', () => ({
  api: (...args: unknown[]) => api(...args),
  apiWithStatus: (...args: unknown[]) => apiWithStatus(...args),
}));

afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

describe('UpgradeBanner', () => {
  it('shows nothing once confirmed', async () => {
    api.mockResolvedValue({ confirmed: true, blocked: null });
    render(<UpgradeBanner />);
    await waitFor(() => expect(api).toHaveBeenCalled());
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('confirms and goes away', async () => {
    api.mockResolvedValue({ confirmed: false, blocked: 'upgrade_unconfirmed' });
    apiWithStatus.mockResolvedValue({ status: 200, body: { confirmed: true } });
    render(<UpgradeBanner />);
    fireEvent.click(await screen.findByRole('button'));
    await waitFor(() => expect(screen.queryByRole('button')).toBeNull());
    expect(apiWithStatus).toHaveBeenCalledWith('/system/db/confirm', { method: 'POST' });
  });

  it('stays with the reason when the hub refuses', async () => {
    api.mockResolvedValue({ confirmed: false, blocked: 'upgrade_unconfirmed' });
    apiWithStatus.mockResolvedValue({ status: 409, body: { error: 'still updating' } });
    render(<UpgradeBanner />);
    fireEvent.click(await screen.findByRole('button'));
    expect(await screen.findByRole('alert')).toHaveTextContent('still updating');
  });
});
