import type { UnclosedWindowView } from '@azito/contract';
import type { TFunction } from 'i18next';
import type { ToastOptions } from '../hooks/useToast';
import type { TerminalOpenTarget } from './terminalTargetOpen';

/** Says that a stopped start still has its window (`start_not_stopped`), with the way to its terminal. */
export function showStartNotStopped(
  { threadId, serverName, windowName, windowId }: UnclosedWindowView,
  t: TFunction,
  showToast: (message: string, options?: ToastOptions) => void,
  openTerminal: ((target: TerminalOpenTarget) => void) | null,
): void {
  const action = openTerminal && windowId !== null
    ? { label: t('tasks:actions.openTerminal'), onClick: () => openTerminal({ serverName, windowId, target: '' }) }
    : undefined;
  showToast(t('tasks:actions.startNotStopped', { thread: threadId, window: windowName, server: serverName }), { error: true, action });
}
