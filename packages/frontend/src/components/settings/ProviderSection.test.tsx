import { act, fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import ProviderSection from './ProviderSection';
import { HotkeyProvider } from '../../hooks/useHotkeys';

const mocks = vi.hoisted(() => ({ api: vi.fn() }));
vi.mock('../../api/client', () => ({ api: mocks.api }));
/** Japanese wording: the result's colour must not depend on the words. */
vi.mock('react-i18next', async (importOriginal) => {
  const ja: Record<string, string> = { 'providers.testing': 'テスト中…', 'providers.connectedSuccessfully': '接続に成功しました', 'providers.connectionFailed': '接続に失敗しました' };
  const t = (key: string) => ja[key] ?? key;
  return { ...await importOriginal<typeof import('react-i18next')>(), useTranslation: () => ({ t }) };
});
vi.mock('../../hooks/useToast', () => ({ useToast: () => ({ showToast: vi.fn() }) }));
vi.mock('../../hooks/useApi', () => ({ useApi: () => ({ data: [{ id: 'p1', name: 'P1', type: 'openai' }], loading: false, refresh: vi.fn() }) }));

beforeEach(() => {
  mocks.api.mockReset();
  window.matchMedia = ((query: string) => ({ matches: false, media: query, addEventListener: vi.fn(), removeEventListener: vi.fn() })) as unknown as typeof window.matchMedia;
});

const test = async () => { await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Test' })); }); };

it.each([
  ['a success', { valid: true, response: 'ok' }, '接続に成功しました', 'var(--success)'],
  ['a failure', { valid: false, error: 'success was not reached' }, 'success was not reached', 'var(--danger)'],
])('colours %s by the kind of result', async (_name, answer, text, color) => {
  mocks.api.mockResolvedValue(answer);
  render(<HotkeyProvider><ProviderSection layout="inline" /></HotkeyProvider>);
  await test();
  expect(screen.getByText(text).style.color).toBe(color);
});

it('colours a test in progress as neutral', async () => {
  mocks.api.mockReturnValue(new Promise(() => {}));
  render(<HotkeyProvider><ProviderSection layout="inline" /></HotkeyProvider>);
  await test();
  expect(screen.getAllByText('テスト中…').find((el) => el.tagName === 'SPAN' && el.style.marginLeft === '12px')?.style.color).toBe('var(--text-dim)');
});
