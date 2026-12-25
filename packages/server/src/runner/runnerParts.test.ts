import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { planSpawn } from './claudeCommand';
import { CommandLedger } from './CommandLedger';
import { OutputLog } from './OutputLog';

let dir: string;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'azito-runner-')); });
afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); });

describe('CommandLedger', () => {
  it('reads back what was recorded, past a line cut short by a crash', () => {
    const file = path.join(dir, 'commands.log');
    const ledger = new CommandLedger(file);
    ledger.record('a', 'accepted');
    ledger.record('a', 'delivered');
    fs.appendFileSync(file, '{"id":"b","phase":"acc');
    ledger.record('c', 'accepted');
    const again = new CommandLedger(file);
    expect([again.phase('a'), again.phase('b'), again.phase('c')]).toEqual(['delivered', 'none', 'accepted']);
  });
});

describe('OutputLog', () => {
  it('numbers on across restarts and, over its limit, drops what was confirmed and then all but what turns need', () => {
    const file = path.join(dir, 'output.jsonl');
    const log = new OutputLog(file, 600);
    for (let i = 0; i < 4; i++) log.append('claude', { type: 'assistant', text: 'x'.repeat(100) });
    log.ack(4);
    for (let i = 0; i < 3; i++) log.append('claude', { type: 'assistant', text: 'y'.repeat(100) });
    expect(log.after(0).every((r) => r.seq >= 4)).toBe(true);
    for (let i = 0; i < 8; i++) log.append('claude', { type: 'assistant', text: 'z'.repeat(100) });
    log.append('claude', { type: 'result' });
    expect(log.after(0).map((r) => r.data.type)).toContain('output_limit');
    expect(log.after(0).at(-1)!.data.type).toBe('result');
    expect(new OutputLog(file, 600).seq).toBe(log.seq);
  });

  it('never restarts its numbers, even when everything was confirmed and dropped', () => {
    const file = path.join(dir, 'output.jsonl');
    const log = new OutputLog(file, 100);
    for (let i = 0; i < 3; i++) log.append('claude', { type: 'result', text: 'x'.repeat(100) });
    log.ack(3);
    log.append('claude', { type: 'result' });
    log.ack(4);
    log.append('claude', { type: 'result', text: 'x'.repeat(200) });
    log.ack(5);
    const compacted = new OutputLog(file, 100);
    compacted.ack(compacted.seq);
    compacted.append('claude', { type: 'result' });
    expect(compacted.seq).toBeGreaterThan(5);
    expect(new OutputLog(file, 100).seq).toBe(compacted.seq);
  });

  it('keeps the kind and IDs of a line too large to keep', () => {
    const log = new OutputLog(path.join(dir, 'output.jsonl'), 10 * 1024 * 1024);
    log.append('claude', { type: 'control_request', request_id: 'r', request: { input: 'x'.repeat(2 * 1024 * 1024) } });
    expect(log.after(0)[0].data).toMatchObject({ type: 'control_request', request_id: 'r', truncated: true });
  });
});

describe('planSpawn', () => {
  const env = { Path: 'C:\\npm', PATHEXT: '.EXE;.CMD', ComSpec: 'C:\\Windows\\System32\\cmd.exe' };

  it('starts a POSIX program as it is', () => {
    expect(planSpawn('linux', ['claude'], ['-p'], {})).toEqual({ file: 'claude', args: ['-p'], windowsVerbatimArguments: false });
  });

  it('finds claude.cmd on Windows and runs it through cmd.exe', () => {
    const plan = planSpawn('win32', ['claude'], ['-p'], env, (file) => file === 'C:\\npm\\claude.CMD');
    expect(plan).toEqual({ file: env.ComSpec, args: ['/d', '/s', '/c', '""C:\\npm\\claude.CMD" -p"'], windowsVerbatimArguments: true });
  });

  it('refuses a word cmd.exe would read as its own', () => {
    expect(() => planSpawn('win32', ['claude'], ['a&b'], env, () => true)).not.toThrow();
    expect(() => planSpawn('win32', ['C:\\x\\claude.cmd'], ['a&b'], env)).toThrow(/cmd\.exe/);
  });
});
