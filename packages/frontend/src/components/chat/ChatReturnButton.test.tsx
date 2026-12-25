// @vitest-environment jsdom
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import ChatReturnButton from './ChatReturnButton';

const channel = vi.hoisted(() => ({ onConnected: undefined as (() => void) | undefined }));
vi.mock('react-i18next', async (importOriginal) => ({
  ...await importOriginal<typeof import('react-i18next')>(), useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock('../../hooks/useNotificationChannel', () => ({
  useNotificationChannel: (handlers: { onConnected?: () => void }) => { channel.onConnected = handlers.onConnected; },
}));
vi.mock('../../hooks/useCrossProjectNavigation', () => ({ useCrossProjectNavigation: () => ({ openChat: vi.fn() }) }));
vi.mock('../../hooks/useConfirm', () => ({ useConfirm: () => vi.fn() }));

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it('reads again who has the conversation after a reconnect', async () => {
  let sessions: unknown[] = [];
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(sessions))));
  render(<ChatReturnButton windowId={5} noticeSlot={null} />);
  await act(async () => {});
  expect(screen.queryByRole('button')).toBeNull();
  sessions = [{ id: 1, owner: 'cli', windowId: 5 }];
  await act(async () => { channel.onConnected!(); });
  expect(screen.getByRole('button', { name: 'cli.back' })).toBeTruthy();
});
