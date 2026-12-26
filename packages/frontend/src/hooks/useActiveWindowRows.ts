import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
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
  /** What the conversation is doing or waiting for; `error` also on the finished row of a failed turn. */
  chatMark?: ChatMark;
}

export function useActiveWindowRows(data: ActivityTitleData) {
  const { entries, finishedEntries } = useAgentActivity();
  const chats = useChatSessions();
  const { t } = useTranslation('chat');

  const rows = useMemo<ActiveWindowRow[]>(() => {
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
        title: chat.title ?? t('untitled', { id: chat.id }),
        key: activityKey(chat.serverName, '', undefined, chat.id),
        serverName: chat.serverName,
        target: '',
        projectId: chat.projectId,
        sessionId: chat.id,
        chatMark: mark,
        status: 'running',
        activityStatus: isWorking(mark) ? 'working' : 'blocked',
      });
    }
    const runningKeys = new Set(running.map((r) => r.key));
    const finishedRows: ActiveWindowRow[] = finishedEntries
      .filter((e) => !runningKeys.has(activityKeyForEntry(e)))
      .map((e) => ({
        title: e.sessionId != null ? e.label ?? t('untitled', { id: e.sessionId }) : resolveActivityTitle(e, data),
        key: activityKeyForEntry(e),
        sessionId: e.sessionId,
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
      }));
    return sortActiveWindowRows([...running, ...finishedRows]);
  }, [entries, finishedEntries, data, chats, t]);

  const blockedCount = rows.filter((r) => r.status === 'running' && r.activityStatus === 'blocked').length;

  const totalCount = rows.filter(isAttentionRow).length;
  return { rows, blockedCount, totalCount, historyCount: rows.length - totalCount };
}
