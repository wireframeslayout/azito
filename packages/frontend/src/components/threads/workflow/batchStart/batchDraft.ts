import { EMPTY_SELECTION, type BatchSelection } from './batchModel';

const KEY_PREFIX = 'azito.workflow.batch.';
const keyOf = (threadId: number) => `azito.workflow.batch.${threadId}`;

/** What was chosen for a batch of the thread and not yet started. */
export function loadBatchDraft(threadId: number): BatchSelection {
  try {
    const saved = localStorage.getItem(keyOf(threadId));
    const value = saved === null ? null : JSON.parse(saved) as BatchSelection;
    return value && Array.isArray(value.items) && Array.isArray(value.left) ? value : EMPTY_SELECTION;
  } catch {
    return EMPTY_SELECTION;
  }
}

export function saveBatchDraft(threadId: number, selection: BatchSelection): void {
  try {
    if (selection === EMPTY_SELECTION) localStorage.removeItem(keyOf(threadId));
    else localStorage.setItem(keyOf(threadId), JSON.stringify(selection));
  } catch {
    // The choice stays on the screen when the browser keeps nothing.
  }
}

/** The threads whose batch holds a request the person wrote and has not sent. */
export function unsentBatchDraftCount(): number {
  return Object.keys(localStorage).filter((key) => {
    if (!key.startsWith(KEY_PREFIX)) return false;
    const { items, left } = loadBatchDraft(Number(key.slice(KEY_PREFIX.length)));
    return [...items, ...left].some((item) => item.request !== null);
  }).length;
}
