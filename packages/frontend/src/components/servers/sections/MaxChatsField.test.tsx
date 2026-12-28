import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import MaxChatsField from './MaxChatsField';

const mocks = vi.hoisted(() => ({ callApiWithStatus: vi.fn() }));
vi.mock('../../../api/contractClient', () => ({ callApiWithStatus: mocks.callApiWithStatus }));
vi.mock('react-i18next', async (importOriginal) => {
  const t = (key: string, options?: Record<string, unknown>) =>
    options ? `${key} ${Object.entries(options).map(([k, v]) => `${k}=${v}`).join(' ')}` : key;
  return { ...await importOriginal<typeof import('react-i18next')>(), useTranslation: () => ({ t }) };
});

beforeEach(() => mocks.callApiWithStatus.mockReset());

function openEditor(value: number | null = 8) {
  const onSaved = vi.fn();
  const view = render(<MaxChatsField serverName="box" value={value} onSaved={onSaved} />);
  fireEvent.click(screen.getByRole('button', { name: 'overview.maxChatsEdit' }));
  return { onSaved, ...view };
}

it('shows the limit, or "unlimited" for null, with the note about running chats', () => {
  const { rerender } = render(<MaxChatsField serverName="box" value={8} onSaved={vi.fn()} />);
  expect(screen.getByText('8')).toBeInTheDocument();
  expect(screen.getByText('overview.maxChatsRunningNote')).toBeInTheDocument();

  rerender(<MaxChatsField serverName="box" value={null} onSaved={vi.fn()} />);
  expect(screen.getByText('overview.maxChatsUnlimited')).toBeInTheDocument();
});

it('saves a number and calls onSaved', async () => {
  mocks.callApiWithStatus.mockResolvedValue({ status: 200, body: { ok: true } });
  const { onSaved } = openEditor(8);

  fireEvent.change(screen.getByLabelText('overview.maxChatsLabel'), { target: { value: '3' } });
  fireEvent.click(screen.getByRole('button', { name: 'common:actions.save' }));

  await waitFor(() => expect(mocks.callApiWithStatus).toHaveBeenCalledWith(
    'PUT /api/servers/:name/max-chats',
    { params: { name: 'box' }, body: { maxChats: 3 } },
  ));
  await waitFor(() => expect(screen.getByText('overview.maxChatsSaved')).toBeInTheDocument());
  expect(onSaved).toHaveBeenCalledTimes(1);
  expect(screen.getByText('3')).toBeInTheDocument();
});

it('saves unlimited (null), disabling the number input and warning about memory', async () => {
  mocks.callApiWithStatus.mockResolvedValue({ status: 200, body: { ok: true } });
  const { onSaved } = openEditor(8);

  const toggle = screen.getByRole('checkbox', { name: 'overview.maxChatsUnlimited' });
  fireEvent.click(toggle);

  expect(screen.getByLabelText('overview.maxChatsLabel')).toBeDisabled();
  expect(screen.getByText('overview.maxChatsUnlimitedWarning')).toBeInTheDocument();

  fireEvent.click(screen.getByRole('button', { name: 'common:actions.save' }));

  await waitFor(() => expect(mocks.callApiWithStatus).toHaveBeenCalledWith(
    'PUT /api/servers/:name/max-chats',
    { params: { name: 'box' }, body: { maxChats: null } },
  ));
  await waitFor(() => expect(screen.getByText('overview.maxChatsUnlimited')).toBeInTheDocument());
  expect(onSaved).toHaveBeenCalledTimes(1);
});

it.each(['0', '65', '1.5', ''])('refuses %j as out of range and does not save', (entered) => {
  openEditor(8);
  const input = screen.getByLabelText('overview.maxChatsLabel');
  fireEvent.change(input, { target: { value: entered } });

  expect(input).toHaveAttribute('aria-invalid', 'true');
  expect(screen.getByText(/overview\.maxChatsOutOfRange min=1 max=64/)).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'common:actions.save' })).toBeDisabled();
  expect(mocks.callApiWithStatus).not.toHaveBeenCalled();
});

it('shows the failure when the hub refuses the save and keeps the form open', async () => {
  mocks.callApiWithStatus.mockResolvedValue({ status: 500, body: { error: 'failed' } });
  const { onSaved } = openEditor(8);

  fireEvent.click(screen.getByRole('button', { name: 'common:actions.save' }));

  expect(await screen.findByRole('alert')).toHaveTextContent('overview.maxChatsSaveFailed');
  expect(onSaved).not.toHaveBeenCalled();
  expect(screen.getByLabelText('overview.maxChatsLabel')).toBeInTheDocument();
});

it('opens the editor with the value just saved when the overview has not been read again yet', async () => {
  mocks.callApiWithStatus.mockResolvedValue({ status: 200, body: { ok: true } });
  const { onSaved } = openEditor(8);

  fireEvent.change(screen.getByLabelText('overview.maxChatsLabel'), { target: { value: '3' } });
  fireEvent.click(screen.getByRole('button', { name: 'common:actions.save' }));
  await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1));

  fireEvent.click(screen.getByRole('button', { name: 'overview.maxChatsEdit' }));
  expect(screen.getByLabelText('overview.maxChatsLabel')).toHaveValue(3);
});

it('keeps what is being typed when the overview is read again while editing', () => {
  const { rerender } = openEditor(8);
  const input = screen.getByLabelText('overview.maxChatsLabel');
  fireEvent.change(input, { target: { value: '3' } });

  rerender(<MaxChatsField serverName="box" value={5} onSaved={vi.fn()} />);
  expect(input).toHaveValue(3);

  fireEvent.click(screen.getByRole('button', { name: 'common:actions.cancel' }));
  expect(screen.getByText('5')).toBeInTheDocument();
});
