import type { RouteBody, RouteResponse } from '@azito/contract';
import type { Effort, PermissionMode } from '../../chat/sessionTypes';

export type ExecutionProfile = RouteResponse<'GET /api/execution-profiles'>[number];
export type Harness = ExecutionProfile['harness'];
type CreateBody = RouteBody<'POST /api/execution-profiles'>;
type ChangeBody = Omit<RouteBody<'PUT /api/execution-profiles/:name'>, 'id' | 'rev'>;

/** The only harness a workflow step can run with. */
const WORKFLOW_HARNESS: Harness = 'claude';

export interface ProfileDraft {
  name: string;
  label: string;
  harness: Harness;
  /** '' means the harness's own default; the same for `effort`. */
  model: string;
  effort: Effort | '';
  permissionMode: PermissionMode;
  extraArgs: string[];
}

export type DraftField = keyof ProfileDraft;

const FIELDS: readonly DraftField[] = ['name', 'label', 'harness', 'model', 'effort', 'permissionMode', 'extraArgs'];

export function blankDraft(): ProfileDraft {
  return { name: '', label: '', harness: WORKFLOW_HARNESS, model: '', effort: '', permissionMode: 'bypassPermissions', extraArgs: [] };
}

export function draftOf(profile: ExecutionProfile): ProfileDraft {
  const { name, label, harness, model, effort, permissionMode, extraArgs } = profile;
  return { name, label, harness, model: model ?? '', effort: effort ?? '', permissionMode, extraArgs: [...extraArgs] };
}

export function usableInWorkflows(profile: Pick<ExecutionProfile, 'harness' | 'extraArgs'>): boolean {
  return profile.harness === WORKFLOW_HARNESS && profile.extraArgs.length === 0;
}

const sameValue = (a: ProfileDraft[DraftField], b: ProfileDraft[DraftField]): boolean => JSON.stringify(a) === JSON.stringify(b);

export function differingFields(a: ProfileDraft, b: ProfileDraft): DraftField[] {
  return FIELDS.filter((field) => !sameValue(a[field], b[field]));
}

/** As the hub would store it. */
export function normalized(draft: ProfileDraft): ProfileDraft {
  return { ...draft, label: draft.label.trim(), model: draft.model.trim(), extraArgs: draft.extraArgs.filter((arg) => arg.trim() !== '') };
}

export function createBody(draft: ProfileDraft): CreateBody {
  const { name, label, harness, model, effort, permissionMode, extraArgs } = normalized(draft);
  return { name, label, harness, model: model || null, effort: effort || null, permissionMode, extraArgs };
}

/** Only what was changed since `base`: what was not touched stays as the hub has it. */
export function changeBody(base: ProfileDraft, draft: ProfileDraft): ChangeBody {
  const changed = new Set(differingFields(base, draft));
  const { label, harness, model, effort, permissionMode, extraArgs } = normalized(draft);
  return {
    ...(changed.has('label') && { label }),
    ...(changed.has('harness') && { harness }),
    ...(changed.has('model') && { model: model || null }),
    ...(changed.has('effort') && { effort: effort || null }),
    ...(changed.has('permissionMode') && { permissionMode }),
    ...(changed.has('extraArgs') && { extraArgs }),
  };
}

/** `current`, with what was changed here since `base` put onto it. */
export function rebase(base: ProfileDraft, draft: ProfileDraft, current: ProfileDraft): ProfileDraft {
  const mine = Object.fromEntries(differingFields(base, draft).map((field) => [field, draft[field]]));
  return { ...current, ...mine };
}

export interface ModelChoice {
  model: string;
  /** A model that was dropped because the harness does not have it: something has to be chosen in its place. */
  dropped: string | null;
}

/** What becomes of `model` when it meets a harness it was not chosen for. */
export function modelFor(model: string, models: readonly { id: string }[]): ModelChoice {
  if (model === '' || models.some((m) => m.id === model)) return { model, dropped: null };
  return { model: '', dropped: model };
}
