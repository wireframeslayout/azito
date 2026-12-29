import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { UpdateStateManager, currentRunLines, updateSucceededLine } from '../UpdateStateManager';
import { createSecretFileGuard } from '../../../shared/os/secretFileGuard';

describe('currentRunLines', () => {
  it('starts at the last "Update started" line', () => {
    const lines = [
      '[t1] Update started: v1 -> v2',
      '[t2] old failure',
      '[t3] Update started: v1 -> v2',
      '[t4] new failure',
    ];
    expect(currentRunLines(lines)).toEqual(['[t3] Update started: v1 -> v2', '[t4] new failure']);
  });

  it('returns every line when no run start is recorded', () => {
    expect(currentRunLines(['[t1] a', '[t2] b'])).toEqual(['[t1] a', '[t2] b']);
  });
});

describe('UpdateStateManager.readLog', () => {
  let dir: string;
  let manager: UpdateStateManager;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'update-state-'));
    manager = new UpdateStateManager(
      path.join(dir, 'state.json'),
      path.join(dir, 'update.log'),
      createSecretFileGuard(process.platform, process.env),
    );
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('shows only the current run, so an earlier run does not hide its failure line', () => {
    manager.appendLog('Update started: v1 -> v2');
    manager.appendLog('first run line');
    manager.appendLog('Update started: v1 -> v2');
    manager.appendLog('second run failure');
    const log = manager.readLog();
    expect(log).toHaveLength(2);
    expect(log[0]).toContain('Update started');
    expect(log[1]).toContain('second run failure');
  });

  it('keeps the tail of a long current run', () => {
    manager.appendLog('Update started: v1 -> v2');
    for (let i = 0; i < 5; i++) manager.appendLog(`line ${i}`);
    const log = manager.readLog(2);
    expect(log.map((l) => l.replace(/^\[[^\]]*\] /, ''))).toEqual(['line 3', 'line 4']);
  });
});

describe('UpdateStateManager.previousVersionOf', () => {
  let dir: string;
  let manager: UpdateStateManager;
  let current: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'update-previous-'));
    manager = new UpdateStateManager(path.join(dir, 'state.json'), path.join(dir, 'update.log'), createSecretFileGuard(process.platform, process.env));
    current = path.join(dir, 'current.txt');
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  /** Writes the pointer (as a switch does) `afterSeconds` from now, and returns when that was. */
  const switched = (version: string, afterSeconds = 0): number => {
    fs.writeFileSync(current, `${version}\n`);
    const at = new Date(Date.now() + afterSeconds * 1000);
    fs.utimesSync(current, at, at);
    return fs.lstatSync(current).mtimeMs;
  };
  const updated = (from: string, to: string): number => {
    const at = switched(to, -1);
    manager.appendLog(updateSucceededLine(from, to));
    return at;
  };

  it('is the version the last successful update came from, also in the same database generation', () => {
    updated('v1.0.0', 'v1.1.0');
    const at = updated('v1.1.0-rc.1', 'v1.1.0-rc.2');
    expect(manager.previousVersionOf('v1.1.0-rc.2', at)).toBe('v1.1.0-rc.1');
  });

  it('is not known without a record', () => {
    expect(manager.previousVersionOf('v1.1.0', switched('v1.1.0'))).toBeNull();
    manager.appendLog('Update started: v1.0.0 -> v1.1.0');
    expect(manager.previousVersionOf('v1.1.0', switched('v1.1.0'))).toBeNull();
  });

  it('is not taken from an older record once the hub was rolled back', () => {
    updated('v0.9.0', 'v1.0.0');
    updated('v1.0.0', 'v1.1.0');
    expect(manager.previousVersionOf('v1.0.0', switched('v1.0.0', 5))).toBeNull();
  });

  it('allows for the time an update takes from the switch to its success', () => {
    const at = switched('v1.1.0', -14 * 60);
    manager.appendLog(updateSucceededLine('v1.0.0', 'v1.1.0'));
    expect(manager.previousVersionOf('v1.1.0', at)).toBe('v1.0.0');
  });

  it('is not taken from a record written much later than the switch: the clock was set back before a switch by hand', () => {
    updated('v1.0.0', 'v1.1.0');
    expect(manager.previousVersionOf('v1.1.0', switched('v1.1.0', -3600))).toBeNull();
  });

  it('is not known once the version was switched by hand or installed again', () => {
    updated('v1.0.0', 'v1.1.0');
    expect(manager.previousVersionOf('v1.2.0', switched('v1.2.0', 5))).toBeNull();
    // Back on the recorded version by hand: where the hub was before this is not what the record says.
    expect(manager.previousVersionOf('v1.1.0', switched('v1.1.0', 10))).toBeNull();
  });
});
