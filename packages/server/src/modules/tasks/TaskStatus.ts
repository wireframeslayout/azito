// 'pending_approval': blocked by the untrusted-input execution gate (Issue #328) — distinct from
// 'phase_review' (plan approval, happens AFTER the planning worker has already run with secrets
// injected). pending_approval is set BEFORE any worker/worktree/secret ever touches the task.
export const TASK_STATUSES = ['open', 'running', 'phase_review', 'pending_approval', 'waiting_input', 'review', 'in_progress', 'done', 'failed', 'archived'] as const;
export type TaskStatus = typeof TASK_STATUSES[number];

/** A task in one of these has a run that is working, or a question waiting for an answer. */
export const NON_TERMINAL_TASK_STATUSES = ['running', 'in_progress', 'phase_review', 'waiting_input'] as const;
