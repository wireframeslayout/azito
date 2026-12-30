// What a notice and the waiting item it tells of are matched by: the one wait, so that the next one of the same task or
// conversation is another, also with the same words.

/** The key of an item, as it is on screen; null where no number tells its wait from another. */
export function itemNoticeKey({ source, itemId, waitNo }: { source: string; itemId: string; waitNo?: number }): string | null {
  // A conversation's request has a number of its own; a wait of a task has the one of the record that began it.
  if (source === 'session_request') return `session_request:${itemId}`;
  return waitNo === undefined ? null : `wait:${waitNo}`;
}

/** The key of the wait a notice tells of; null where it does not say which, and the notice is shown. */
export function noticeKey({ requestId, waitNo }: { requestId?: number; waitNo?: number }): string | null {
  if (requestId !== undefined) return `session_request:${requestId}`;
  return waitNo === undefined ? null : `wait:${waitNo}`;
}
