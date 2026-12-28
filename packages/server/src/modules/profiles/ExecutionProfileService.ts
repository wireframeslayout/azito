import { EFFORTS } from '@azito/contract';
import {
  ExecutionProfileError,
  type CreateExecutionProfileInput,
  type Effort,
  type ExecutionHarness,
  type ExecutionProfile,
  type ExecutionProfileFields,
  type UpdateExecutionProfileInput,
} from './ExecutionProfile';
import { checkExtraArgs } from './extraArgs';
import type { SqliteExecutionProfileRepository } from './SqliteExecutionProfileRepository';

const NAME_PATTERN = /^[a-z0-9][a-z0-9-]*$/;
const NAME_MAX_LENGTH = 64;

function assertValidName(name: string): void {
  if (name.length === 0 || name.length > NAME_MAX_LENGTH || !NAME_PATTERN.test(name)) {
    throw new ExecutionProfileError(400, 'invalid_name', 'An execution profile name is 1-64 characters of a-z, 0-9 and -');
  }
}

function normalizeModel(model: string | null | undefined): string | null {
  if (model === null || model === undefined) return null;
  const trimmed = model.trim();
  return trimmed === '' ? null : trimmed;
}

function normalizeEffort(effort: Effort | '' | null | undefined): Effort | null {
  if (effort === null || effort === undefined || effort === '') return null;
  if (!(EFFORTS as readonly string[]).includes(effort)) {
    throw new ExecutionProfileError(400, 'invalid_effort', 'Invalid effort');
  }
  return effort;
}

function assertValidExtraArgs(harness: ExecutionHarness, extraArgs: readonly string[]): void {
  const problem = checkExtraArgs(harness, extraArgs);
  if (!problem) return;
  const details = problem.argument === undefined
    ? { reason: problem.reason }
    : { argument: problem.argument, reason: problem.reason };
  throw new ExecutionProfileError(400, 'invalid_extra_args', problem.reason, details);
}

function notFound(): ExecutionProfileError {
  return new ExecutionProfileError(404, 'not_found', 'Execution profile not found');
}

export class ExecutionProfileService {
  constructor(private repo: SqliteExecutionProfileRepository) {}

  list(): ExecutionProfile[] {
    return this.repo.findAll();
  }

  create(input: CreateExecutionProfileInput): ExecutionProfile {
    assertValidName(input.name);
    const extraArgs = input.extraArgs ?? [];
    assertValidExtraArgs(input.harness, extraArgs);
    const result = this.repo.create({
      name: input.name,
      label: input.label,
      harness: input.harness,
      model: normalizeModel(input.model),
      effort: normalizeEffort(input.effort),
      permissionMode: input.permissionMode,
      extraArgs,
    });
    if (result.kind === 'name_taken') {
      throw new ExecutionProfileError(409, 'name_taken', 'An execution profile with this name already exists');
    }
    return result.profile;
  }

  update(name: string, input: UpdateExecutionProfileInput): ExecutionProfile {
    assertValidName(name);
    const current = this.repo.findByName(name);
    if (!current) throw notFound();
    const fields: ExecutionProfileFields = {
      label: input.label !== undefined ? input.label : current.label,
      harness: input.harness !== undefined ? input.harness : current.harness,
      model: input.model !== undefined ? normalizeModel(input.model) : current.model,
      effort: input.effort !== undefined ? normalizeEffort(input.effort) : current.effort,
      permissionMode: input.permissionMode !== undefined ? input.permissionMode : current.permissionMode,
      extraArgs: input.extraArgs !== undefined ? input.extraArgs : current.extraArgs,
    };
    assertValidExtraArgs(fields.harness, fields.extraArgs);
    const result = this.repo.update(name, input.rev, fields);
    if (result.kind === 'updated') return result.profile;
    if (result.kind === 'not_found') throw notFound();
    throw new ExecutionProfileError(409, 'stale', 'The execution profile was changed since it was read', { current: result.current });
  }

  delete(name: string): void {
    assertValidName(name);
    if (!this.repo.delete(name)) throw notFound();
  }
}
