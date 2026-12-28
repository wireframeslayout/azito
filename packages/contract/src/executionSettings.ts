/** The harnesses an execution profile can start. */
export const EXECUTION_HARNESSES = ['claude', 'codex'] as const;
export type ExecutionHarness = (typeof EXECUTION_HARNESSES)[number];

/** The effort values a conversation and an execution profile share. */
export const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'] as const;
export type Effort = (typeof EFFORTS)[number];

/** `bypassPermissions`: no prompts (the default). `default`: ask before changes and commands. */
export const PERMISSION_MODES = ['bypassPermissions', 'default'] as const;
export type PermissionMode = (typeof PERMISSION_MODES)[number];
