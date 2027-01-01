import { z } from 'zod';
import type { WebSocketDefinition } from './route';
import { agentDescriptionFields, stopReasonSchema } from './routes/activity';
import { heldAnswerSourceSchema, heldAnswerStateSchema } from './routes/heldAnswers';

const event = <T extends string, P extends z.ZodType>(type: T, payload: P) => z.object({ type: z.literal(type), payload });

const windowFields = { serverName: z.string(), sessionName: z.string(), windowName: z.string(), windowId: z.number().optional() };

/** One event of `/ws?mode=events`. */
export const notificationEventSchema = z.discriminatedUnion('type', [
  event('server:firewall', z.object({
    serverName: z.string(),
    diagnosis: z.object({
      state: z.enum(['blocked', 'missing_allow', 'unknown']),
      blockedBy: z.array(z.string()),
      commands: z.array(z.string()),
      checkedAt: z.number(),
      networkCategory: z.string().nullable(),
    }),
  })),
  event('automation:paused', z.object({
    automationId: z.number(), threadId: z.number(), projectId: z.number(), reason: z.enum(['changed', 'failures']),
  })),
  event('automation:approval_waiting', z.object({
    automationId: z.number(), threadId: z.number(), projectId: z.number(), numbers: z.array(z.number()),
  })),
  event('automation:issues_unreadable', z.object({ automationId: z.number(), threadId: z.number(), projectId: z.number() })),
  event('thread-references:updated', z.object({ threadId: z.number() })),
  event('subagents:updated', z.object({ windowId: z.number(), sessionId: z.string() })),
  event('sessions:updated', z.object({ serverName: z.string() })),
  event('thread-note:updated', z.object({ threadId: z.number().int().positive(), version: z.number().int().positive() })),
  event('task:status', z.object({
    taskId: z.number(), status: z.string(), title: z.string().optional(), projectId: z.number().optional(), reason: z.string().optional(),
    /** The number of the wait this tells of; nothing of what is asked. */
    waitNo: z.number().optional(),
  })),
  event('phase:completed', z.object({ taskId: z.number(), unitId: z.number(), phase: z.string(), summary: z.record(z.string(), z.unknown()).nullable() })),
  event('window:created', z.object(windowFields)),
  event('window:destroyed', z.object(windowFields)),
  event('window:renamed', z.object({ serverName: z.string(), target: z.string(), newName: z.string(), windowId: z.number().optional(), newTarget: z.string().optional() })),
  event('pane:exited', z.object(windowFields)),
  event('agent:activity', z.object({ ...agentDescriptionFields, running: z.boolean(), reason: stopReasonSchema.optional() })),
  event('supervisor:ready', z.object({ serverName: z.string(), target: z.string(), taskId: z.number().optional(), windowId: z.number().optional() })),
  event('browser:opened', z.object({ serverName: z.string(), groupId: z.string(), tabId: z.string(), url: z.string().nullable(), taskId: z.number().optional(), label: z.string().optional() })),
  event('agent-session:updated', z.object({ sessionId: z.number() })),
  event('agent-session:waiting', z.object({ sessionId: z.number(), requestId: z.number(), number: z.number(), projectId: z.number(), serverName: z.string(), title: z.string().nullable(), kind: z.enum(['question', 'permission']) })),
  event('action:updated', z.object({ actionId: z.number(), threadId: z.number() })),
  event('thread:updated', z.object({ threadId: z.number() })),
  event('held-answer:updated', z.object({ id: z.string(), source: heldAnswerSourceSchema, itemId: z.string(), state: heldAnswerStateSchema })),
  event('waiting-items:updated', z.object({})),
  event('workspace:refresh', z.object({})),
]);

export type NotificationEventMessage = z.infer<typeof notificationEventSchema>;

export const eventsWebSocket = {
  summary: 'What changed in the hub, pushed as it happens. The client sends nothing. The token is a query parameter.',
  path: '/ws',
  query: z.object({ mode: z.literal('events'), token: z.string() }),
  serverMessage: notificationEventSchema,
} satisfies WebSocketDefinition;
