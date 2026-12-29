import type { SqliteDatabase } from '../../shared/db/Database';
import type { ExecutionProfile, ExecutionProfileFields } from './ExecutionProfile';

interface ExecutionProfileRow {
  id: number;
  name: string;
  label: string;
  harness: ExecutionProfile['harness'];
  model: string | null;
  effort: ExecutionProfile['effort'];
  permission_mode: ExecutionProfile['permissionMode'];
  extra_args: string;
  source_unit_id: number | null;
  rev: number;
  created_at: string;
  updated_at: string;
}

export interface NewExecutionProfile extends ExecutionProfileFields {
  name: string;
}

export type CreateExecutionProfileResult =
  | { kind: 'created'; profile: ExecutionProfile }
  | { kind: 'name_taken' };

export type UpdateExecutionProfileResult =
  | { kind: 'updated'; profile: ExecutionProfile }
  | { kind: 'not_found' }
  | { kind: 'stale'; current: ExecutionProfile };

function toExecutionProfile(row: ExecutionProfileRow): ExecutionProfile {
  const extraArgs = JSON.parse(row.extra_args) as unknown;
  if (!Array.isArray(extraArgs) || extraArgs.some((arg) => typeof arg !== 'string')) {
    throw new Error(`Execution profile ${row.id} holds invalid extra_args JSON`);
  }
  return {
    id: row.id,
    name: row.name,
    label: row.label,
    harness: row.harness,
    model: row.model,
    effort: row.effort,
    permissionMode: row.permission_mode,
    extraArgs,
    sourceUnitId: row.source_unit_id,
    rev: row.rev,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export class SqliteExecutionProfileRepository {
  constructor(private db: SqliteDatabase) {}

  findAll(): ExecutionProfile[] {
    const rows = this.db.prepare('SELECT * FROM execution_profiles ORDER BY name').all() as ExecutionProfileRow[];
    return rows.map(toExecutionProfile);
  }

  findByName(name: string): ExecutionProfile | null {
    const row = this.db.prepare('SELECT * FROM execution_profiles WHERE name = ?').get(name) as ExecutionProfileRow | undefined;
    return row ? toExecutionProfile(row) : null;
  }

  create(input: NewExecutionProfile): CreateExecutionProfileResult {
    try {
      this.db.prepare(
        `INSERT INTO execution_profiles (name, label, harness, model, effort, permission_mode, extra_args, source_unit_id, rev)
         VALUES (?, ?, ?, ?, ?, ?, ?, NULL, 1)`,
      ).run(input.name, input.label, input.harness, input.model, input.effort, input.permissionMode, JSON.stringify(input.extraArgs));
    } catch (err) {
      if ((err as { code?: string }).code === 'SQLITE_CONSTRAINT_UNIQUE') return { kind: 'name_taken' };
      throw err;
    }
    const profile = this.findByName(input.name);
    if (!profile) throw new Error('The created execution profile could not be read back');
    return { kind: 'created', profile };
  }

  /** Updates only when the stored row still has `id` and `rev`; the revision is bumped atomically. */
  update(name: string, id: number, rev: number, fields: ExecutionProfileFields): UpdateExecutionProfileResult {
    const result = this.db.prepare(
      `UPDATE execution_profiles
       SET label = ?, harness = ?, model = ?, effort = ?, permission_mode = ?, extra_args = ?, rev = rev + 1, updated_at = datetime('now')
       WHERE name = ? AND id = ? AND rev = ?`,
    ).run(fields.label, fields.harness, fields.model, fields.effort, fields.permissionMode, JSON.stringify(fields.extraArgs), name, id, rev);
    if (result.changes > 0) {
      const profile = this.findByName(name);
      if (!profile) throw new Error('The updated execution profile could not be read back');
      return { kind: 'updated', profile };
    }
    const current = this.findByName(name);
    return current ? { kind: 'stale', current } : { kind: 'not_found' };
  }

  delete(name: string): boolean {
    return this.db.prepare('DELETE FROM execution_profiles WHERE name = ?').run(name).changes > 0;
  }
}
