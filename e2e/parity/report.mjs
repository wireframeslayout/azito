// What the two runs say about each row, and what is on the base's screens and not on the head's.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));

const ledger = () => fs.readFileSync(path.join(here, 'ledger.jsonl'), 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line));

/** `P0843: 'data',` lines of unreached.ts. */
const unreached = () => Object.fromEntries([...fs.readFileSync(path.join(here, 'unreached.ts'), 'utf8').matchAll(/^\s*(P\d{4}): '(\w+)',$/gm)].map((m) => [m[1], m[2]]));

/**
 * One row's verdict. A check that fails on the base says the check (or the ledger) is wrong, not that the head lost
 * anything; only base pass + head fail is a loss.
 */
function verdict(base, head) {
  if (!base) return 'no_check';
  if (!base.pass) return 'check_fails_on_base';
  return head?.pass ? base.level : 'lost';
}

export function report(base, head) {
  const why = unreached();
  const rows = ledger();
  const areas = [...new Set(rows.filter((row) => base.rows[row.id] || why[row.id]).map((row) => row.area))];
  const lines = ['# Parity', '', '| area | rows | behavior | presence | lost | check fails on base | no check | unaccounted |', '|---|---|---|---|---|---|---|---|'];
  const details = [];
  let lost = 0;
  for (const area of areas) {
    const count = { behavior: 0, presence: 0, lost: 0, check_fails_on_base: 0, no_check: 0, unaccounted: 0 };
    const inArea = rows.filter((row) => row.area === area);
    for (const row of inArea) {
      let key = verdict(base.rows[row.id], head.rows[row.id]);
      if (key === 'no_check' && !why[row.id]) key = 'unaccounted';
      count[key] += 1;
      if (key === 'lost') details.push(`- LOST ${row.id} ${row.where}: ${row.what} — ${head.rows[row.id]?.error ?? 'not run'}`);
      if (key === 'check_fails_on_base') details.push(`- BASE ${row.id} ${row.where}: ${base.rows[row.id].error}`);
    }
    lost += count.lost;
    lines.push(`| ${area} | ${inArea.length} | ${count.behavior} | ${count.presence} | ${count.lost} | ${count.check_fails_on_base} | ${count.no_check} | ${count.unaccounted} |`);
  }
  const reasons = {};
  for (const [id, reason] of Object.entries(why)) if (!base.rows[id]) reasons[reason] = (reasons[reason] ?? 0) + 1;
  lines.push('', '## No check, by reason', '', ...Object.entries(reasons).sort((a, b) => b[1] - a[1]).map(([reason, n]) => `- ${reason}: ${n}`));
  lines.push('', '## Rows', '', ...details);
  lines.push('', '## On a screen of the base, not on the head');
  for (const [screen, had] of Object.entries(base.screens)) {
    const has = new Set(head.screens[screen] ?? []);
    const gone = had.filter((line) => !has.has(line));
    if (gone.length) lines.push('', `### ${screen}`, '', ...gone.map((line) => `- ${line}`));
  }
  return { markdown: `${lines.join('\n')}\n`, lost };
}
