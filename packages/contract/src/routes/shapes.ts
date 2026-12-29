import { z } from 'zod';

/** Shapes more than one area answers with. */
export const windowSchema = z.object({
  id: z.number(),
  ownerType: z.enum(['project', 'task']),
  projectId: z.number().nullable(),
  taskId: z.number().nullable(),
  serverName: z.string(),
  tmuxTarget: z.string(),
  muxRef: z.object({ kind: z.enum(['tmux', 'misao']), workspace: z.string(), window: z.string() }).optional(),
  label: z.string().nullable(),
  labelSource: z.enum(['auto', 'user']),
  isPrimary: z.boolean(),
  windowType: z.enum(['terminal', 'agent']),
  workerType: z.string().nullable(),
  workerModel: z.string().nullable(),
  agentSessionId: z.string().nullable(),
  claudeConfigDir: z.string().nullable().optional(),
  claudeConfigDirExplicit: z.boolean().nullable().optional(),
  claudePaneSessions: z.array(z.object({ sessionId: z.string(), configDir: z.string(), configDirExplicit: z.boolean().optional() })).optional(),
  launchCommand: z.string().nullable(),
  workingDirectory: z.string().nullable(),
  paneLayout: z.object({
    layout: z.string(),
    panes: z.array(z.object({
      index: z.number(), ordinal: z.number().optional(), command: z.string().nullable(), workingDirectory: z.string().nullable(), title: z.string().nullable(),
      workerType: z.string().optional(), agentSessionId: z.string().optional(), claudeConfigDir: z.string().optional(), claudeConfigDirExplicit: z.boolean().optional(),
    })),
  }).nullable(),
  sleeping: z.boolean(),
  messagingEnabled: z.boolean(),
  createdAt: z.string(),
  /** Whether "chat" on this window moves its conversation into a chat, not only what is shown. Given with a project's windows. */
  movableToChat: z.boolean().optional(),
});

export const repositoryProviderSchema = z.enum(['github', 'gitlab', 'other']);

export const muxKindSchema = z.enum(['tmux', 'misao']);
export const hostProfileSchema = z.object({ platform: z.enum(['linux', 'darwin', 'win32']), arch: z.enum(['x64', 'arm64']) }).nullable();
/** Why a server could not be measured before something was started on it (the start went ahead). */
export const resourceCheckSchema = z.object({ skipped: z.object({ reason: z.enum(['agent_outdated', 'unreachable', 'timeout', 'failed']) }) });
