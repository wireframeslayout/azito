// What the two runs say about each row, and what is on the base's screens and not on the head's.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { allowed } from './allowed.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));

const ledger = () => fs.readFileSync(path.join(here, 'ledger.jsonl'), 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line));

/** `P0843: 'data',` lines of unreached.ts. */
const unreached = () => Object.fromEntries([...fs.readFileSync(path.join(here, 'unreached.ts'), 'utf8').matchAll(/^\s*(P\d{4}): '(\w+)',$/gm)].map((m) => [m[1], m[2]]));

const isAllowed = (side, line) => allowed.some((entry) => entry.side === side && entry.pattern.test(line));

/** Lines that say how busy or how full things were when the screen was looked at, not what can be done on it. */
const MOMENTARY = /検知開始|tier0 |接続中…|cell "稼働中"|稼働中 —|(稼働中|待機中|スリープ中|オフライン) 0|のオブジェクトはありません/;

/** Every GET the build made anywhere in the run. */
const allReads = (build) => new Set([...Object.values(build.rows), ...Object.values(build.screens)].flatMap((item) => item.sent.reads));

/**
 * What one operation sends, compared. What changes something is compared in order. A GET counts as gone only when the
 * other build never made it anywhere (screens ask again by themselves, at moments of their own).
 */
function sendDifferences(base, head, anywhere) {
  const lines = [];
  // A socket's ticket is asked for when a socket happens to open, which is not part of the operation (and v0.13.1 had none).
  const writes = (sent, side) => sent.writes.filter((line) => !line.startsWith('POST /api/ws-ticket ') && !isAllowed(side, line));
  const before = writes(base, 'gone');
  const after = writes(head, 'new');
  if (before.join('\n') !== after.join('\n')) lines.push(...before.map((line) => `base: ${line}`), ...after.map((line) => `head: ${line}`));
  for (const line of new Set(base.reads)) if (!head.reads.includes(line) && !anywhere.head.has(line) && !isAllowed('gone', line)) lines.push(`gone: ${line}`);
  for (const line of new Set(head.reads)) if (!base.reads.includes(line) && !anywhere.base.has(line) && !isAllowed('new', line)) lines.push(`new: ${line}`);
  return lines;
}

/**
 * One row's verdict. A check that fails on the base says the check (or the ledger) is wrong, not that the head lost
 * anything; only base pass + head fail is a loss.
 */
function verdict(base, head, differences) {
  if (!base) return 'no_check';
  if (!base.pass) return 'check_fails_on_base';
  if (!head?.pass) return 'lost';
  return differences.length > 0 ? 'sends_differ' : base.level;
}

/** Lines with the screens they were found on, so that one cause is read once. */
function byLine(found) {
  const lines = new Map();
  for (const [screen, line] of found) lines.set(line, [...(lines.get(line) ?? []), screen]);
  return [...lines].sort(([a], [b]) => a.localeCompare(b))
    .map(([line, on]) => `- \`${line}\` — ${on.length > 4 ? `${on.slice(0, 4).join(', ')} and ${on.length - 4} more` : on.join(', ')}`);
}

function screenDifferences(base, head, anywhere) {
  const found = { itemsGone: [], readsGone: [], readsNew: [], writes: [] };
  for (const [screen, had] of Object.entries(base.screens)) {
    const has = head.screens[screen] ?? { items: ['(not surveyed)'], sent: { reads: [], writes: [] } };
    const items = new Set(has.items);
    for (const line of had.items) if (!items.has(line) && !MOMENTARY.test(line) && !isAllowed('gone', line)) found.itemsGone.push([screen, line]);
    for (const line of has.items) if (line.startsWith('(could not be opened')) found.itemsGone.push([screen, line]);
    for (const line of sendDifferences(had.sent, has.sent, anywhere)) {
      if (line.startsWith('gone: ')) found.readsGone.push([screen, line.slice(6)]);
      else if (line.startsWith('new: ')) found.readsNew.push([screen, line.slice(5)]);
      else found.writes.push([screen, line]);
    }
  }
  return found;
}

/** `'POST /api/x': 'new',` lines of writes/uncovered.ts. */
const uncovered = () => Object.fromEntries([...fs.readFileSync(path.join(here, 'writes', 'uncovered.ts'), 'utf8').matchAll(/^\s*'([A-Z]+ [^']+)': '(\w+)',$/gm)].map((m) => [m[1], m[2]]));

/** By route: what the operation sent in each build. */
function routeSection(base, head) {
  const count = { same: 0, differ: 0, lost: 0, fails_on_base: 0 };
  const details = [];
  for (const [route, before] of Object.entries(base.writes ?? {})) {
    const after = head.writes?.[route];
    if (!before.pass) {
      count.fails_on_base += 1;
      details.push(`- BASE \`${route}\`: ${before.error}`);
    } else if (!after?.pass) {
      count.lost += 1;
      details.push(`- LOST \`${route}\`: ${after?.error ?? 'not run'}`);
    } else {
      // Only what changes something: what a screen reads is compared by the rows and the screens.
      const differences = sendDifferences({ ...before.sent, reads: [] }, { ...after.sent, reads: [] }, { base: new Set(), head: new Set() });
      if (differences.length === 0) count.same += 1;
      else {
        count.differ += 1;
        details.push(`- SENDS \`${route}\``, ...differences.map((line) => `  - \`${line}\``));
      }
    }
  }
  const reasons = {};
  for (const [route, reason] of Object.entries(uncovered())) if (!base.writes?.[route]) (reasons[reason] ??= []).push(route);
  const lines = ['', '## Changing requests, by route', '', `compared and the same: ${count.same}, differ: ${count.differ}, lost: ${count.lost}, fails on base: ${count.fails_on_base}`, '', ...details];
  for (const [reason, routes] of Object.entries(reasons)) lines.push('', `### Not compared: ${reason} (${routes.length})`, '', ...routes.map((route) => `- \`${route}\``));
  return { lines, lost: count.lost + count.differ };
}

export function report(base, head) {
  const why = unreached();
  const rows = ledger();
  const anywhere = { base: allReads(base), head: allReads(head) };
  const areas = [...new Set(rows.filter((row) => base.rows[row.id] || why[row.id]).map((row) => row.area))];
  const lines = ['# Parity', '', '| area | rows | behavior | presence | lost | sends differ | check fails on base | no check | unaccounted |', '|---|---|---|---|---|---|---|---|---|'];
  const details = [];
  let lost = 0;
  let writesCompared = 0;
  for (const area of areas) {
    const count = { behavior: 0, presence: 0, lost: 0, sends_differ: 0, check_fails_on_base: 0, no_check: 0, unaccounted: 0 };
    const inArea = rows.filter((row) => row.area === area);
    for (const row of inArea) {
      const [before, after] = [base.rows[row.id], head.rows[row.id]];
      const differences = before?.pass && after?.pass ? sendDifferences(before.sent, after.sent, anywhere) : [];
      let key = verdict(before, after, differences);
      if (key === 'no_check' && !why[row.id]) key = 'unaccounted';
      count[key] += 1;
      if (key === 'behavior' && before.sent.writes.length > 0) writesCompared += 1;
      if (key === 'lost') details.push(`- LOST ${row.id} ${row.where}: ${row.what} — ${after?.error ?? 'not run'}`);
      if (key === 'sends_differ') details.push(`- SENDS ${row.id} ${row.where}: ${row.what}`, ...differences.map((line) => `  - \`${line}\``));
      if (key === 'check_fails_on_base') details.push(`- BASE ${row.id} ${row.where}: ${before.error}`);
    }
    lost += count.lost + count.sends_differ;
    lines.push(`| ${area} | ${inArea.length} | ${Object.values(count).join(' | ')} |`);
  }
  const reasons = {};
  for (const [id, reason] of Object.entries(why)) if (!base.rows[id]) reasons[reason] = (reasons[reason] ?? 0) + 1;
  lines.push('', `Operated rows whose writing requests were compared: ${writesCompared}.`);
  lines.push('', '## No check, by reason', '', ...Object.entries(reasons).sort((a, b) => b[1] - a[1]).map(([reason, n]) => `- ${reason}: ${n}`));
  lines.push('', '## Rows', '', ...details);
  const screens = screenDifferences(base, head, anywhere);
  lines.push('', `## Screens (${Object.keys(base.screens).length})`);
  lines.push('', '### On a screen of the base, not on the head', '', ...byLine(screens.itemsGone));
  lines.push('', '### Asked by the base, never by the head', '', ...byLine(screens.readsGone));
  lines.push('', '### Asked by the head, never by the base', '', ...byLine(screens.readsNew));
  lines.push('', '### Other writes while a screen opens', '', ...byLine(screens.writes));
  const routes = routeSection(base, head);
  lines.push(...routes.lines);
  return { markdown: `${lines.join('\n')}\n`, lost: lost + screens.itemsGone.length + routes.lost };
}
