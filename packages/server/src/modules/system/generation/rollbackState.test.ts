import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createSecretFileGuard } from '../../../shared/os/secretFileGuard';
import { isRollbackInProgress, readRollbackState, rollbackStatePath, writeRollbackState, type RollbackState } from './rollbackState';

const guard = createSecretFileGuard(process.platform, process.env);
const state: RollbackState = { fromVersion: 'v0.14.0', toVersion: 'v0.13.0', step: 'stopping' };
let dir: string;

beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'azito-rollback-state-')); });
afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); });

describe('the rollback record', () => {
  it('keeps the previous record when a write ends half way', () => {
    writeRollbackState(dir, state, guard);
    const halfWriter = { ...guard, writeSecretFile: (file: string) => { fs.writeFileSync(file, '{"fromVer'); throw new Error('killed'); } };
    expect(() => writeRollbackState(dir, { ...state, step: 'switching' }, halfWriter)).toThrow('killed');
    expect(readRollbackState(dir)).toEqual(state);
    expect(fs.existsSync(rollbackStatePath(dir))).toBe(true);
  });

  it.each<[string, Partial<RollbackState>, string | null, boolean]>([
    ['unfinished, seen by the version it leaves', {}, 'v0.14.0', true],
    ['left behind by another version', {}, 'v0.14.1', false],
    ['already switched', { step: 'starting' }, 'v0.14.0', false],
  ])('%s', (_name, change, running, expected) => {
    writeRollbackState(dir, { ...state, ...change }, guard);
    expect(isRollbackInProgress(dir, running)).toBe(expected);
  });
});
