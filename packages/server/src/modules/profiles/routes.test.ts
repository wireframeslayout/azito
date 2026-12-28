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

describe('execution profile routes', () => {
  it('creates profiles with 201, lists them by name and normalizes empty model/effort', async () => {
    expect((await app.inject('/api/execution-profiles')).json()).toEqual([]);
    const made = await postProfile(createBody({ model: '  m1  ', effort: '', extraArgs: ['--settings', '/path/file.json'] }));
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

    expect((await postProfile(createBody())).statusCode).toBe(201);
    const rename = await putProfile('alpha', { rev: 1, name: 'beta' });
    expect(rename.statusCode).toBe(400);
    expect(rename.json()).toMatchObject({ code: 'invalid_request' });
    expect((await putProfile('alpha', { label: 'No rev' })).statusCode).toBe(400);
    expect((await app.inject('/api/execution-profiles')).json()).toMatchObject([{ name: 'alpha', rev: 1 }]);
  });

  it('updates only the fields given, increments rev, and answers 409 stale with the current profile', async () => {
    expect((await postProfile(createBody({ model: 'm1', effort: 'high', extraArgs: ['--a'] }))).statusCode).toBe(201);
    const labelled = await putProfile('alpha', { rev: 1, label: 'Renamed' });
    expect(labelled.statusCode).toBe(200);
    expect(labelled.json()).toMatchObject({ label: 'Renamed', harness: 'claude', model: 'm1', effort: 'high', extraArgs: ['--a'], rev: 2 });
    const cleared = await putProfile('alpha', { rev: 2, model: '', effort: '' });
    expect(cleared.statusCode).toBe(200);
    expect(cleared.json()).toMatchObject({ label: 'Renamed', model: null, effort: null, extraArgs: ['--a'], rev: 3 });

    const stale = await putProfile('alpha', { rev: 1, label: 'Old' });
    expect(stale.statusCode).toBe(409);
    expect(stale.json()).toMatchObject({
      code: 'stale', current: { name: 'alpha', label: 'Renamed', model: null, effort: null, extraArgs: ['--a'], rev: 3 },
    });
  });

  it('answers 404 for a missing profile and revalidates existing extra arguments when the harness changes', async () => {
    const missing = await putProfile('missing', { rev: 1, label: 'x' });
    expect(missing.statusCode).toBe(404);
    expect(missing.json()).toMatchObject({ code: 'not_found' });
    expect((await app.inject({ method: 'DELETE', url: '/api/execution-profiles/missing' })).statusCode).toBe(404);

    expect((await postProfile(createBody({ extraArgs: ['-m', 'secret-value'] }))).statusCode).toBe(201);
    const changed = await putProfile('alpha', { rev: 1, harness: 'codex' });
    expect(changed.statusCode).toBe(400);
    expect(changed.json()).toMatchObject({ code: 'invalid_extra_args', argument: '-m' });
    expect(changed.body).not.toContain('secret-value');
    expect((await app.inject('/api/execution-profiles')).json()).toMatchObject([{ harness: 'claude', extraArgs: ['-m', 'secret-value'], rev: 1 }]);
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
    expect((await postProfile(createBody())).statusCode).toBe(201);
    for (const who of [{ class: 'task', id: 1 }, { class: 'client', scope: 'read' }] as Principal[]) {
      principal = who;
      const responses = await Promise.all([
        app.inject('/api/execution-profiles'),
        postProfile(createBody({ name: 'other' })),
        putProfile('alpha', { rev: 1, label: 'x' }),
        app.inject({ method: 'DELETE', url: '/api/execution-profiles/alpha' }),
      ]);
      for (const res of responses) {
        expect(res.statusCode).toBe(403);
        expect(res.json()).toEqual({ error: 'operator_required', operation: 'execution-profiles' });
      }
    }
  });
});
