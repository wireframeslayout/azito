#!/usr/bin/env node
// Compares two checkouts of AZITO screen by screen and row by row of the ledger (see README.md).
//
//   node e2e/parity/run.mjs <base checkout> [<head checkout>] [--out <dir>]
//
// Both checkouts need `npm ci`, `npm run build:web` and the tui-supervisor built. The head checkout defaults to this one.
// One hub runs at a time.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { report } from './report.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, '..', '..');
const args = process.argv.slice(2);
const outAt = args.indexOf('--out');
const out = path.resolve(outAt >= 0 ? args.splice(outAt, 2)[1] : path.join(here, 'results'));
const [base, head = repo] = args;
if (!base) {
  console.error('usage: node e2e/parity/run.mjs <base checkout> [<head checkout>] [--out <dir>]');
  process.exit(2);
}
fs.mkdirSync(out, { recursive: true });

function build(label, root) {
  const result = path.join(out, `${label}.json`);
  fs.rmSync(result, { force: true });
  const env = { ...process.env, PARITY_ROOT: path.resolve(root), PARITY_RESULT: result };
  // Nothing of a hub or a tmux this may be run from.
  for (const name of ['MISAO_SOCKET', 'AZITO_UI_TOKEN', 'TMUX']) delete env[name];
  const ran = spawnSync(process.execPath, [path.join(repo, 'node_modules', '@playwright', 'test', 'cli.js'), 'test', '--config', path.join(repo, 'e2e', 'parity.config.ts'), 'run.parity'], { cwd: repo, env, stdio: 'inherit' });
  if (!fs.existsSync(result)) {
    console.error(`${label}: no result (the run did not finish)`);
    process.exit(1);
  }
  const run = JSON.parse(fs.readFileSync(result, 'utf8'));
  // A run that stopped while setting up has checked nothing: not the same as every row being lost.
  if (Object.keys(run.rows).length === 0 && Object.keys(run.writes).length === 0) {
    console.error(`${label}: no row was checked (the run failed while starting or seeding; see above)`);
    process.exit(1);
  }
  // The result is written however the run ended; a run cut short has checked only a part, and the rest is not "lost".
  if (ran.status !== 0) {
    console.error(`${label}: the run did not finish (see above); the result is partial and is not compared`);
    process.exit(1);
  }
  return run;
}

const text = report(build('base', base), build('head', head));
fs.writeFileSync(path.join(out, 'report.md'), text.markdown);
console.log(text.markdown);
process.exit(text.lost > 0 ? 1 : 0);
