#!/usr/bin/env node
// Compares two checkouts of AZITO screen by screen and row by row of the ledger (see README.md).
//
//   node e2e/parity/run.mjs <base checkout> [<head checkout>] [--out <dir>] [--serial]
//
// Both checkouts need `npm ci`, `npm run build:web` and the tui-supervisor built. The head checkout defaults to this one.
// The two builds run at the same time, a hub each.
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { report } from './report.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, '..', '..');
const args = process.argv.slice(2);
const outAt = args.indexOf('--out');
const out = path.resolve(outAt >= 0 ? args.splice(outAt, 2)[1] : path.join(here, 'results'));
const serialAt = args.indexOf('--serial');
const serial = serialAt >= 0 && args.splice(serialAt, 1).length > 0;
const [base, head = repo] = args;
if (!base) {
  console.error('usage: node e2e/parity/run.mjs <base checkout> [<head checkout>] [--out <dir>] [--serial]');
  process.exit(2);
}
fs.mkdirSync(out, { recursive: true });

/**
 * One build's run, in a hub of its own (its data, home and tmux server are temporary, its port free), so two can run at
 * once. Its output goes to `<label>.log`.
 */
function build(label, root) {
  const result = path.join(out, `${label}.json`);
  fs.rmSync(result, { force: true });
  const env = { ...process.env, PARITY_ROOT: path.resolve(root), PARITY_RESULT: result, PARITY_SIDE: label };
  // Nothing of a hub or a tmux this may be run from.
  for (const name of ['MISAO_SOCKET', 'AZITO_UI_TOKEN', 'TMUX']) delete env[name];
  const cli = path.join(repo, 'node_modules', '@playwright', 'test', 'cli.js');
  const log = path.join(out, `${label}.log`);
  const fd = fs.openSync(log, 'w');
  const child = spawn(process.execPath, [cli, 'test', '--config', path.join(repo, 'e2e', 'parity.config.ts'), '--output', path.join(out, `test-results-${label}`), 'run.parity'], { cwd: repo, env, stdio: ['ignore', fd, fd] });
  fs.closeSync(fd);
  console.log(`${label}: running (${log})`);
  return new Promise((resolve, reject) => {
    child.on('error', reject);
    child.on('close', (status) => {
      // The result is written however the run ended; a run cut short has checked only a part, and the rest is not "lost".
      if (status !== 0 || !fs.existsSync(result)) return reject(new Error(`${label}: the run did not finish (see ${log}); nothing is compared`));
      console.log(`${label}: done`);
      resolve(JSON.parse(fs.readFileSync(result, 'utf8')));
    });
  });
}

const runs = [['base', base], ['head', head]];
// Two hubs at once by default; `--serial` on a loaded machine.
const [before, after] = serial
  ? [await build(...runs[0]), await build(...runs[1])]
  : await Promise.all(runs.map((run) => build(...run)));
const baseRef = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: path.resolve(base), encoding: 'utf8' }).trim();
const text = report(before, after, baseRef);
fs.writeFileSync(path.join(out, 'report.md'), text.markdown);
console.log(text.markdown);
process.exit(text.lost > 0 ? 1 : 0);
