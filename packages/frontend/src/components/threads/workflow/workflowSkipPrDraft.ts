const keyOf = (threadId: number) => `azito.workflow.skipPr.${threadId}`;

/** Null means the person has not chosen a value; the current task (or continued run) remains the default. */
export function loadWorkflowSkipPrDraft(threadId: number): boolean | null {
  try {
    const value = localStorage.getItem(keyOf(threadId));
    return value === 'true' ? true : value === 'false' ? false : null;
  } catch {
    return null;
  }
}

export function saveWorkflowSkipPrDraft(threadId: number, value: boolean | null): void {
  try {
    if (value === null) localStorage.removeItem(keyOf(threadId));
    else localStorage.setItem(keyOf(threadId), String(value));
  } catch {
    // The workflow form remains usable when browser storage is unavailable.
  }
}
