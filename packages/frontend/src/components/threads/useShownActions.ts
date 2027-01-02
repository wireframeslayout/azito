import { useEffect } from 'react';
import { useIsMobile } from '../../hooks/useIsMobile';
import { buildGroups, type ListKind } from '../actions/listModel';
import { useOptionalActionStore, useWaitingList } from '../actions/useWaitingItems';
import type { TabSet } from '../frame/next/tabs/useNextTabs';

interface ShownActionsOptions {
  threadId: number;
  /** Whether the thread is read: its tabs are not drawn before. */
  isRead: boolean;
  tabs: Pick<TabSet, 'offer' | 'select'>;
  showActions: ListKind | undefined;
  onActionsShown: (() => void) | undefined;
}

/** Brings forward what was asked for: the confirmations, with the first of them opened, or the to-dos. */
export function useShownActions({ threadId, isRead, tabs, showActions, onActionsShown }: ShownActionsOptions): void {
  const store = useOptionalActionStore();
  const list = useWaitingList();
  const narrow = useIsMobile();
  useEffect(() => {
    if (!isRead || showActions === undefined || !store || !list) return;
    tabs.offer('thread-actions', { threadId, list: showActions }, `conversations:${threadId}`, !narrow);
    tabs.select(`thread-actions:${threadId}:${showActions}`);
    const first = showActions === 'confirm' ? buildGroups(list.items, {}, threadId, 'confirm')[0]?.rows[0].item : undefined;
    if (first) store.requestOpen({ source: first.source, id: first.itemId }, threadId, 'confirm');
    onActionsShown?.();
    // Once for what is asked, when what it needs is read; not again as the list changes.
  }, [showActions, isRead, list !== null]);
}
