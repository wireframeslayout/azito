// What a notice and the waiting item it tells of are matched by.

/** A notice of a conversation's request, or of what a task waits for. Null for one that tells of no waiting item. */
export function noticeKey(notice: { kind: string; requestId?: number; taskId?: number }): string | null {
  if (notice.requestId !== undefined) return `session_request:${notice.requestId}`;
  const waits = notice.kind === 'qa' || notice.kind === 'plan_approval' || notice.kind === 'execution_approval';
  return waits && notice.taskId !== undefined ? `task:${notice.taskId}:${notice.kind}` : null;
}

/** The keys of the notices an item of the list is told of by. */
export function itemNoticeKeys(item: { source: string; itemId: string; threadId: number | null }): string[] {
  if (item.source === 'session_request') return [`session_request:${item.itemId}`];
  if (item.threadId === null) return [];
  if (item.source === 'execution_approval') return [`task:${item.threadId}:execution_approval`];
  if (item.source === 'run_decision') return [`task:${item.threadId}:qa`, `task:${item.threadId}:plan_approval`];
  return [];
}
