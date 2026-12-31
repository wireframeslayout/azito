/** Under this the request of a thread's next run is kept, and the start that has had no answer. */
export const workflowDraftKey = (threadId: number): string => `workflow-${threadId}`;
