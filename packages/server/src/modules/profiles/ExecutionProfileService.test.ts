import Database from 'better-sqlite3';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { applyMigrations } from '../../shared/db/Database';
import { ExecutionProfileError, type CreateExecutionProfileInput } from './ExecutionProfile';
import { ExecutionProfileService } from './ExecutionProfileService';
import { SqliteExecutionProfileRepository } from './SqliteExecutionProfileRepository';

let db: Database.Database;
let service: ExecutionProfileService;

beforeAll(() => {
  db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  applyMigrations(db, {});
  service = new ExecutionProfileService(new SqliteExecutionProfileRepository(db));
});

afterAll(() => db.close());

beforeEach(() => {
  db.exec('DELETE FROM execution_profiles WHERE id > 0');
});

function input(overrides: Partial<CreateExecutionProfileInput> = {}): CreateExecutionProfileInput {
  return { name: 'alpha', label: 'Alpha', harness: 'claude', permissionMode: 'bypassPermissions', ...overrides };
}

function refusal(work: () => unknown): ExecutionProfileError {
  try {
    work();
  } catch (err) {
    expect(err).toBeInstanceOf(ExecutionProfileError);
    return err as ExecutionProfileError;
  }
  throw new Error('expected an ExecutionProfileError');
}

describe('ExecutionProfileService', () => {
  it('lists profiles sorted by name', () => {
    service.create(input({ name: 'zeta', label: 'Zeta' }));
    service.create(input({ name: 'alpha', label: 'Alpha' }));
    expect(service.list().map((profile) => profile.name)).toEqual(['alpha', 'zeta']);
  });

  it('creates a profile with normalized model/effort and trimmed extra arguments as given', () => {
    const created = service.create(input({
      model: '  model-x  ', effort: '', extraArgs: ['--settings', '/path/file.json'],
    }));
    expect(created).toMatchObject({
      name: 'alpha', label: 'Alpha', harness: 'claude', model: 'model-x', effort: null,
      permissionMode: 'bypassPermissions', extraArgs: ['--settings', '/path/file.json'], sourceUnitId: null, rev: 1,
    });
    expect(typeof created.id).toBe('number');
    expect(typeof created.createdAt).toBe('string');
    expect(typeof created.updatedAt).toBe('string');
    expect(service.create(input({ name: 'beta', model: '   ' }))).toMatchObject({ model: null, effort: null, extraArgs: [] });
  });

  it('refuses a duplicate name with 409 name_taken and leaves the existing profile', () => {
    service.create(input({ label: 'Original' }));
    const err = refusal(() => service.create(input({ label: 'Duplicate' })));
    expect(err.status).toBe(409);
    expect(err.code).toBe('name_taken');
    expect(service.list()).toMatchObject([{ name: 'alpha', label: 'Original' }]);
  });

  it.each(['Alpha', '-alpha', 'alpha_1', 'alpha space', '', 'a'.repeat(65)])('refuses the invalid name %j', (name) => {
    const err = refusal(() => service.create(input({ name })));
    expect(err.status).toBe(400);
    expect(err.code).toBe('invalid_name');
  });

  it('refuses a forbidden extra argument naming only the option and never its value', () => {
    const err = refusal(() => service.create(input({ extraArgs: ['--model=secret-value'] })));
    expect(err.status).toBe(400);
    expect(err.code).toBe('invalid_extra_args');
    expect(err.details.argument).toBe('--model');
    expect(err.details.reason).toBeTruthy();
    expect(`${err.message}${JSON.stringify(err.details)}`).not.toContain('secret-value');
  });

  it('refuses extra arguments that are too many, too long, or contain a newline or NUL', () => {
    for (const extraArgs of [
      Array.from({ length: 33 }, (_, i) => `a${i}`),
      ['secret-' + 'a'.repeat(1001)],
      ['line1\nline2'],
      ['a\0b'],
    ]) {
      const err = refusal(() => service.create(input({ extraArgs })));
      expect(err.status).toBe(400);
      expect(err.code).toBe('invalid_extra_args');
      expect(JSON.stringify(err.details)).not.toContain('secret-');
    }
  });

  it('updates only the fields given, keeps omitted ones, normalizes empty values, and bumps rev', () => {
    service.create(input({ model: 'm1', effort: 'high', extraArgs: ['--a'] }));
    const labelled = service.update('alpha', { rev: 1, label: 'Renamed' });
    expect(labelled).toMatchObject({ label: 'Renamed', harness: 'claude', model: 'm1', effort: 'high', extraArgs: ['--a'], rev: 2 });
    const cleared = service.update('alpha', { rev: 2, model: '  ', effort: '', extraArgs: ['--b'] });
    expect(cleared).toMatchObject({ label: 'Renamed', model: null, effort: null, extraArgs: ['--b'], rev: 3 });
  });

  it('answers 409 stale with the current profile when rev does not match', () => {
    service.create(input());
    const updated = service.update('alpha', { rev: 1, label: 'Newer' });
    const err = refusal(() => service.update('alpha', { rev: 1, label: 'Older' }));
    expect(err.status).toBe(409);
    expect(err.code).toBe('stale');
    expect(err.details.current).toEqual(updated);
    expect(service.list()).toMatchObject([{ label: 'Newer', rev: 2 }]);
  });

  it('answers 404 when updating or deleting a missing profile', () => {
    expect(refusal(() => service.update('missing', { rev: 1, label: 'x' })).status).toBe(404);
    const del = refusal(() => service.delete('missing'));
    expect(del.status).toBe(404);
    expect(del.code).toBe('not_found');
  });

  it('revalidates the existing extra arguments against a new harness', () => {
    service.create(input({ extraArgs: ['-m', 'secret-value'] }));
    const err = refusal(() => service.update('alpha', { rev: 1, harness: 'codex' }));
    expect(err.status).toBe(400);
    expect(err.code).toBe('invalid_extra_args');
    expect(err.details.argument).toBe('-m');
    expect(`${err.message}${JSON.stringify(err.details)}`).not.toContain('secret-value');
    expect(service.list()).toMatchObject([{ harness: 'claude', extraArgs: ['-m', 'secret-value'], rev: 1 }]);
  });

  it('refuses invalid extra arguments supplied by an update', () => {
    service.create(input());
    const err = refusal(() => service.update('alpha', { rev: 1, extraArgs: ['--effort=secret-value'] }));
    expect(err.status).toBe(400);
    expect(err.code).toBe('invalid_extra_args');
    expect(err.details.argument).toBe('--effort');
    expect(`${err.message}${JSON.stringify(err.details)}`).not.toContain('secret-value');
  });

  it('deletes an existing profile and does not check for workflow references', () => {
    service.create(input());
    service.delete('alpha');
    expect(service.list()).toEqual([]);
    expect(refusal(() => service.delete('alpha')).status).toBe(404);
  });
});
