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

  it('creates a profile with a trimmed label, normalized model/effort and extra arguments as given', () => {
    const created = service.create(input({
      label: '  Alpha  ', model: '  model-x  ', effort: '', extraArgs: ['--settings', '/path/file.json'],
    }));
    expect(created).toMatchObject({
      name: 'alpha', label: 'Alpha', harness: 'claude', model: 'model-x', effort: null,
      permissionMode: 'bypassPermissions', extraArgs: ['--settings', '/path/file.json'], sourceUnitId: null, rev: 1,
    });
    expect(typeof created.id).toBe('number');
    expect(typeof created.createdAt).toBe('string');
    expect(typeof created.updatedAt).toBe('string');
    expect(service.create(input({ name: 'beta', model: '   ' }))).toMatchObject({ model: null, effort: null, extraArgs: [] });
    expect(service.create(input({ name: 'gamma', model: 'claude-opus-4-6[1m]' })).model).toBe('claude-opus-4-6[1m]');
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

  it('accepts a 200-character label and trims surrounding whitespace', () => {
    const label = 'a'.repeat(200);
    expect(service.create(input({ label: `  ${label}  ` })).label).toBe(label);
  });

  it.each(['', '   ', 'a'.repeat(201), 'line1\nline2', 'line1\rline2', 'a\0b', '\nAlpha'])('refuses the invalid label %j', (label) => {
    const err = refusal(() => service.create(input({ label })));
    expect(err.status).toBe(400);
    expect(err.code).toBe('invalid_label');
    expect(service.list()).toEqual([]);
  });

  it.each(['bad model', '-bad', 'a'.repeat(101), 'has/slash'])('refuses the invalid model %j', (model) => {
    const err = refusal(() => service.create(input({ model })));
    expect(err.status).toBe(400);
    expect(err.code).toBe('invalid_model');
    expect(service.list()).toEqual([]);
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
    const created = service.create(input({ model: 'm1', effort: 'high', extraArgs: ['--a'] }));
    const labelled = service.update('alpha', { id: created.id, rev: 1, label: '  Renamed  ' });
    expect(labelled).toMatchObject({ label: 'Renamed', harness: 'claude', model: 'm1', effort: 'high', extraArgs: ['--a'], rev: 2 });
    const cleared = service.update('alpha', { id: created.id, rev: 2, model: '  ', effort: '', extraArgs: ['--b'] });
    expect(cleared).toMatchObject({ label: 'Renamed', model: null, effort: null, extraArgs: ['--b'], rev: 3 });
  });

  it('answers 409 stale with the current profile when rev or id does not match', () => {
    const created = service.create(input());
    const updated = service.update('alpha', { id: created.id, rev: 1, label: 'Newer' });
    for (const wrong of [{ id: created.id, rev: 1 }, { id: created.id + 100, rev: 2 }]) {
      const err = refusal(() => service.update('alpha', { ...wrong, label: 'Older' }));
      expect(err.status).toBe(409);
      expect(err.code).toBe('stale');
      expect(err.details.current).toEqual(updated);
    }
    expect(service.list()).toMatchObject([{ label: 'Newer', rev: 2 }]);
  });

  it('answers stale before checking the other fields of a stale update', () => {
    const created = service.create(input({ extraArgs: ['-m', 'secret-value'] }));
    for (const wrong of [{ id: created.id, rev: 99 }, { id: created.id + 100, rev: 1 }]) {
      const err = refusal(() => service.update('alpha', { ...wrong, label: '', harness: 'codex', extraArgs: ['--model=secret-value'] }));
      expect(err.status).toBe(409);
      expect(err.code).toBe('stale');
    }
    expect(service.list()).toMatchObject([{ label: 'Alpha', rev: 1 }]);
  });

  it('refuses a stale update from before a profile was deleted and recreated under the same name', () => {
    const original = service.create(input({ label: 'Original' }));
    service.update('alpha', { id: original.id, rev: original.rev, label: 'Changed' });
    service.delete('alpha');
    const recreated = service.create(input({ label: 'Recreated' }));
    expect(recreated.id).not.toBe(original.id);
    expect(recreated.rev).toBe(1);
    for (const old of [{ id: original.id, rev: 1 }, { id: original.id, rev: 2 }]) {
      const err = refusal(() => service.update('alpha', { ...old, label: 'Old request' }));
      expect(err.status).toBe(409);
      expect(err.code).toBe('stale');
      expect(err.details.current).toMatchObject({ id: recreated.id, label: 'Recreated', rev: 1 });
    }
    expect(service.list()).toMatchObject([{ id: recreated.id, label: 'Recreated', rev: 1 }]);
    expect(service.update('alpha', { id: recreated.id, rev: 1, label: 'Current request' }).label).toBe('Current request');
  });

  it('answers 404 when updating or deleting a missing profile', () => {
    expect(refusal(() => service.update('missing', { id: 1, rev: 1, label: 'x' })).status).toBe(404);
    const del = refusal(() => service.delete('missing'));
    expect(del.status).toBe(404);
    expect(del.code).toBe('not_found');
  });

  it('revalidates the existing extra arguments against a new harness', () => {
    const created = service.create(input({ extraArgs: ['-m', 'secret-value'] }));
    const err = refusal(() => service.update('alpha', { id: created.id, rev: 1, harness: 'codex' }));
    expect(err.status).toBe(400);
    expect(err.code).toBe('invalid_extra_args');
    expect(err.details.argument).toBe('-m');
    expect(`${err.message}${JSON.stringify(err.details)}`).not.toContain('secret-value');
    expect(service.list()).toMatchObject([{ harness: 'claude', extraArgs: ['-m', 'secret-value'], rev: 1 }]);
  });

  it('refuses invalid extra arguments, labels and models supplied by an update', () => {
    const created = service.create(input());
    const badArgs = refusal(() => service.update('alpha', { id: created.id, rev: 1, extraArgs: ['--effort=secret-value'] }));
    expect(badArgs.status).toBe(400);
    expect(badArgs.code).toBe('invalid_extra_args');
    expect(badArgs.details.argument).toBe('--effort');
    expect(`${badArgs.message}${JSON.stringify(badArgs.details)}`).not.toContain('secret-value');

    const badLabel = refusal(() => service.update('alpha', { id: created.id, rev: 1, label: 'line1\nline2' }));
    expect(badLabel.status).toBe(400);
    expect(badLabel.code).toBe('invalid_label');

    const badModel = refusal(() => service.update('alpha', { id: created.id, rev: 1, model: 'bad model' }));
    expect(badModel.status).toBe(400);
    expect(badModel.code).toBe('invalid_model');
  });

  it('deletes an existing profile and does not check for workflow references', () => {
    service.create(input());
    service.delete('alpha');
    expect(service.list()).toEqual([]);
    expect(refusal(() => service.delete('alpha')).status).toBe(404);
  });
});
