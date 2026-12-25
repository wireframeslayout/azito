// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import '../../i18n';
import { GenerationChoiceGate } from './GenerationChoiceGate';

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

const gate = () => render(<GenerationChoiceGate><p>the app</p></GenerationChoiceGate>);
const choice = { current: 2, sides: [{ generation: 2, counts: { tasks: 3 }, lastWrittenAt: null }, { generation: 1, counts: { tasks: 4 }, lastWrittenAt: null }] };

describe('GenerationChoiceGate', () => {
  it('shows the app when there is nothing to choose', async () => {
    api.mockResolvedValue({ confirmed: true });
    gate();
    expect(await screen.findByText('the app')).toBeInTheDocument();
  });

  it('asks instead of showing the app, and sends the answer', async () => {
    api.mockResolvedValue({ choice });
    apiWithStatus.mockResolvedValue({ status: 202, body: { chosen: 1 } });
    gate();
    const buttons = await screen.findAllByRole('button');
    expect(screen.queryByText('the app')).toBeNull();
    fireEvent.click(buttons[1]);
    expect(apiWithStatus).toHaveBeenCalledWith('/system/db/choice', { method: 'POST', body: '{"generation":1}' });
    await waitFor(() => expect(screen.getAllByRole('button')[0]).toBeDisabled());
  });

  it('says why when the hub refuses', async () => {
    api.mockResolvedValue({ choice });
    apiWithStatus.mockResolvedValue({ status: 400, body: { error: 'no' } });
    gate();
    fireEvent.click((await screen.findAllByRole('button'))[0]);
    expect(await screen.findByRole('alert')).toHaveTextContent('no');
  });
});
