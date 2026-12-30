import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { LocalFileOps, localFileOpsHost } from '../fs/LocalFileOps';
import { resolveCurrentHostEnv } from './hostEnv';
import { resolveStartDirectory } from './startDirectory';

const host = resolveCurrentHostEnv();
const files = new LocalFileOps(localFileOpsHost(host));
let root: string;

beforeAll(() => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'azito-start-')));
});
afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

describe('the folder a window starts in', () => {
  it('is the folder asked for, spaces, Japanese and symbols included', async () => {
    const dir = path.join(root, "作業 (1) & it's $x;");
    fs.mkdirSync(dir);
    await expect(resolveStartDirectory(files, dir)).resolves.toEqual({ ok: true, directory: dir });
  });

  it('is refused, with why, where there is no such folder', async () => {
    fs.writeFileSync(path.join(root, 'file'), '');
    for (const dir of [path.join(root, 'gone'), path.join(root, 'file'), 'relative/dir', `${root}\nnext`]) {
      const answer = await resolveStartDirectory(files, dir);
      expect(answer, dir).toMatchObject({ ok: false });
    }
  });

  it.skipIf(host.platform === 'win32' || process.getuid?.() === 0)('is refused where it cannot be entered', async () => {
    const dir = path.join(root, 'closed');
    fs.mkdirSync(dir, { mode: 0o600 });
    await expect(resolveStartDirectory(files, dir)).resolves.toMatchObject({ ok: false });
    fs.chmodSync(dir, 0o700);
  });
});
