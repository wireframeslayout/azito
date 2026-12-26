import { CURRENT_GENERATION } from './db/generation/generations';

/**
 * Names of the things outside the database that are made from a task's number: the worktree folder, the branch, the window
 * and the temp files. Both database generations go on issuing the same numbers (an older version that was gone back to, and
 * this one), so what this build makes carries the generation: `g2-583`, never `task-583`.
 *
 * What already exists keeps its name: it is found by what the database recorded (the worktree path, the window name, the
 * temp file paths), and the old form is accepted wherever a name is read back.
 */
export function taskResourceName(taskId: number): string {
  return `g${CURRENT_GENERATION}-${taskId}`;
}

/** The mux workspace the conversations opened in a CLI are kept in, and the window of one of them. */
export const chatWorkspaceName = `g${CURRENT_GENERATION}-chat`;

export function chatWindowName(sessionId: number): string {
  return `g${CURRENT_GENERATION}-chat-${sessionId}`;
}

const TASK_NAME = /^(task-|g\d+-)(\d+)$/;

/** The task a folder name stands for, in either form; `legacy` for the form without a generation (`task-<id>`). */
export function parseTaskResourceName(name: string): { taskId: number; legacy: boolean } | null {
  const match = TASK_NAME.exec(name);
  return match ? { taskId: Number(match[2]), legacy: match[1] === 'task-' } : null;
}
