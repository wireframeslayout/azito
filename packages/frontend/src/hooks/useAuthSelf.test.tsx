import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import i18n from '../i18n';
import { setUiToken } from '../api/token';
import { confirmedScope } from '../lib/browserScope';
import { applyStorageScope } from '../lib/conversationStorage';
import ScopeUnknownScreen from '../components/system/ScopeUnknownScreen';
import { TokenGate } from '../components/TokenGate';
import { discardPairingCode, openedPairingCode } from '../lib/pairingLink';
import { AuthSelfProvider } from './useAuthSelf';

const DEVICE = 'azt.client.7.secret';
const answer = (status: number, body: unknown) => ({ status, ok: status === 200, headers: new Headers(), json: async () => body }) as Response;
const readDevice = () => answer(200, { kind: 'client', client: { id: 7, scope: 'read' }, readableRoutes: [] });
const failing = () => Promise.reject(new TypeError('offline'));

const fetched = vi.fn<typeof fetch>();
/** Reads what is kept when it is drawn, as the app does. */
const Kept = () => <p>app: {localStorage.getItem('azito-notifications') ?? 'none'}</p>;
const provided = () => <AuthSelfProvider blockedScreen={ScopeUnknownScreen}><Kept /></AuthSelfProvider>;
const app = () => render(provided());
const never = () => new Promise<Response>(() => {});
const pass = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

beforeEach(async () => {
  localStorage.clear();
  sessionStorage.clear();
  discardPairingCode();
  window.history.replaceState(null, '', '/');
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
    fetched.mockImplementation(() => new Promise((resolve) => setTimeout(() => resolve(readDevice()), 9_000)));
    app();
    await pass(8_000);
    expect(screen.queryByText(/app:|確認できません/)).toBeNull();
    await pass(1_000);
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

describe('the way out of the screen', () => {
  it('goes back to the token prompt, keeping what was written and saying so', async () => {
    changedKey();
    localStorage.setItem('azito.transcript.draft.new-1', 'half written');
    fetched.mockImplementation(failing);
    render(<TokenGate>{provided()}</TokenGate>);
    await pass(0);
    fireEvent.click(screen.getByRole('button', { name: '別の鍵を使う' }));
    expect(screen.getByPlaceholderText('AZITO_UI_TOKEN')).toBeInTheDocument();
    expect(localStorage.getItem('azito_ui_token')).toBeNull();
    expect(localStorage.getItem('azito.transcript.draft.new-1')).toBe('half written');
    expect(screen.getByRole('status')).toHaveTextContent('未送信の書きかけ: 1 件');
  });

  it('offers the pairing of an address opened there, and keeps the code when the app opens', async () => {
    changedKey();
    fetched.mockImplementation(failing);
    app();
    await pass(0);
    await act(async () => {
      window.history.replaceState(null, '', '/#pair=ABCD-EFGH');
      window.dispatchEvent(new HashChangeEvent('hashchange'));
    });
    expect(screen.getByLabelText('コード')).toHaveValue('ABCD-EFGH');
    expect(window.location.hash).toBe('');
    fetched.mockImplementation(async () => readDevice());
    await pass(5_000);
    expect(screen.getByText('app: none')).toBeInTheDocument();
    expect(openedPairingCode()).toBe('ABCD-EFGH');
  });
});

describe('a hub that does not answer', () => {
  it('is given 10 seconds, then the screen says so where the key was never confirmed, and it is asked again', async () => {
    changedKey();
    fetched.mockImplementation(never);
    app();
    await pass(9_999);
    expect(screen.queryByRole('alert')).toBeNull();
    await pass(1);
    expect(screen.getByRole('alert')).toHaveTextContent('確認できません');
    await pass(1_000);
    expect(fetched).toHaveBeenCalledTimes(2);
  });

  it('is given 10 seconds, then the app opens with a key confirmed before', async () => {
    setUiToken(DEVICE);
    applyStorageScope('read');
    fetched.mockImplementation(never);
    app();
    await pass(9_999);
    expect(screen.queryByText(/app:/)).toBeNull();
    await pass(1);
    expect(screen.getByText('app: none')).toBeInTheDocument();
  });

  it('has a late answer used while nothing was asked since, and not after', async () => {
    changedKey();
    const answers: Array<(response: Response) => void> = [];
    fetched.mockImplementation(() => new Promise((resolve) => answers.push(resolve)));
    app();
    await pass(10_500);
    await act(async () => { answers[0](readDevice()); });
    expect(screen.getByText('app: none')).toBeInTheDocument();
  });

  it('opens on a hub from before the question whose 404 is late', async () => {
    changedKey();
    fetched.mockImplementation(() => new Promise((resolve) => setTimeout(() => resolve(answer(404, { error: 'Not Found' })), 10_500)));
    app();
    await pass(10_500);
    expect(screen.getByText('app: MARK')).toBeInTheDocument();
  });

  it('drops the answer of an earlier question', async () => {
    changedKey();
    const answers: Array<(response: Response) => void> = [];
    fetched.mockImplementation(() => new Promise((resolve) => answers.push(resolve)));
    app();
    await pass(10_000);
    await pass(1_000);
    expect(answers).toHaveLength(2);
    await act(async () => { answers[0](readDevice()); });
    expect(screen.getByRole('alert')).toBeInTheDocument();
    expect(localStorage.getItem('azito-notifications')).toBe('MARK');
  });
});
