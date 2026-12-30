import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { LocalFileOps, localFileOpsHost } from '../../shared/fs/LocalFileOps';
import { resolveCurrentHostEnv } from '../../shared/os/hostEnv';
import { plainWindowFolder } from './plainWindowFolder';

const files = new LocalFileOps(localFileOpsHost(resolveCurrentHostEnv()));
let root: string;

beforeAll(() => {
  // As the host itself spells it: Windows may hand out a short name (`RUNNER~1`).
  root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'azito-plain-')));
  fs.mkdirSync(path.join(root, 'project', 'sub dir'), { recursive: true });
  fs.mkdirSync(path.join(root, 'other'));
});
afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

describe('the folder recorded for a window without an agent', () => {
  const project = () => path.join(root, 'project');

  it('is the chosen one inside the project, or anywhere where the project names no folder', async () => {
    await expect(plainWindowFolder(files, project(), path.join(project(), 'sub dir'))).resolves.toBe(path.join(project(), 'sub dir'));
    await expect(plainWindowFolder(files, null, path.join(root, 'other'))).resolves.toBe(path.join(root, 'other'));
  });

  it('is none outside the project, where making the window again would be refused for it', async () => {
    await expect(plainWindowFolder(files, project(), path.join(root, 'other'))).resolves.toBeNull();
  });
});
