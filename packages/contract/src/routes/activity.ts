import { z } from 'zod';

/** Vocabulary of agent activity, shared by the operations routes and the events WebSocket. */
export const activitySourceSchema = z.enum(['operation', 'manual', 'supervised']);
export const activityStatusSchema = z.enum(['working', 'blocked']);
export const stopReasonSchema = z.enum(['completed', 'interrupted', 'deleted', 'offline', 'api_error', 'unknown']);

/** What describes a running agent, wherever it is reported. */
export const agentDescriptionFields = {
  serverName: z.string(),
  target: z.string(),
  source: activitySourceSchema,
  /** True only while the key is a registered execution run of a Unit. */
  operation: z.boolean(),
  taskId: z.number().optional(),
  label: z.string().optional(),
  labelSource: z.enum(['auto', 'user']).optional(),
  taskTitle: z.string().optional(),
  workerType: z.string().optional(),
  windowType: z.string().optional(),
  paneTitle: z.string().optional(),
  paneCommand: z.string().optional(),
  projectId: z.number().optional(),
  status: activityStatusSchema.optional(),
  paneName: z.string().optional(),
  windowId: z.number().optional(),
};
