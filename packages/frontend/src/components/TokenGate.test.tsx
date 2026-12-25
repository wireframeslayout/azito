import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { TokenGate } from './TokenGate';
import { api, apiWithStatus, uploadFile } from '../api/client';
import { clearUiToken, setUiToken } from '../api/token';

vi.mock('react-i18next', async (importOriginal) => {
  const t = (key: string, options?: { operation?: string }) => (options?.operation ? `${key} ${options.operation}` : key);
  return { ...await importOriginal<typeof import('react-i18next')>(), useTranslation: () => ({ t }) };
});

const respond = (status: number, body: unknown) => vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(body), { status })));
const REFUSAL = { error: 'operator_required', operation: 'servers.delete' };

beforeEach(() => { localStorage.clear(); sessionStorage.clear(); setUiToken('azt.task.1.x'); });
afterEach(() => vi.unstubAllGlobals());

it.each([
  ['api', () => api('/x')],
  ['apiWithStatus', () => apiWithStatus('/x')],
  ['uploadFile', () => uploadFile('/x', new File(['x'], 'x'))],
])('says why the token prompt came back after an operator_required answer (%s)', async (_name, call) => {
  respond(403, REFUSAL);
  render(<TokenGate><div>app</div></TokenGate>);
  await act(async () => { await call().catch(() => {}); });
  expect(screen.getByRole('status')).toHaveTextContent('errors.operatorRequired servers.delete');

  // Requests still in flight then fail for want of a token; the reason stays.
  respond(401, {});
  await act(async () => { await api('/y').catch(() => {}); });
  expect(screen.getByRole('status')).toHaveTextContent('errors.operatorRequired servers.delete');

  // It is forgotten once a token is entered.
  fireEvent.change(screen.getByLabelText('tokenGate.instruction'), { target: { value: 'operator' } });
  fireEvent.click(screen.getByRole('button', { name: 'actions.connect' }));
  act(() => clearUiToken());
  expect(screen.queryByText(/errors.operatorRequired/)).toBeNull();
});

it('shows no reason when the token simply expired', async () => {
  respond(401, {});
  render(<TokenGate><div>app</div></TokenGate>);
  await act(async () => { await api('/x').catch(() => {}); });
  expect(screen.queryByText(/errors.operatorRequired/)).toBeNull();
});
