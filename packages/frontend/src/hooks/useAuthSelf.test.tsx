import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import i18n from '../i18n';
import { setUiToken } from '../api/token';
import { confirmedScope } from '../lib/browserScope';
import { applyStorageScope } from '../lib/conversationStorage';
import { AuthSelfProvider } from './useAuthSelf';

const DEVICE = 'azt.client.7.secret';
const answer = (status: number, body: unknown) => ({ status, ok: status === 200, headers: new Headers(), json: async () => body }) as Response;
const readDevice = () => answer(200, { kind: 'client', client: { id: 7, scope: 'read' }, readableRoutes: [] });
const failing = () => Promise.reject(new TypeError('offline'));

const fetched = vi.fn<typeof fetch>();
/** Reads what is kept when it is drawn, as the app does. */
const Kept = () => <p>app: {localStorage.getItem('azito-notifications') ?? 'none'}</p>;
const app = () => render(<AuthSelfProvider><Kept /></AuthSelfProvider>);
const pass = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

beforeEach(async () => {
  localStorage.clear();
  sessionStorage.clear();
  vi.useFakeTimers();
  vi.stubGlobal('fetch', fetched.mockReset());
  await i18n.changeLanguage('ja');
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

/** Used with the UI token, then changed to a device token the hub has not spoken of yet. */
function changedKey(): void {
  setUiToken('ui-token');
  applyStorageScope('full');
  localStorage.setItem('azito-notifications', 'MARK');
  setUiToken(DEVICE);
}

describe('a device token whose scope was never learnt', () => {
  it('draws nothing kept after one failure, asks again, and sweeps before drawing', async () => {
    changedKey();
    fetched.mockImplementationOnce(failing).mockResolvedValue(readDevice());
    app();
    await pass(0);
    expect(screen.getByRole('alert')).toHaveTextContent('この端末でできることを確認できません');
    expect(screen.queryByText(/app:/)).toBeNull();
    expect(localStorage.getItem('azito-notifications')).toBe('MARK');
    await pass(1_000);
    expect(screen.getByText('app: none')).toBeInTheDocument();
  });

  it('only loads while the answer is late', async () => {
    changedKey();
    fetched.mockImplementation(() => new Promise((resolve) => setTimeout(() => resolve(readDevice()), 20_000)));
    app();
    await pass(15_000);
    expect(screen.queryByText(/app:|確認できません/)).toBeNull();
    await pass(5_000);
    expect(screen.getByText('app: none')).toBeInTheDocument();
  });

  it('keeps asking, 1, 2, 5 and then every 10 seconds, and when told to', async () => {
    changedKey();
    fetched.mockImplementation(async () => answer(503, { error: 'busy' }));
    app();
    await pass(0);
    let asked = 1;
    for (const wait of [1_000, 2_000, 5_000, 10_000, 10_000]) {
      await pass(wait - 1);
      expect(fetched).toHaveBeenCalledTimes(asked);
      await pass(1);
      expect(fetched).toHaveBeenCalledTimes(++asked);
    }
    fireEvent.click(screen.getByRole('button', { name: 'もう一度' }));
    expect(fetched).toHaveBeenCalledTimes(asked + 1);
    expect(screen.queryByText(/app:/)).toBeNull();
  });

  it('opens on a hub from before the question (404)', async () => {
    changedKey();
    fetched.mockResolvedValue(answer(404, { error: 'Not Found' }));
    app();
    await pass(0);
    expect(screen.getByText('app: MARK')).toBeInTheDocument();
  });
});

describe('where the app opens although the hub could not say', () => {
  it('has said before what this key may do', async () => {
    setUiToken(DEVICE);
    applyStorageScope('read');
    localStorage.setItem('azito-notifications', 'its own');
    fetched.mockImplementation(failing);
    app();
    await pass(0);
    expect(screen.getByText('app: its own')).toBeInTheDocument();
    expect(confirmedScope()).toBe('read');
  });

  it('is used with the UI token', async () => {
    setUiToken(DEVICE);
    applyStorageScope('read');
    setUiToken('ui-token');
    localStorage.setItem('azito-notifications', 'kept');
    fetched.mockImplementation(failing);
    app();
    await pass(0);
    expect(screen.getByText('app: kept')).toBeInTheDocument();
  });
});
