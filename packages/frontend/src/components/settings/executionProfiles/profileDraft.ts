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
  extraArgs: ArgRow[];
}

export interface ArgRow {
  value: string;
  /** Added on this screen: left empty, it is not saved. An empty argument the hub already had is one. */
  added: boolean;
}

export type DraftField = keyof ProfileDraft;

const FIELDS: readonly DraftField[] = ['name', 'label', 'harness', 'model', 'effort', 'permissionMode', 'extraArgs'];

export function blankDraft(): ProfileDraft {
  return { name: '', label: '', harness: WORKFLOW_HARNESS, model: '', effort: '', permissionMode: 'bypassPermissions', extraArgs: [] };
}

export function draftOf(profile: ExecutionProfile): ProfileDraft {
  const { name, label, harness, model, effort, permissionMode, extraArgs } = profile;
  return { name, label, harness, model: model ?? '', effort: effort ?? '', permissionMode, extraArgs: extraArgs.map((value) => ({ value, added: false })) };
}

export function usableInWorkflows(profile: Pick<ExecutionProfile, 'harness' | 'extraArgs'>): boolean {
  return profile.harness === WORKFLOW_HARNESS && profile.extraArgs.length === 0;
}

export const argValues = (rows: readonly ArgRow[]): string[] => rows.map((row) => row.value);

const comparable = (draft: ProfileDraft, field: DraftField): string => JSON.stringify(field === 'extraArgs' ? argValues(draft.extraArgs) : draft[field]);

export function differingFields(a: ProfileDraft, b: ProfileDraft): DraftField[] {
  return FIELDS.filter((field) => comparable(a, field) !== comparable(b, field));
}

/** As the hub would store it. */
export function normalized(draft: ProfileDraft): ProfileDraft {
  return { ...draft, label: draft.label.trim(), model: draft.model.trim(), extraArgs: draft.extraArgs.filter((row) => !row.added || row.value.trim() !== '') };
}

export function createBody(draft: ProfileDraft): CreateBody {
  const { name, label, harness, model, effort, permissionMode, extraArgs } = normalized(draft);
  return { name, label, harness, model: model || null, effort: effort || null, permissionMode, extraArgs: argValues(extraArgs) };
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
    ...(changed.has('extraArgs') && { extraArgs: argValues(extraArgs) }),
  };
}

/** `current`, with the fields changed here put onto it. */
export function rebase(mine: readonly DraftField[], draft: ProfileDraft, current: ProfileDraft): ProfileDraft {
  return { ...current, ...Object.fromEntries(mine.map((field) => [field, draft[field]])) };
}

interface ModelChoice {
  model: string;
  /** A model that was dropped because the harness does not have it: something has to be chosen in its place. */
  dropped: string | null;
}

/** What becomes of `model` when it meets a harness it was not chosen for. */
export function modelFor(model: string, models: readonly { id: string }[]): ModelChoice {
  if (model === '' || models.some((m) => m.id === model)) return { model, dropped: null };
  return { model: '', dropped: model };
}
