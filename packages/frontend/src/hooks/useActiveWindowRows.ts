import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { formatWindowId } from '@azito/shared';
import { markOf } from '../components/chat/SessionMark';
import { activeChats, isWorking, type ChatMark } from '../lib/chatActivity';
import { useChatSessions } from './useChatSessions';
import { resolveActivityTitle, type ActivityTitleData } from '../lib/windowDisplay';
import { useAgentActivity } from './useAgentActivity';
import { activityKey, activityKeyForEntry } from '../lib/finishedWindows';
import { isAttentionRow, sortActiveWindowRows } from '../lib/sortActiveWindowRows';

export interface ActiveWindowRow {
  title: string;
  key: string;
  serverName: string;
  target: string;
  windowId?: number;
  label?: string;
  labelSource?: 'auto' | 'user';
  taskTitle?: string;
  workerType?: string;
  windowType?: string;
  paneTitle?: string;
  paneCommand?: string;
  taskId?: number;
  projectId?: number;
  status: 'running' | 'finished';
  activityStatus?: 'working' | 'blocked';
  finishedAt?: number;
  seenAt?: number;
  paneName?: string;
  /** Set on a headless conversation's row, which opens that conversation (`target` is empty). */
  sessionId?: number;
  /** The conversation's own title, without the W-number the row shows; null while it has none. */
  sessionTitle?: string | null;
  sessionNumber?: number;
  /** What the conversation is doing or waiting for; `error` also on the finished row of a failed turn. */
  chatMark?: ChatMark;
}

export function useActiveWindowRows(data: ActivityTitleData) {
  const { entries, finishedEntries } = useAgentActivity();
  const chats = useChatSessions();
  const { t } = useTranslation('chat');

  const rows = useMemo<ActiveWindowRow[]>(() => {
    const chatLine = (title: string | null, number: number): string =>
      title ? `${title} · ${formatWindowId(number)}` : t('untitled', { number });
    const running: ActiveWindowRow[] = Array.from(entries.values())
      .filter((e) => e.running)
      .map((e) => ({
        title: resolveActivityTitle(e, data),
        key: activityKey(e.serverName, e.target, e.windowId),
        serverName: e.serverName,
        target: e.target,
        windowId: e.windowId,
        label: e.label,
        labelSource: e.labelSource,
        taskTitle: e.taskTitle,
        workerType: e.workerType,
        windowType: e.windowType,
        paneTitle: e.paneTitle,
        paneCommand: e.paneCommand,
        taskId: e.taskId,
        projectId: e.projectId,
        status: 'running',
        activityStatus: e.status,
        paneName: e.paneName,
      }));
    for (const chat of activeChats(chats)) {
      const mark = markOf(chat);
      running.push({
        title: chatLine(chat.title, chat.number),
        key: activityKey(chat.serverName, '', undefined, chat.id),
        serverName: chat.serverName,
        target: '',
        projectId: chat.projectId,
        sessionId: chat.id,
        sessionTitle: chat.title,
        sessionNumber: chat.number,
        chatMark: mark,
        status: 'running',
        activityStatus: isWorking(mark) ? 'working' : 'blocked',
      });
    }
    const runningKeys = new Set(running.map((r) => r.key));
    const finishedRows: ActiveWindowRow[] = finishedEntries
      .filter((e) => !runningKeys.has(activityKeyForEntry(e)))
      .map((e) => {
        if (e.sessionId == null) {
          return {
            title: resolveActivityTitle(e, data),
            key: activityKeyForEntry(e),
            sessionId: e.sessionId,
            serverName: e.serverName,
            target: e.target,
            windowId: e.windowId,
            label: e.label,
            labelSource: e.labelSource,
            taskTitle: e.taskTitle,
            workerType: e.workerType,
            windowType: e.windowType,
            paneTitle: e.paneTitle,
            paneCommand: e.paneCommand,
            taskId: e.taskId,
            projectId: e.projectId,
            status: 'finished',
            finishedAt: e.finishedAt,
            seenAt: e.seenAt,
            paneName: e.paneName,
          };
        }
        const chat = chats.find((c) => c.id === e.sessionId);
        const sessionNumber = e.sessionNumber ?? chat?.number;
        const sessionTitle = e.label ?? chat?.title ?? null;
        const title = sessionNumber !== undefined
          ? chatLine(sessionTitle, sessionNumber)
          : sessionTitle ?? t('title');
        return {
          title,
          key: activityKeyForEntry(e),
          sessionId: e.sessionId,
          sessionTitle,
          sessionNumber,
          chatMark: e.failed ? 'error' as const : undefined,
          serverName: e.serverName,
          target: e.target,
          windowId: e.windowId,
          label: e.label,
          labelSource: e.labelSource,
          taskTitle: e.taskTitle,
          workerType: e.workerType,
          windowType: e.windowType,
          paneTitle: e.paneTitle,
          paneCommand: e.paneCommand,
          taskId: e.taskId,
          projectId: e.projectId,
          status: 'finished',
          finishedAt: e.finishedAt,
          seenAt: e.seenAt,
          paneName: e.paneName,
        };
      });
    return sortActiveWindowRows([...running, ...finishedRows]);
  }, [entries, finishedEntries, data, chats, t]);

  const blockedCount = rows.filter((r) => r.status === 'running' && r.activityStatus === 'blocked').length;

  const totalCount = rows.filter(isAttentionRow).length;
  return { rows, blockedCount, totalCount, historyCount: rows.length - totalCount };
}
