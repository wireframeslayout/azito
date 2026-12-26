// What the ledger and the sources it cites say, read mechanically.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, '..', '..');
const SRC = 'packages/frontend/src/';
/** Lines around a cited line that are read with it. */
const AROUND = 2;

const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });

export const readJsonl = (file) => fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line));
export const ledger = () => readJsonl(path.join(here, 'ledger.jsonl'));

/** `P0843: 'data',` lines of unreached.ts. */
export const unreached = () => Object.fromEntries([...fs.readFileSync(path.join(here, 'unreached.ts'), 'utf8').matchAll(/^\s*(P\d{4}): '(\w+)',$/gm)].map((m) => [m[1], m[2]]));

/** By row id, the strongest level a check of checks/ looks at it with. */
export function checkLevels() {
  const levels = {};
  for (const name of fs.readdirSync(path.join(here, 'checks'))) {
    const text = fs.readFileSync(path.join(here, 'checks', name), 'utf8');
    for (const [, level, ids] of text.matchAll(/\b(behavior|presence)\(\s*(\[[^\]]*\]|'P\d{4}')/g)) {
      for (const [id] of ids.matchAll(/P\d{4}/g)) if (levels[id] !== 'behavior') levels[id] = level;
    }
  }
  return levels;
}

/** `components/x.tsx:45-52` of a row's `src`, as a path from the repository and a range of lines. */
export const citedOf = (row) => row.src.map((entry) => {
  const [, file, from, to] = /^([^:]+?)(?::(\d+)(?:-(\d+))?)?$/.exec(entry);
  return { path: SRC + file, from: from ? Number(from) : undefined, to: from ? Number(to ?? from) : undefined };
});

/** Files under the frontend's sources that differ from the base, by their path in the base. A renamed file differs. */
export function changedFiles(baseRef) {
  return new Set(git('diff', '--name-status', '-M', baseRef, '--', SRC).split('\n').filter(Boolean).map((line) => line.split('\t')[1]));
}

const texts = new Map();
function baseText(baseRef, file) {
  if (!texts.has(file)) {
    let text;
    try {
      // A cited file the base does not have (a wrong `src` in the ledger) is read as nothing.
      text = execFileSync('git', ['show', `${baseRef}:${file}`], { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
    } catch {
      text = null;
    }
    texts.set(file, text);
  }
  return texts.get(file);
}

/** The cited lines (with a little around them) as they were in the base, the version the ledger was written from. */
function excerpts(cited, baseRef) {
  return cited.flatMap(({ path: file, from, to }) => {
    const text = baseText(baseRef, file);
    if (text === null || from === undefined) return [];
    return [{ text, excerpt: text.split('\n').slice(Math.max(0, from - 1 - AROUND), to + AROUND).join('\n') }];
  });
}

export function routesIn(cited, baseRef) {
  return [...new Set(excerpts(cited, baseRef).flatMap(({ excerpt }) => [...excerpt.matchAll(/'((?:POST|PUT|PATCH|DELETE) \/api\/[^']+)'/g)].map((m) => m[1])))];
}

let japanese;
function translation(namespace, key) {
  japanese ??= Object.fromEntries(fs.readdirSync(path.join(repo, SRC, 'i18n/locales/ja')).map((name) => [name.replace(/\.json$/, ''), JSON.parse(fs.readFileSync(path.join(repo, SRC, 'i18n/locales/ja', name), 'utf8'))]));
  return key.split('.').reduce((node, part) => node?.[part], japanese[namespace]);
}

/** The Japanese texts of the translation keys written in the cited lines. Ones with a placeholder cannot be matched. */
export function labelsIn(cited, baseRef) {
  const labels = excerpts(cited, baseRef).flatMap(({ text, excerpt }) => {
    const fallback = /useTranslation\(\s*\[?\s*'(\w+)'/.exec(text)?.[1] ?? 'common';
    return [...excerpt.matchAll(/\bt\w?\(\s*'(?:(\w+):)?([\w.]+)'/g)].map((m) => translation(m[1] ?? fallback, m[2]));
  });
  return [...new Set(labels.filter((label) => typeof label === 'string' && label.length >= 2 && !label.includes('{{')))];
}

/** Whether a surveyed screen holds that text as the whole name or text of one of its parts. */
export function onScreen(screen, label) {
  const plain = label.replace(/\d+/g, '0');
  return screen?.items.some((item) => item.includes(`"${plain}"`) || item.endsWith(`: ${plain}`)) ?? false;
}
