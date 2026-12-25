import fs from 'fs';
import os from 'os';
import path from 'path';
import { describe, expect, it } from 'vitest';
import { loadHubDataEnv } from './loadHubEnv';

describe('loadHubDataEnv', () => {
  it("takes the data folder from the hub's .env, and the environment wins", () => {
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'azito-hubenv-')), '.env');
    fs.writeFileSync(file, 'AZITO_DATA_DIR=/srv/azito\nAZITO_MASTER_KEY=fromfile\nPORT=3001\n');
    const env: NodeJS.ProcessEnv = { AZITO_MASTER_KEY: 'fromshell' };
    loadHubDataEnv(file, env);
    expect(env).toEqual({ AZITO_DATA_DIR: '/srv/azito', AZITO_MASTER_KEY: 'fromshell' });
    fs.rmSync(path.dirname(file), { recursive: true, force: true });
  });
});
