import { z } from 'zod';

/** The harnesses an execution profile can start. */
export const EXECUTION_HARNESSES = ['claude', 'codex'] as const;
export type ExecutionHarness = (typeof EXECUTION_HARNESSES)[number];

/** The effort values a conversation and an execution profile share. */
export const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'] as const;
export type Effort = (typeof EFFORTS)[number];

/** `bypassPermissions`: no prompts (the default). `default`: ask before changes and commands. */
export const PERMISSION_MODES = ['bypassPermissions', 'default'] as const;
export type PermissionMode = (typeof PERMISSION_MODES)[number];

/** A model name a conversation or an execution profile may be given. */
export const MODEL_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._\[\]:-]{0,99}$/;
export const modelSchema = z.string().regex(MODEL_PATTERN);
