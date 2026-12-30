import Database from 'better-sqlite3';
import Fastify, { type FastifyInstance } from 'fastify';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { mapAppError } from '../../app/mapAppError';
import type { Principal } from '../../shared/auth/Principal';
import { applyMigrations } from '../../shared/db/Database';
import { installContractCheck, type ContractViolation } from '../../shared/http/contractCheck';
import { ExecutionProfileService } from './ExecutionProfileService';
import { SqliteExecutionProfileRepository } from './SqliteExecutionProfileRepository';
import profilesRoutes from './routes';

let db: Database.Database;
let app: FastifyInstance;
let principal: Principal;
let violations: ContractViolation[];

beforeAll(() => {
  db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  applyMigrations(db, {});
});

afterAll(() => db.close());

beforeEach(async () => {
  db.exec('DELETE FROM execution_profiles WHERE id > 0');
  principal = { class: 'operator' };
  violations = [];
  app = Fastify();
  installContractCheck(app, (violation) => violations.push(violation));
  app.setErrorHandler((err, _request, reply) => {
    const mapped = mapAppError(err);
    return mapped ? reply.status(mapped.status).send(mapped.body) : reply.send(err);
  });
  app.addHook('onRequest', async (request) => { request.principal = principal; });
  await app.register(profilesRoutes, { service: new ExecutionProfileService(new SqliteExecutionProfileRepository(db)) });
});

afterEach(async () => {
  await app.close();
  expect(violations).toEqual([]);
});

const createBody = (overrides: Record<string, unknown> = {}): Record<string, unknown> => ({
  name: 'alpha', label: 'Alpha', harness: 'claude', permissionMode: 'bypassPermissions', ...overrides,
});

const postProfile = (body: Record<string, unknown>) => app.inject({ method: 'POST', url: '/api/execution-profiles', payload: body });
const putProfile = (name: string, body: Record<string, unknown>) => app.inject({ method: 'PUT', url: `/api/execution-profiles/${name}`, payload: body });

async function createdProfile(body: Record<string, unknown> = createBody()): Promise<{ id: number; rev: number } & Record<string, unknown>> {
  const res = await postProfile(body);
  expect(res.statusCode).toBe(201);
  return res.json();
}

describe('execution profile routes', () => {
  it('creates profiles with 201, lists them by name and normalizes empty model/effort', async () => {
    expect((await app.inject('/api/execution-profiles')).json()).toEqual([]);
    const made = await postProfile(createBody({ label: '  Alpha  ', model: '  m1  ', effort: '', extraArgs: ['--settings', '/path/file.json'] }));
    expect(made.statusCode).toBe(201);
    expect(made.json()).toMatchObject({
      name: 'alpha', label: 'Alpha', harness: 'claude', model: 'm1', effort: null,
      permissionMode: 'bypassPermissions', extraArgs: ['--settings', '/path/file.json'], sourceUnitId: null, rev: 1,
    });
    expect(typeof made.json().id).toBe('number');
    expect(typeof made.json().createdAt).toBe('string');

    const second = await postProfile(createBody({ name: 'beta', label: 'Beta', harness: 'codex', model: '', effort: 'high' }));
    expect(second.statusCode).toBe(201);
    expect(second.json()).toMatchObject({ name: 'beta', harness: 'codex', model: null, effort: 'high', extraArgs: [], rev: 1 });
    expect((await app.inject('/api/execution-profiles')).json().map((p: { name: string }) => p.name)).toEqual(['alpha', 'beta']);
  });

  it('answers 409 name_taken for a duplicate name', async () => {
    expect((await postProfile(createBody())).statusCode).toBe(201);
    const duplicate = await postProfile(createBody({ label: 'Another' }));
    expect(duplicate.statusCode).toBe(409);
    expect(duplicate.json()).toMatchObject({ code: 'name_taken' });
    expect(duplicate.json().error).toBeTruthy();
  });

  it('refuses forbidden extra arguments with 400 and names only the option, never its value', async () => {
    for (const [harness, arg, option] of [
      ['claude', '--model=secret-value', '--model'],
      ['codex', '-msecret-value', '-m'],
      ['codex', 'resume', 'resume'],
    ] as const) {
      const res = await postProfile(createBody({ name: `bad-${option.replace(/^-+/, '')}`, harness, extraArgs: [arg] }));
      expect(res.statusCode, arg).toBe(400);
      expect(res.json()).toMatchObject({ code: 'invalid_extra_args', argument: option });
      expect(res.json().reason).toBeTruthy();
      expect(res.body).not.toContain('secret-value');
    }
    expect((await app.inject('/api/execution-profiles')).json()).toEqual([]);
  });

  it('refuses new forbidden options, codex config keys and ~ arguments without echoing values', async () => {
    const cases = [
      { harness: 'claude', extraArgs: ['--allowed-tools=secret-value'], argument: '--allowed-tools' },
      { harness: 'claude', extraArgs: ['-wsecret-value'], argument: '-w' },
      { harness: 'codex', extraArgs: ['-c', 'model=secret-value'], argument: 'model' },
      { harness: 'codex', extraArgs: ['--config=approval_policy=secret-value'], argument: 'approval_policy' },
      { harness: 'codex', extraArgs: ['--yolo=secret-value'], argument: '--yolo' },
      { harness: 'codex', extraArgs: ['review'], argument: 'review' },
    ];
    for (const [index, entry] of cases.entries()) {
      const res = await postProfile(createBody({ name: `bad-new-${index}`, harness: entry.harness, extraArgs: entry.extraArgs }));
      expect(res.statusCode, JSON.stringify(entry)).toBe(400);
      expect(res.json()).toMatchObject({ code: 'invalid_extra_args', argument: entry.argument });
      expect(res.body).not.toContain('secret-value');
    }
    const tilde = await postProfile(createBody({ name: 'tilde', extraArgs: ['~/secret-value'] }));
    expect(tilde.statusCode).toBe(400);
    expect(tilde.json()).toMatchObject({ code: 'invalid_extra_args' });
    expect(tilde.json().reason).toContain('full path');
    expect(tilde.json()).not.toHaveProperty('argument');
    expect(tilde.body).not.toContain('secret-value');
    expect((await app.inject('/api/execution-profiles')).json()).toEqual([]);

    const allowed = await postProfile(createBody({ name: 'codex-config', harness: 'codex', extraArgs: ['-p', 'my-profile', '-c', 'foo=bar'] }));
    expect(allowed.statusCode).toBe(201);
    expect(allowed.json().extraArgs).toEqual(['-p', 'my-profile', '-c', 'foo=bar']);
  });

  it('refuses malformed requests with 400 invalid_request without quoting values or accepting a name change', async () => {
    const badName = await postProfile(createBody({ name: 'Bad Name' }));
    expect(badName.statusCode).toBe(400);
    expect(badName.json()).toMatchObject({ code: 'invalid_request' });
    expect(badName.json().issues).toEqual([{ path: 'body.name', code: expect.any(String) }]);

    const tooMany = Array.from({ length: 33 }, () => 'secret-value');
    const badArgs = await postProfile(createBody({ extraArgs: tooMany }));
    expect(badArgs.statusCode).toBe(400);
    expect(badArgs.json()).toMatchObject({ code: 'invalid_request' });
    expect(badArgs.body).not.toContain('secret-value');

    for (const label of ['   ', 'a'.repeat(201), 'line1\nline2', 'a\0b']) {
      const badLabel = await postProfile(createBody({ label }));
      expect(badLabel.statusCode, JSON.stringify(label)).toBe(400);
      expect(badLabel.json()).toMatchObject({ code: 'invalid_request' });
      expect(badLabel.body).not.toContain(label);
    }
    for (const model of ['bad model', '-bad', 'a'.repeat(101)]) {
      const badModel = await postProfile(createBody({ model }));
      expect(badModel.statusCode, model).toBe(400);
      expect(badModel.json()).toMatchObject({ code: 'invalid_request' });
    }

    const created = await createdProfile();
    const rename = await putProfile('alpha', { id: created.id, rev: 1, name: 'beta' });
    expect(rename.statusCode).toBe(400);
    expect(rename.json()).toMatchObject({ code: 'invalid_request' });
    expect((await putProfile('alpha', { id: created.id, label: 'No rev' })).statusCode).toBe(400);
    expect((await putProfile('alpha', { rev: 1, label: 'No id' })).statusCode).toBe(400);
    expect((await app.inject('/api/execution-profiles')).json()).toMatchObject([{ name: 'alpha', rev: 1 }]);
  });

  it('updates only the fields given, increments rev, and answers 409 stale with the current profile', async () => {
    const created = await createdProfile(createBody({ model: 'm1', effort: 'high', extraArgs: ['--a'] }));
    const labelled = await putProfile('alpha', { id: created.id, rev: 1, label: '  Renamed  ' });
    expect(labelled.statusCode).toBe(200);
    expect(labelled.json()).toMatchObject({ label: 'Renamed', harness: 'claude', model: 'm1', effort: 'high', extraArgs: ['--a'], rev: 2 });
    const cleared = await putProfile('alpha', { id: created.id, rev: 2, model: '', effort: '' });
    expect(cleared.statusCode).toBe(200);
    expect(cleared.json()).toMatchObject({ label: 'Renamed', model: null, effort: null, extraArgs: ['--a'], rev: 3 });

    const stale = await putProfile('alpha', { id: created.id, rev: 1, label: 'Old' });
    expect(stale.statusCode).toBe(409);
    expect(stale.json()).toMatchObject({
      code: 'stale', current: { id: created.id, name: 'alpha', label: 'Renamed', model: null, effort: null, extraArgs: ['--a'], rev: 3 },
    });
    const wrongId = await putProfile('alpha', { id: created.id + 100, rev: 3, label: 'Old id' });
    expect(wrongId.statusCode).toBe(409);
    expect(wrongId.json()).toMatchObject({ code: 'stale', current: { id: created.id, rev: 3 } });
  });

  it('refuses a stale PUT from before a profile was deleted and recreated under the same name', async () => {
    const original = await createdProfile(createBody({ label: 'Original' }));
    await putProfile('alpha', { id: original.id, rev: 1, label: 'Changed' });
    await app.inject({ method: 'DELETE', url: '/api/execution-profiles/alpha' });
    const recreated = await createdProfile(createBody({ label: 'Recreated' }));
    expect(recreated.id).not.toBe(original.id);

    for (const old of [{ id: original.id, rev: 1 }, { id: original.id, rev: 2 }]) {
      const stale = await putProfile('alpha', { ...old, label: 'Old request' });
      expect(stale.statusCode).toBe(409);
      expect(stale.json()).toMatchObject({ code: 'stale', current: { id: recreated.id, label: 'Recreated', rev: 1 } });
    }
    expect((await app.inject('/api/execution-profiles')).json()).toMatchObject([{ id: recreated.id, label: 'Recreated', rev: 1 }]);
    expect((await putProfile('alpha', { id: recreated.id, rev: 1, label: 'Current request' })).statusCode).toBe(200);
  });

  it('answers 404 for a missing profile and revalidates existing extra arguments when the harness changes', async () => {
    const missing = await putProfile('missing', { id: 1, rev: 1, label: 'x' });
    expect(missing.statusCode).toBe(404);
    expect(missing.json()).toMatchObject({ code: 'not_found' });
    expect((await app.inject({ method: 'DELETE', url: '/api/execution-profiles/missing' })).statusCode).toBe(404);

    const created = await createdProfile(createBody({ extraArgs: ['-m', 'secret-value'] }));
    const changed = await putProfile('alpha', { id: created.id, rev: 1, harness: 'codex' });
    expect(changed.statusCode).toBe(400);
    expect(changed.json()).toMatchObject({ code: 'invalid_extra_args', argument: '-m' });
    expect(changed.body).not.toContain('secret-value');
    expect((await app.inject('/api/execution-profiles')).json()).toMatchObject([{ harness: 'claude', extraArgs: ['-m', 'secret-value'], rev: 1 }]);
  });

  it('refuses a stale update before checking invalid fields', async () => {
    const created = await createdProfile(createBody({ extraArgs: ['-m', 'old-secret-value'] }));
    const stale = await putProfile('alpha', { id: created.id, rev: 99, harness: 'codex', extraArgs: ['--model=new-secret-value'] });
    expect(stale.statusCode).toBe(409);
    expect(stale.json()).toMatchObject({ code: 'stale' });
    expect(stale.body).not.toContain('new-secret-value');
  });

  it('deletes a profile with { ok: true } and answers 404 afterwards', async () => {
    expect((await postProfile(createBody())).statusCode).toBe(201);
    const deleted = await app.inject({ method: 'DELETE', url: '/api/execution-profiles/alpha' });
    expect(deleted.statusCode).toBe(200);
    expect(deleted.json()).toEqual({ ok: true });
    expect((await app.inject('/api/execution-profiles')).json()).toEqual([]);
    expect((await app.inject({ method: 'DELETE', url: '/api/execution-profiles/alpha' })).statusCode).toBe(404);
  });

  it('answers 400 for an invalid name in the path', async () => {
    const res = await app.inject({ method: 'DELETE', url: '/api/execution-profiles/Bad_Name' });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({ code: 'invalid_request' });
  });

  it('is for the operator only: a task token and a read client get 403', async () => {
    const created = await createdProfile();
    for (const who of [{ class: 'task', id: 1 }, { class: 'client', scope: 'read' }] as Principal[]) {
      principal = who;
      const responses = await Promise.all([
        app.inject('/api/execution-profiles'),
        postProfile(createBody({ name: 'other' })),
        putProfile('alpha', { id: created.id, rev: 1, label: 'x' }),
        app.inject({ method: 'DELETE', url: '/api/execution-profiles/alpha' }),
      ]);
      for (const res of responses) {
        expect(res.statusCode).toBe(403);
        expect(res.json()).toEqual({ error: 'operator_required', operation: 'execution-profiles' });
      }
    }
  });
});
