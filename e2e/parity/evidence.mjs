#!/usr/bin/env node
// Writes evidence.jsonl: for every row of the ledger, what it rests on. Nothing is inferred from the words of a row.
//
//   node e2e/parity/evidence.mjs <results dir of run.mjs> [--base v0.13.1]
//
// The marks come from: the checks (checks/), the judgements made by reading the code and tests (judged.jsonl), the
// reasons for no check (unreached.ts), git (which cited files are untouched), and what the source cited by a row holds
// (a label seen on a surveyed screen, a route whose request was compared). Run it from a checkout of the version compared.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { changedFiles, citedOf, ledger, routesIn, labelsIn, onScreen, readJsonl, checkLevels, unreached } from './sources.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const baseAt = args.indexOf('--base');
const baseRef = baseAt >= 0 ? args.splice(baseAt, 2)[1] : 'v0.13.1';
const [results] = args;
if (!results) {
  console.error('usage: node e2e/parity/evidence.mjs <results dir of run.mjs> [--base <ref>]');
  process.exit(2);
}
const before = JSON.parse(fs.readFileSync(path.join(results, 'base.json'), 'utf8'));
const after = JSON.parse(fs.readFileSync(path.join(results, 'head.json'), 'utf8'));
const judged = new Map(readJsonl(path.join(here, 'judged.jsonl')).map((entry) => [entry.id, entry]));
const levels = checkLevels();
const reasons = unreached();
const changed = changedFiles(baseRef);

function marksOf(row) {
  const marks = [];
  const passes = (build) => build.rows[row.id]?.pass;
  if (levels[row.id] && passes(before) && passes(after)) marks.push({ kind: levels[row.id], at: before.rows[row.id].screen });
  const judgement = judged.get(row.id);
  if (judgement?.how === 'test' && judgement.verdict === 'same') marks.push({ kind: 'test', at: `${judgement.test.file} › ${judgement.test.name}`, commit: judgement.commit });
  else if (judgement && judgement.verdict !== 'unsure') marks.push({ kind: 'read', at: judgement.note, commit: judgement.commit, ...(judgement.verdict !== 'same' && { verdict: judgement.verdict }) });
  const cited = citedOf(row);
  // A reader matched the row's operation to one of the operations whose requests are compared.
  if (judgement?.route && before.writes[judgement.route]?.pass && after.writes[judgement.route]?.pass) marks.push({ kind: 'route', at: judgement.route, commit: judgement.commit });
  if (cited.every((file) => !changed.has(file.path))) marks.push({ kind: 'same_code', at: cited.map((file) => file.path).join(' ') });
  for (const route of routesIn(cited, baseRef)) if (route !== judgement?.route && before.writes[route]?.pass && after.writes[route]?.pass) marks.push({ kind: 'route', at: route });
  for (const label of labelsIn(cited, baseRef)) {
    const screen = Object.keys(before.screens).find((name) => onScreen(before.screens[name], label) && onScreen(after.screens[name], label));
    if (screen) marks.push({ kind: 'screen', at: screen, label });
  }
  return marks;
}

const lines = ledger().map((row) => {
  const judgement = judged.get(row.id);
  const marks = marksOf(row);
  const why = judgement?.verdict === 'unsure' ? `unsure: ${judgement.note}` : reasons[row.id];
  return JSON.stringify({ id: row.id, marks, ...(judgement?.hand && { hand: judgement.hand }), ...(why && { unchecked: why }) });
});
fs.writeFileSync(path.join(here, 'evidence.jsonl'), `${lines.join('\n')}\n`);
