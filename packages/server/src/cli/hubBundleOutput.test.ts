import { execFile } from 'child_process';
import path from 'path';
import { pathToFileURL } from 'url';
import { promisify } from 'util';
import { describe, expect, it } from 'vitest';

describe('the bundled hub', () => {
  it('prints only what its commands were asked for', async () => {
    const tsx = pathToFileURL(require.resolve('tsx')).href;
    const script = path.resolve(__dirname, '../../scripts/smoke-hub-output.ts');
    const { stdout } = await promisify(execFile)(process.execPath, ['--import', tsx, script], { timeout: 170_000 });
    expect(stdout.match(/only its answer/g)).toHaveLength(3);
  }, 180_000);
});
