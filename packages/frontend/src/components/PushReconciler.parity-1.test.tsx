import { render } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { PushReconciler } from './PushReconciler';

const mocks = vi.hoisted(() => ({ api: vi.fn() }));
vi.mock('../api/client', () => ({ api: mocks.api, apiWithStatus: vi.fn() }));
vi.mock('react-i18next', () => ({ useTranslation: () => ({ i18n: { resolvedLanguage: 'ja' } }), initReactI18next: { type: '3rdParty', init() {} } }));
vi.mock('../hooks/useAuthSelf', () => ({ useIsReadOnly: () => false }));

it('P0661: 許可済みで購読した端末は、鍵が変わっていても起動時に購読し直す', async () => {
  localStorage.setItem('azito_push_optin', JSON.stringify({ enabled: true, vapidPublicKey: 'AAAA' }));
  const unsubscribe = vi.fn(async () => true);
  const fresh = { endpoint: 'https://push/new', toJSON: () => ({ keys: { p256dh: 'p', auth: 'a' } }) };
  const subscribe = vi.fn(async () => fresh);
  const old = { options: { applicationServerKey: new Uint8Array([0, 0, 0]).buffer }, unsubscribe };
  vi.stubGlobal('Notification', { permission: 'granted' });
  Object.defineProperty(navigator, 'serviceWorker', { configurable: true, value: { ready: Promise.resolve({ pushManager: { getSubscription: async () => old, subscribe } }) } });
  mocks.api.mockImplementation(async (path: string) => (path === '/notifications/vapid-public-key' ? { publicKey: 'BBBB' } : { ok: true }));
  render(<PushReconciler />);
  await vi.waitFor(() => expect(mocks.api).toHaveBeenCalledWith('/notifications/subscribe', expect.anything()));
  expect(unsubscribe).toHaveBeenCalled();
  expect(subscribe).toHaveBeenCalled();
  const [, options] = mocks.api.mock.calls.find(([p]) => p === '/notifications/subscribe')!;
  expect(JSON.parse(options.body)).toEqual({ endpoint: 'https://push/new', keys: { p256dh: 'p', auth: 'a' }, lang: 'ja' });
  vi.unstubAllGlobals();
});
