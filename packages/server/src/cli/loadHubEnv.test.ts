import fs from 'fs';
import os from 'os';
import path from 'path';
import { describe, expect, it } from 'vitest';
import { loadHubDataEnv } from './loadHubEnv';

describe('loadHubDataEnv', () => {
  it("takes the data folder from the hub's .env, as the hub would", () => {
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'azito-hubenv-')), '.env');
    fs.writeFileSync(file, 'AZITO_DATA_DIR=/srv/azito\nAZITO_MASTER_KEY=fromfile\nPORT=3001\n');
    const env: NodeJS.ProcessEnv = { AZITO_MASTER_KEY: 'fromshell' };
    loadHubDataEnv(file, env, false);
    expect(env).toEqual({ AZITO_DATA_DIR: '/srv/azito', AZITO_MASTER_KEY: 'fromshell' });
    // A release: run.sh loads the file over the environment, so the command does too.
    loadHubDataEnv(file, env, true);
    expect(env.AZITO_MASTER_KEY).toBe('fromfile');
    fs.rmSync(path.dirname(file), { recursive: true, force: true });
  });
});
