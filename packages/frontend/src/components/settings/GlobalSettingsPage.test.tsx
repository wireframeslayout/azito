// @vitest-environment jsdom
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { HotkeyProvider } from '../../hooks/useHotkeys';
import i18n from '../../i18n';
import GlobalSettingsPage from './GlobalSettingsPage';

const holdDeviceToken = () => localStorage.setItem('azito_ui_token', JSON.stringify({ token: 'azt.client.1.secret', expiresAt: Date.now() + 60_000 }));

beforeEach(async () => { localStorage.clear(); await i18n.changeLanguage('en'); });
afterEach(() => vi.unstubAllGlobals());

it('tells a read-only device that the execution profiles are hidden, without asking for them', async () => {
  const fetch = vi.fn(async (_url: string) => new Response(JSON.stringify({ kind: 'client', client: { id: 1, scope: 'read' } })));
  vi.stubGlobal('fetch', fetch);
  holdDeviceToken();
  render(<HotkeyProvider><MemoryRouter><GlobalSettingsPage initialSection="execution-profiles" /></MemoryRouter></HotkeyProvider>);
  expect(await screen.findByText(i18n.t('common:readOnly.hidden'))).toBeInTheDocument();
  expect(fetch.mock.calls.map(([url]) => url).filter((url) => url !== '/api/auth/me')).toEqual([]);
});
