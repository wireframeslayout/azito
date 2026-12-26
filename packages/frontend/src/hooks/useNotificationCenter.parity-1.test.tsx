import { act, fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NotificationCenterProvider } from './useNotificationCenter';
import { NotificationCenterPanel } from '../components/notifications/NotificationCenterPanel';

const mocks = vi.hoisted(() => ({ handlers: {} as Record<string, (p: unknown) => void>, openTaskInProject: vi.fn(), openTerminal: vi.fn() }));
vi.mock('./useAgentActivity', () => ({ useAgentActivity: () => ({ isWatched: () => false }) }));
vi.mock('./useNotificationChannel', () => ({ useNotificationChannel: (handlers: typeof mocks.handlers) => { mocks.handlers = handlers; } }));
vi.mock('./useCrossProjectNavigation', () => ({ useCrossProjectNavigation: () => ({ openTask: vi.fn(), openTaskInProject: mocks.openTaskInProject, openTerminal: mocks.openTerminal, openChat: vi.fn() }) }));
vi.mock('../components/notifications/NotificationToastStack', () => ({ NotificationToastStack: () => null }));
vi.mock('react-i18next', async (importOriginal) => {
  const t = (key: string, o?: Record<string, string>) => (o?.title ? `${key} ${o.title}` : key);
  return { ...await importOriginal<typeof import('react-i18next')>(), useTranslation: () => ({ t, i18n: { language: 'en' } }) };
});

beforeEach(() => { localStorage.clear(); vi.clearAllMocks(); });

const rows = () => Array.from(document.querySelectorAll<HTMLButtonElement>('.notification-row'));
function open() {
  const onClose = vi.fn();
  render(<NotificationCenterProvider><NotificationCenterPanel anchor={{ top: 0, left: 0 }} onClose={onClose} /></NotificationCenterProvider>);
  act(() => mocks.handlers.onTaskStatus({ taskId: 1, status: 'done', title: 'first', projectId: 5 }));
  act(() => mocks.handlers.onTaskStatus({ taskId: 2, status: 'error', title: 'second', projectId: 5 }));
  return onClose;
}
const unread = () => rows().filter((r) => r.querySelector('span[aria-hidden="true"]:last-child') && r.classList.contains('raised-surface'));

describe('通知センター', () => {
  it('P0642: 新しい順に、種類の印・本文・経過時間を出し、未読は太字と点', () => {
    open();
    const [newest, oldest] = rows();
    expect(newest).toHaveTextContent('notifications:kinds.taskFailed second');
    expect(oldest).toHaveTextContent('notifications:kinds.taskDone first');
    expect(newest.querySelector('svg')).not.toBeNull();
    expect(unread()).toHaveLength(2);
    const body = Array.from(newest.querySelectorAll('span')).find((s) => s.textContent === 'notifications:kinds.taskFailed second')!;
    expect(body.style.fontWeight).toBe('600');
    expect(body.parentElement!.lastElementChild!.textContent).not.toBe('');
  });

  it('P0643: 通知を押すと該当のタスクを開き、既読にする', () => {
    const onClose = open();
    fireEvent.click(rows()[1]);
    expect(mocks.openTaskInProject).toHaveBeenCalledWith(1, 5);
    expect(onClose).toHaveBeenCalled();
    expect(unread()).toHaveLength(1);
  });

  it('P0644: すべて既読にする', () => {
    open();
    fireEvent.click(screen.getByRole('button', { name: 'center.markAllRead' }));
    expect(unread()).toHaveLength(0);
    expect(rows()).toHaveLength(2);
  });

  it('P0645: 一覧を消す', () => {
    open();
    fireEvent.click(screen.getByRole('button', { name: 'center.clear' }));
    expect(rows()).toHaveLength(0);
    expect(screen.getByText('center.empty')).toBeInTheDocument();
  });
});
