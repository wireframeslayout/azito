import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import NotificationsSection from './NotificationsSection';

const mocks = vi.hoisted(() => ({ api: vi.fn(), setRetention: vi.fn() }));
vi.mock('../../../api/client', () => ({ api: mocks.api, apiWithStatus: vi.fn() }));
vi.mock('../../../hooks/useAgentActivity', () => ({ useAgentActivity: () => ({ retention: { maxCount: 10, retentionMs: 3600000 }, setRetention: mocks.setRetention }) }));
vi.mock('react-i18next', async (importOriginal) => {
  const t = (key: string, o?: Record<string, number>) => (o ? `${key} ${Object.values(o).join('/')}` : key);
  return { ...await importOriginal<typeof import('react-i18next')>(), useTranslation: () => ({ t, i18n: { resolvedLanguage: 'ja' } }) };
});

let subscription: unknown;
const manager = { getSubscription: vi.fn(async () => subscription), subscribe: vi.fn() };
const registration = { pushManager: manager };

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  subscription = null;
  vi.stubGlobal('PushManager', class {});
  vi.stubGlobal('Notification', { permission: 'default', requestPermission: vi.fn(async () => 'granted') });
  Object.defineProperty(navigator, 'serviceWorker', { configurable: true, value: { ready: Promise.resolve(registration), register: vi.fn(async () => registration) } });
  mocks.api.mockImplementation(async (path: string) => {
    if (path === '/notifications/vapid-public-key') return { publicKey: 'BBBB' };
    if (path === '/notifications/test') return { sent: 2, failed: 1 };
    return { ok: true };
  });
});
afterEach(() => vi.unstubAllGlobals());

const open = async () => { await act(async () => { render(<NotificationsSection />); }); };
const click = async (name: string) => { await act(async () => { fireEvent.click(screen.getByRole('button', { name })); }); };
const call = (path: string) => mocks.api.mock.calls.find(([p]) => p === path)!;
const subscribed = () => {
  const sub = { endpoint: 'https://push/1', unsubscribe: vi.fn(async () => true) };
  subscription = sub;
  return sub;
};

describe('設定 → 通知', () => {
  it('P0653: 確認済みの保存件数を 0〜50 で決める', async () => {
    await open();
    const slider = screen.getByRole('slider');
    expect(slider).toHaveAttribute('min', '0');
    expect(slider).toHaveAttribute('max', '50');
    fireEvent.change(slider, { target: { value: '25' } });
    fireEvent.pointerUp(slider);
    expect(mocks.setRetention).toHaveBeenCalledWith({ maxCount: 25, retentionMs: 3600000 });
  });

  it('P0654: 保持期間を 5 つから選ぶ', async () => {
    await open();
    const select = screen.getByRole('combobox') as HTMLSelectElement;
    expect(Array.from(select.options).map((o) => Number(o.value))).toEqual([1800000, 3600000, 21600000, 86400000, 604800000]);
    fireEvent.change(select, { target: { value: '86400000' } });
    expect(mocks.setRetention).toHaveBeenCalledWith({ maxCount: 10, retentionMs: 86400000 });
  });

  it('P0655: 購読状態（未購読・購読中）を出す', async () => {
    await open();
    expect(screen.getByText('notifications.notSubscribed')).toBeInTheDocument();
    subscribed();
    await open();
    expect(screen.getByText('notifications.subscribed')).toBeInTheDocument();
  });

  it('P0656: 許可を求めて購読し、ハブに登録する', async () => {
    manager.subscribe.mockResolvedValue({ endpoint: 'https://push/1', toJSON: () => ({ keys: { p256dh: 'p', auth: 'a' } }) });
    await open();
    await click('notifications.subscribe');
    expect(Notification.requestPermission).toHaveBeenCalled();
    expect(JSON.parse(call('/notifications/subscribe')[1].body)).toEqual({ endpoint: 'https://push/1', keys: { p256dh: 'p', auth: 'a' }, lang: 'ja' });
    expect(screen.getByText('notifications.subscribed')).toBeInTheDocument();
  });

  it('P0657: 購読を解除する', async () => {
    const sub = subscribed();
    await open();
    await click('notifications.unsubscribe');
    const [, options] = call('/notifications/unsubscribe');
    expect([options.method, JSON.parse(options.body)]).toEqual(['DELETE', { endpoint: 'https://push/1' }]);
    expect(sub.unsubscribe).toHaveBeenCalled();
    expect(screen.getByText('notifications.notSubscribed')).toBeInTheDocument();
  });

  it('P0658: テスト通知を送り、届いた数と失敗した数を出す', async () => {
    subscribed();
    await open();
    await click('notifications.sendTest');
    expect(call('/notifications/test')[1].method).toBe('POST');
    expect(screen.getByText('notifications.sentPartial 2/1')).toHaveAttribute('role', 'status');
  });
});
