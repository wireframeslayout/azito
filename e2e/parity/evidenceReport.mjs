// Every row of the ledger has to rest on something (evidence.jsonl, written by evidence.mjs), and what it says it rests
// on has to hold in this run and this checkout.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { changedFiles, citedOf, ledger, onScreen, readJsonl, unreached } from './sources.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, '..', '..');

/** Strongest first. A row is counted once, by its strongest mark. */
const STRENGTH = {
  behavior: 'strong: operated on both builds by a check',
  test: 'medium: a test that asserts it (run by the test suite, not by this comparison)',
  route: 'medium-weak: the request its cited source sends is the same in both builds',
  presence: 'weak: the way in was seen on both builds',
  screen: 'weak: a label its cited source writes is on a screen of both builds',
  read: 'weak: the difference of the code was read, nothing was run',
  same_code: 'weak: the cited files are the same as in the base (says nothing of what they call)',
};

const since = new Map();
const changedSince = (commit) => since.get(commit) ?? since.set(commit, changedFiles(commit)).get(commit);

/** Why a mark no longer holds, or undefined. */
function broken(mark, row, head, changed) {
  // A judgement is about the code it was made on.
  if (mark.commit && citedOf(row).some((file) => changedSince(mark.commit).has(file.path))) return `a cited file has changed since it was read (${mark.commit}): read the row again`;
  if (mark.kind === 'behavior' || mark.kind === 'presence') return head.rows[row.id]?.pass ? undefined : 'its check did not pass';
  if (mark.kind === 'route') return head.writes[mark.at]?.pass ? undefined : `${mark.at} was not sent`;
  if (mark.kind === 'screen') return onScreen(head.screens[mark.at], mark.label) ? undefined : `"${mark.label}" is not on ${mark.at}`;
  if (mark.kind === 'test') return fs.existsSync(path.join(repo, mark.at.split(' › ')[0])) ? undefined : 'the test file is gone';
  if (mark.kind === 'same_code') return citedOf(row).some((file) => changed.has(file.path)) ? 'a cited file has changed' : undefined;
  return undefined;
}

export function evidenceSection(head, baseRef) {
  const evidence = new Map(readJsonl(path.join(here, 'evidence.jsonl')).map((entry) => [entry.id, entry]));
  const changed = changedFiles(baseRef);
  const count = Object.fromEntries([...Object.keys(STRENGTH), 'unchecked'].map((kind) => [kind, 0]));
  const failures = [];
  const differs = [];
  const unreachable = [];
  const unchecked = [];
  const takenOut = [];
  const whyNotChecked = unreached();
  let nothingRun = 0;
  for (const row of ledger()) {
    const entry = evidence.get(row.id);
    if (!entry || (entry.marks.length === 0 && !entry.unchecked)) {
      failures.push(`- NO MARK ${row.id} ${row.where}: ${row.what}`);
      continue;
    }
    for (const mark of entry.marks) {
      const why = broken(mark, row, head, changed);
      if (why) failures.push(`- NO LONGER HOLDS ${row.id} ${row.where} (${mark.kind}): ${why}`);
      // A difference has to be accepted in the ledger (`changed`), with why.
      if (mark.verdict && !row.changed) failures.push(`- ${mark.verdict.toUpperCase()} AND NOT ACCEPTED ${row.id} ${row.where}: ${mark.at}`);
    }
    if (row.changed) differs.push(`- ${row.id} ${row.where}: ${row.changed}`);
    if (row.unreachableInBase) unreachable.push(`- ${row.id} ${row.where}: ${row.unreachableInBase}`);
    if (whyNotChecked[row.id] === 'removed') takenOut.push(`- ${row.id} ${row.where}: ${row.changed ?? ''}`);
    const strongest = Object.keys(STRENGTH).find((kind) => entry.marks.some((mark) => mark.kind === kind));
    count[strongest ?? 'unchecked'] += 1;
    if (strongest === 'read' || strongest === 'same_code') nothingRun += 1;
    if (!strongest) unchecked.push(`- ${row.id} ${row.where}: ${entry.unchecked}${entry.hand ? ` (hand check ${entry.hand})` : ''}`);
  }
  const lines = [
    '', '## Evidence, by the strongest mark of each row', '',
    ...Object.entries(count).map(([kind, n]) => `- ${kind} ${n}${STRENGTH[kind] ? ` — ${STRENGTH[kind]}` : ''}`),
    '', `Rows that rest on the code alone, with nothing run or seen: ${nothingRun}.`,
    '', `Rows taken out on purpose (removed): ${takenOut.length}`,
    '', `### Without a mark, or a mark that no longer holds (${failures.length})`, '', ...failures,
    '', `### Changed on purpose (${differs.length})`, '', ...differs,
    '', `### Could not be done from a screen in the base either (${unreachable.length})`, '', ...unreachable,
    '', `### Taken out on purpose (${takenOut.length})`, '', ...takenOut,
    '', `### Not checked (${unchecked.length})`, '', ...unchecked,
  ];
  return { lines, failures: failures.length };
}
