import { createHash } from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { SnapshotSkillFile } from '../../snapshot/RunSnapshotContent';
import { writeSkillFile } from './writeSkillFile';

let dir: string;
let target: string;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'azito-skill-file-'));
  target = path.join(dir, 'scripts', 'run.sh');
});

afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

const file = (content: string, executable = false): SnapshotSkillFile => ({
  path: 'scripts/run.sh', content, executable, sha256: createHash('sha256').update(content).digest('hex'),
});
/** A file renamed over is another file: the same one was left alone. */
const identity = (): number => fs.statSync(target).ino;

describe('writeSkillFile', () => {
  it('leaves a file that has the content and the mode alone', async () => {
    await writeSkillFile(target, file('echo hi\n', true));
    const first = identity();
    await writeSkillFile(target, file('echo hi\n', true));
    expect(identity()).toBe(first);
  });

  it('replaces a half written file whole, with nothing left beside it', async () => {
    await writeSkillFile(target, file('echo hi\n'));
    fs.writeFileSync(target, 'ech');
    fs.writeFileSync(path.join(dir, 'scripts', '.run.sh.azito-tmp'), 'left by a stop');
    await writeSkillFile(target, file('echo hi\n'));
    expect(fs.readFileSync(target, 'utf8')).toBe('echo hi\n');
    expect(fs.readdirSync(path.dirname(target))).toEqual(['run.sh']);
  });

  // Windows does not rename over a file that is open.
  it.skipIf(process.platform === 'win32')('does not cut a file short under a reader that has it open', async () => {
    await writeSkillFile(target, file('old content\n'));
    const reader = fs.openSync(target, 'r');
    await writeSkillFile(target, file('new\n'));
    expect(fs.readFileSync(reader, 'utf8')).toBe('old content\n');
    fs.closeSync(reader);
  });

  it.skipIf(process.platform === 'win32')('writes again for another executable mark', async () => {
    await writeSkillFile(target, file('x'));
    await writeSkillFile(target, file('x', true));
    expect(fs.statSync(target).mode & 0o777).toBe(0o700);
  });
});
