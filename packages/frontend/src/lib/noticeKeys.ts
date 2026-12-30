// What a notice and the waiting item it tells of are matched by: the request itself, so that the next one of the same task or
// conversation is another.

/** The key of an item, as it is on screen. */
export function itemNoticeKey({ source, itemId, rev }: { source: string; itemId: string; rev: string }): string {
  // A conversation's request has a number of its own; what a run waits with is told by what is asked.
  return source === 'session_request' ? `session_request:${itemId}` : `${source}:${itemId}:${rev}`;
}

/** The key of the item a notice tells of; null where it does not say which, and the notice is shown. */
export function noticeKey(notice: { requestId?: number; wait?: string }): string | null {
  return notice.requestId !== undefined ? `session_request:${notice.requestId}` : notice.wait ?? null;
}
