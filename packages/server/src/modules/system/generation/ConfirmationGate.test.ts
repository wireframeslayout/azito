import { contract } from '@azito/contract';
import Database from 'better-sqlite3';
import Fastify from 'fastify';
import fs from 'fs';
import path from 'path';
import { describe, expect, it, vi } from 'vitest';
import { confirmRecord, readRecord, writeRecord, type GenerationRecord } from '../../../shared/db/generation/record';
import { ConfirmationGate } from './ConfirmationGate';
import { EXECUTION_ROUTES, executionGateHook } from './executionGate';
import type { UpdateEvidence } from './updateEvidence';
import type { UpdateState } from '../UpdateStateManager';

const RUN = { fromVersion: 'v0.13.0', toVersion: 'v0.14.0', startedAt: '2026-01-01T00:00:00.000Z' };
const state = (status: UpdateState['status']): UpdateState => ({ ...RUN, status, step: 'health-check', steps: [] });

interface World {
  update: UpdateState | null;
  updater: boolean | null;
  pointer: string | null;
  rollback: boolean;
  stopping: boolean;
}

function setup(world: Partial<World> = {}, record: Partial<GenerationRecord> = {}) {
  const db = new Database(':memory:');
  writeRecord(db, { generation: 2, createdAt: 'x', sources: {}, updateRun: null, confirmedAt: null, confirmedBy: null, ...record });
  const now: World = { update: state('running'), updater: true, pointer: 'v0.14.0', rollback: false, stopping: false, ...world };
  const evidence: UpdateEvidence = {
    updateState: () => now.update,
    updaterRunning: async () => now.updater,
    pointedVersion: () => now.pointer,
  };
  const gate = new ConfirmationGate({ db, appVersion: 'v0.14.0', evidence, rollbackInProgress: () => now.rollback, rollbackStoppingHub: () => now.stopping, pollMs: 60_000 });
  const work = vi.fn();
  gate.onConfirmed(work);
  gate.start();
  return { db, gate, now, work };
}

describe('confirmation by the in-app update', () => {
  it('comes once the run succeeded, its process ended and current names this version', async () => {
    const { db, gate, now, work } = setup();
    await gate.check();
    expect(work).not.toHaveBeenCalled();
    now.update = state('success');
    now.updater = false;
    await gate.check();
    expect(readRecord(db)?.confirmedBy).toBe('update');
    expect(work).toHaveBeenCalledOnce();
    gate.stop();
  });

  it.each<[string, Partial<World>]>([
    ['the run failed', { update: state('failed'), updater: false }],
    ['another run succeeded', { update: { ...state('success'), startedAt: '2027-01-01T00:00:00.000Z' }, updater: false }],
    ['the updater still runs', { update: state('success'), updater: true }],
    ['the processes cannot be listed', { update: state('success'), updater: null }],
    ['current names the old version', { update: state('success'), updater: false, pointer: 'v0.13.0' }],
    ['the state is gone', { update: null, updater: false }],
  ])('does not come when %s', async (_name, later) => {
    const { gate, now, work } = setup();
    Object.assign(now, later);
    await gate.check();
    expect(work).not.toHaveBeenCalled();
    expect(gate.blockedReason()).toBe('upgrade_unconfirmed');
    gate.stop();
  });

  it('does not come from a success that was not seen running when this hub started', async () => {
    const { gate, work } = setup({ update: state('success'), updater: false });
    await gate.check();
    expect(work).not.toHaveBeenCalled();
    gate.stop();
  });
});

describe('confirmation by the operator', () => {
  it('is refused while an update-run process exists', async () => {
    const { gate, work } = setup();
    expect(await gate.confirmByOperator()).toMatch(/still in progress/);
    expect(work).not.toHaveBeenCalled();
    gate.stop();
  });

  it('is taken when the updater is gone without a result', async () => {
    const { gate, work } = setup({ updater: false });
    expect(await gate.confirmByOperator()).toBeNull();
    expect(work).toHaveBeenCalledOnce();
    expect(gate.blockedReason()).toBeNull();
  });

  it.each(['success', 'failed', 'running'] as const)('is refused when the processes cannot be listed (state: %s)', async (status) => {
    const { gate, work } = setup({ update: state(status), updater: null });
    expect(await gate.confirmByOperator()).toMatch(/Could not check/);
    expect(work).not.toHaveBeenCalled();
    gate.stop();
  });

  it('made from the command line is seen by the running hub', async () => {
    const { db, gate, work } = setup();
    confirmRecord(db, 'operator');
    await gate.check();
    expect(work).toHaveBeenCalledOnce();
  });
});

describe('startup work and a rollback', () => {
  it('does not run on a restart in the middle of a rollback, even when confirmed; it runs once that is over', async () => {
    const { gate, now, work } = setup({ rollback: true }, { confirmedAt: 'x', confirmedBy: 'operator' });
    await gate.check();
    expect(work).not.toHaveBeenCalled();
    now.rollback = false;
    await gate.check();
    expect(work).toHaveBeenCalledOnce();
  });
});

describe('the database locks and a rollback', () => {
  it('closes the moment the locks are gone and opens when they are held again', () => {
    const { gate } = setup({}, { confirmedAt: 'x', confirmedBy: 'operator' });
    gate.locksHeld(false);
    expect(gate.blockedReason()).toBe('locks_lost');
    gate.locksHeld(true);
    expect(gate.blockedReason()).toBeNull();
  });

  it('does not run startup work while the locks are gone', async () => {
    const { gate, work } = setup({ rollback: true }, { confirmedAt: 'x', confirmedBy: 'operator' });
    gate.locksHeld(false);
    await gate.check();
    expect(work).not.toHaveBeenCalled();
    gate.stop();
  });

  it("refuses a person's typing only while the hub is being stopped and switched", () => {
    const { gate, now } = setup();
    expect(gate.terminalRefusal()).toBeNull();
    now.stopping = true;
    expect(gate.terminalRefusal()).toContain('Rolling back');
    gate.stop();
  });
});

describe('the gate on routes', () => {
  async function app(world: Partial<World>, record: Partial<GenerationRecord> = {}) {
    const { gate } = setup(world, record);
    const fastify = Fastify();
    fastify.addHook('preHandler', executionGateHook(gate));
    const reached = vi.fn(async () => ({ ok: true }));
    fastify.post('/api/units/:id/execute', reached);
    fastify.post('/api/servers/:name/mux/workspaces', reached);
    fastify.post('/api/units/:id/stop', reached);
    return { fastify, gate, reached };
  }

  it('refuses what starts work, before the handler, and lets the rest through', async () => {
    const { fastify, gate, reached } = await app({});
    const refused = await fastify.inject({ method: 'POST', url: '/api/units/1/execute', payload: {} });
    expect([refused.statusCode, refused.json().code]).toEqual([409, 'upgrade_unconfirmed']);
    const launch = await fastify.inject({ method: 'POST', url: '/api/servers/local/mux/workspaces', payload: { name: 'w', launch: { command: 'claude' } } });
    expect(launch.statusCode).toBe(409);
    expect(reached).not.toHaveBeenCalled();
    expect((await fastify.inject({ method: 'POST', url: '/api/servers/local/mux/workspaces', payload: { name: 'w' } })).statusCode).toBe(200);
    expect((await fastify.inject({ method: 'POST', url: '/api/units/1/stop' })).statusCode).toBe(200);
    gate.stop();
  });

  it('is open once confirmed, and closed again during a rollback', async () => {
    const open = await app({}, { confirmedAt: 'x', confirmedBy: 'operator' });
    expect((await open.fastify.inject({ method: 'POST', url: '/api/units/1/execute' })).statusCode).toBe(200);
    const rolling = await app({ rollback: true }, { confirmedAt: 'x', confirmedBy: 'operator' });
    expect((await rolling.fastify.inject({ method: 'POST', url: '/api/units/1/execute' })).json().code).toBe('rollback_in_progress');
  });

  it('names only routes that exist', () => {
    const src = path.resolve(__dirname, '../../..');
    const files = ['units/routes.ts', 'tasks/routes.ts', 'windows/routes.ts', 'tmux/routes/sessions.ts', 'transcripts/routes.ts', 'sessions/routes.ts'];
    const source = files.map((file) => fs.readFileSync(path.join(src, 'modules', file), 'utf-8')).join('\n');
    // A route on the contract is registered by its key (registerRoute); the others still name their path.
    const missing = Object.keys(EXECUTION_ROUTES).filter((route) => !(route in contract) && !source.includes(`'${route.split(' ')[1]}'`));
    expect(missing).toEqual([]);
  });
});
