import { z } from 'zod';
import { keptWorktreeSchema } from './keptWorktree';

/** A conversation the deletion of its project could not end. */
export const unendedConversationSchema = z.object({
  sessionId: z.number().int().positive(),
  /** The W-number. */
  number: z.number().int().positive(),
  title: z.string().nullable(),
  threadId: z.number().int().positive().nullable(),
  serverName: z.string(),
  /** The window a CLI has it in. */
  windowId: z.number().int().positive().nullable(),
  windowName: z.string().nullable(),
  reason: z.enum(['in_terminal', 'unreachable', 'not_stopped']),
  /** In English: what the host or the hub said. */
  detail: z.string(),
});

/** A Unit's worktree or window, which deleting a project leaves where it is. */
export const unitPlaceSchema = z.object({
  threadId: z.number().int().positive(),
  kind: z.enum(['worktree', 'window']),
  serverName: z.string(),
  /** The worktree's path, or the window's name. */
  place: z.string(),
  /** False when the server could not say whether it is still there. */
  checked: z.boolean(),
});

/** The window of a stopped start that was not seen to close (`start_not_stopped`). */
export const unclosedWindowSchema = z.object({
  threadId: z.number().int().positive(),
  serverName: z.string(),
  windowName: z.string(),
  windowId: z.number().int().positive().nullable(),
});

/** What a deleted project has left on its servers. */
export const projectLeftBehindSchema = z.object({
  worktrees: z.array(keptWorktreeSchema.extend({ threadId: z.number().int().positive() })),
  unitPlaces: z.array(unitPlaceSchema),
  /** Deleted with `evenIfUnreachable`: their server could not be reached to stop them. */
  conversations: z.array(unendedConversationSchema),
});

export type UnclosedWindowView = z.infer<typeof unclosedWindowSchema>;
export type UnendedConversationView = z.infer<typeof unendedConversationSchema>;
export type UnitPlaceView = z.infer<typeof unitPlaceSchema>;
export type ProjectLeftBehindView = z.infer<typeof projectLeftBehindSchema>;
