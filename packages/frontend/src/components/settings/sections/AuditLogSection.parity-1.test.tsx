import { act, fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import AuditLogSection from './AuditLogSection';

const mocks = vi.hoisted(() => ({ api: vi.fn() }));
vi.mock('../../../api/client', () => ({ api: mocks.api, apiWithStatus: vi.fn() }));
vi.mock('react-i18next', async (importOriginal) => {
  const t = (key: string) => key;
  return { ...await importOriginal<typeof import('react-i18next')>(), useTranslation: () => ({ t, i18n: { language: 'en' } }) };
});

it('P1027: 直近100件を出来事・詳細・実行者の札・相対時刻（絶対時刻はホバー）で出し、更新できる', async () => {
  window.matchMedia = ((query: string) => ({ matches: false, media: query, addEventListener: vi.fn(), removeEventListener: vi.fn() })) as unknown as typeof window.matchMedia;
  const ts = '2026-01-02T03:04:05.000Z';
  mocks.api.mockResolvedValue([{ id: 1, ts, actorClass: 'task', actorId: 7, event: 'token.rotated', detail: { by: 'x' } }]);
  await act(async () => { render(<AuditLogSection />); });
  expect(mocks.api).toHaveBeenCalledWith('/audit-log?limit=100');
  expect(screen.getByText('token.rotated')).toBeInTheDocument();
  expect(screen.getByText('{"by":"x"}')).toBeInTheDocument();
  expect(screen.getByText('task:7')).toBeInTheDocument();
  expect(screen.getByTitle(ts).textContent).toBeTruthy();
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'common:actions.refresh' })); });
  expect(mocks.api).toHaveBeenCalledTimes(2);
});
