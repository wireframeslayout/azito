import type { Effort, ExecutionHarness, PermissionMode } from '@azito/contract';

export type { Effort, ExecutionHarness, PermissionMode };

/** Named AI launch settings: harness, model, effort, permission mode and extra arguments. */
export interface ExecutionProfile {
  id: number;
  name: string;
  label: string;
  harness: ExecutionHarness;
  model: string | null;
  effort: Effort | null;
  permissionMode: PermissionMode;
  extraArgs: string[];
  /** The Unit the profile was copied from at migration time; only recorded, not a foreign key. */
  sourceUnitId: number | null;
  rev: number;
  createdAt: string;
  updatedAt: string;
}

export interface CreateExecutionProfileInput {
  name: string;
  label: string;
  harness: ExecutionHarness;
  model?: string | null;
  effort?: Effort | '' | null;
  permissionMode: PermissionMode;
  extraArgs?: string[];
}

export interface UpdateExecutionProfileInput {
  id: number;
  rev: number;
  label?: string;
  harness?: ExecutionHarness;
  model?: string | null;
  effort?: Effort | '' | null;
  permissionMode?: PermissionMode;
  extraArgs?: string[];
}

/** Every field an update writes, with omitted inputs already resolved to the current ones. */
export interface ExecutionProfileFields {
  label: string;
  harness: ExecutionHarness;
  model: string | null;
  effort: Effort | null;
  permissionMode: PermissionMode;
  extraArgs: string[];
}

export interface ExecutionProfileErrorDetails {
  argument?: string;
  reason?: string;
  current?: ExecutionProfile;
}

/** A refusal the API answers with: `status` is the HTTP status, `details` goes into the body. */
export class ExecutionProfileError extends Error {
  constructor(
    readonly status: 400 | 404 | 409,
    readonly code: string,
    message: string,
    readonly details: ExecutionProfileErrorDetails = {},
  ) {
    super(message);
    this.name = 'ExecutionProfileError';
  }
}
