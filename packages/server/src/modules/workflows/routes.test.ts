import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import Fastify, { type FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { installContractCheck, type ContractViolation } from '../../shared/http/contractCheck';
import type { Principal } from '../../shared/auth/Principal';
import workflowsRoutes from './routes';
import { WorkflowLoader } from './WorkflowLoader';

function validToml(name: string, label = name): string {
  return `name = "${name}"\nlabel = "${label}"\n\n[[steps]]\nid = "plan"\nskill = "s"\n`;
}

describe('workflow routes', () => {
  let tmp: string;
  let app: FastifyInstance;
  let principal: Principal;
  let violations: ContractViolation[];

  beforeEach(async () => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'azito-workflows-routes-'));
    const builtin = path.join(tmp, 'builtin');
    const global = path.join(tmp, 'global');
    const project = path.join(global, 'projects', '1');
    for (const dir of [builtin, global, project]) fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(builtin, 'base.toml'), validToml('base', 'builtin-base'));
    fs.writeFileSync(path.join(global, 'base.toml'), validToml('base', 'global-base'));
    fs.writeFileSync(path.join(project, 'base.toml'), validToml('base', 'project-base'));
    fs.writeFileSync(path.join(global, 'broken.toml'), 'name = "broken"\nlabel = 1\n');
    fs.writeFileSync(path.join(global, 'plain.toml'), validToml('plain', 'plain-label'));

    principal = { class: 'operator' };
    violations = [];
    app = Fastify();
    installContractCheck(app, (violation) => violations.push(violation));
    app.addHook('onRequest', async (request) => { request.principal = principal; });
    await app.register(workflowsRoutes, { loader: new WorkflowLoader({ builtin, global }) });
  });

  afterEach(async () => {
    await app.close();
    fs.rmSync(tmp, { recursive: true, force: true });
    expect(violations).toEqual([]);
  });

  it('lists workflows and problems for the builtin, global and (with projectId) project layers', async () => {
    const global = await app.inject('/api/workflows');
    expect(global.statusCode).toBe(200);
    expect(global.json()).toMatchObject({
      workflows: [
        { workflow: { name: 'base', label: 'global-base' }, layer: 'global', overrides: ['builtin'] },
        { workflow: { name: 'plain', label: 'plain-label' }, layer: 'global', overrides: [] },
      ],
      problems: [{ name: 'broken', layer: 'global' }],
    });
    expect(global.json().problems[0].reason).toContain('broken.toml');

    const project = await app.inject('/api/workflows?projectId=1');
    expect(project.statusCode).toBe(200);
    expect(project.json().workflows[0]).toMatchObject({
      workflow: { name: 'base', label: 'project-base' },
      layer: 'project',
      overrides: ['global', 'builtin'],
    });
  });

  it('answers one workflow with its raw TOML text', async () => {
    const res = await app.inject('/api/workflows/plain');
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({
      workflow: { workflow: { name: 'plain', label: 'plain-label' }, layer: 'global', overrides: [], version: expect.any(String) },
      raw: validToml('plain', 'plain-label'),
    });

    const overridden = await app.inject('/api/workflows/base?projectId=1');
    expect(overridden.statusCode).toBe(200);
    expect(overridden.json().workflow).toMatchObject({ layer: 'project', overrides: ['global', 'builtin'], workflow: { label: 'project-base' } });
  });

  it('answers 404 for a name no layer has', async () => {
    const res = await app.inject('/api/workflows/missing');
    expect(res.statusCode).toBe(404);
    expect(res.json()).toEqual({ error: 'Workflow not found', code: 'workflow_not_found' });
  });

  it('answers 409 with the reason when the deciding file is broken', async () => {
    const res = await app.inject('/api/workflows/broken');
    expect(res.statusCode).toBe(409);
    const body = res.json();
    expect(body.code).toBe('workflow_invalid');
    expect(body.error).toContain('broken.toml');
  });

  it('returns a null-named problem for an unreadable layer and 409 for a lower name it blocks', async () => {
    fs.writeFileSync(path.join(tmp, 'global', 'projects', '2'), 'x');
    const list = await app.inject('/api/workflows?projectId=2');
    expect(list.statusCode).toBe(200);
    expect(list.json().workflows).toEqual([]);
    expect(list.json().problems[0]).toMatchObject({ name: null, layer: 'project' });
    expect(list.json().problems[0].reason).toContain('not a directory');

    const res = await app.inject('/api/workflows/plain?projectId=2');
    expect(res.statusCode).toBe(409);
    expect(res.json().code).toBe('workflow_invalid');
  });

  it('answers 400 for a projectId that is not a positive integer', async () => {
    for (const url of ['/api/workflows?projectId=abc', '/api/workflows?projectId=0', '/api/workflows/plain?projectId=-1']) {
      const res = await app.inject(url);
      expect(res.statusCode, url).toBe(400);
      expect(res.json()).toMatchObject({ code: 'invalid_request' });
    }
  });

  it('refuses a task key even outside scoped auth (operator always)', async () => {
    principal = { class: 'task', id: 1 };
    expect((await app.inject('/api/workflows')).statusCode).toBe(403);
    expect((await app.inject('/api/workflows/plain')).statusCode).toBe(403);
  });
});
