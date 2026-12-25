// @vitest-environment jsdom
import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import i18n from '../../../i18n';
import NotificationsSection from './NotificationsSection';

vi.mock('../../../api/client', () => ({ api: vi.fn(async () => ({})) }));

beforeAll(async () => { await i18n.changeLanguage('ja'); });
afterEach(() => localStorage.clear());

describe('NotificationsSection（プッシュ非対応のブラウザ）', () => {
  // jsdom has no PushManager / service worker: it is an unsupported browser as is.
  it('プッシュに関係のない「ブラウザ自動オープン」の設定は出す', async () => {
    render(<NotificationsSection />);
    expect(await screen.findByText(i18n.t('settings:notifications.notSupported'))).toBeInTheDocument();
    expect(screen.getByText(i18n.t('settings:notifications.browserAutoOpen'))).toBeInTheDocument();
    const toggle = screen.getByRole('checkbox', { name: i18n.t('settings:notifications.browserAutoOpen') });
    fireEvent.click(toggle);
    expect(localStorage.getItem('browser-auto-open')).toBe(String((toggle as HTMLInputElement).checked));
  });
});
