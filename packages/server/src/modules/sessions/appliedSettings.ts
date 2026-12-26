import type { Effort, PermissionMode } from './Session';

/** The settings the running agent process was started with, which may differ from the ones saved for its next start. */
export interface AppliedSettings {
  model: string | null;
  effort: Effort | null;
  permissionMode: PermissionMode;
}

/** Read back from what the runner keeps (see `launchSignature` in claudeArgs). */
export function appliedSettings(signature: string): AppliedSettings {
  const [model, effort, permissionMode] = JSON.parse(signature) as [string | null, Effort | null, PermissionMode];
  return { model, effort, permissionMode };
}
