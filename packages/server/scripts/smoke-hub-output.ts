// The commands of the bundled hub print what they were asked for and nothing else: a warning of Node at load time (an
// experimental module required by the bundle's top level) would break what scripts read.
import { spawnSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import esbuild from 'esbuild';
import { hubBundleOptions } from './hubBundle';

const SERVER_ROOT = path.resolve(__dirname, '..');
const COMMANDS = [['--version'], ['token', 'show'], ['db', 'status']];

async function main(): Promise<void> {
  // Under node_modules, so that the bundle finds the native modules it does not carry.
  const cache = path.join(SERVER_ROOT, 'node_modules', '.cache');
  fs.mkdirSync(cache, { recursive: true });
  const out = fs.mkdtempSync(path.join(cache, 'hub-output-'));
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'azito-hub-output-'));
  try {
    const bundle = path.join(out, 'azito-hub.cjs');
    await esbuild.build(hubBundleOptions(SERVER_ROOT, bundle));
    const env = { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, HOME: home, USERPROFILE: home, AZITO_DATA_DIR: path.join(home, 'data') };
    // `token show` reads the token a start of the hub makes.
    fs.mkdirSync(env.AZITO_DATA_DIR, { recursive: true, mode: 0o700 });
    fs.writeFileSync(path.join(env.AZITO_DATA_DIR, 'ui-token'), 'a-token-of-this-check\n', { mode: 0o600 });
    for (const command of COMMANDS) {
      const result = spawnSync(process.execPath, [bundle, ...command], { env, cwd: home, encoding: 'utf8', timeout: 60_000 });
      const name = `azito-hub.cjs ${command.join(' ')}`;
      if (result.status !== 0) throw new Error(`${name} exited ${result.status}: ${result.stderr}`);
      if (result.stderr !== '' || /warning/i.test(result.stdout)) throw new Error(`${name} printed more than its answer:\n${result.stderr}${result.stdout}`);
      console.log(`[smoke-hub-output] ${name}: only its answer`);
    }
  } finally {
    fs.rmSync(out, { recursive: true, force: true });
    fs.rmSync(home, { recursive: true, force: true });
  }
}

void main().catch((err) => {
  console.error(err);
  process.exit(1);
});
