import type { RouteBody } from '@azito/contract';
import { callApiAt } from '../api/contractClient';

export interface TaskWindowExtra {
  windowType?: string;
  workerType?: string;
  workerModel?: string;
  workingDirectory?: string;
  ref?: string;
}

/** A failure is an answer, not a throw: whoever asks has to look before going on. */
export type TaskWindowAttachment = { ok: true; tmuxTarget: string } | { ok: false; reason: string };

export async function attachTaskWindow(
  taskId: number, serverName: string, tmuxTarget: string, label: string, extra?: TaskWindowExtra,
): Promise<TaskWindowAttachment> {
  const body: Record<string, unknown> = { server_name: serverName, tmux_target: tmuxTarget, label: label || null };
  if (extra?.ref) body['ref'] = extra.ref;
  if (extra?.windowType) body['window_type'] = extra.windowType;
  if (extra?.workerType) body['worker_type'] = extra.workerType;
  if (extra?.workerModel) body['worker_model'] = extra.workerModel;
  if (extra?.workingDirectory) body['working_directory'] = extra.workingDirectory;
  try {
    const res: { error?: string; tmuxTarget?: string } = await callApiAt('POST /api/tasks/:id/windows', `/tasks/${taskId}/windows`, { body: body as RouteBody<'POST /api/tasks/:id/windows'> });
    if (res.error || !res.tmuxTarget) return { ok: false, reason: res.error ?? 'missing tmuxTarget' };
    return { ok: true, tmuxTarget: res.tmuxTarget };
  } catch (err) {
    return { ok: false, reason: err instanceof Error ? err.message : String(err) };
  }
}
