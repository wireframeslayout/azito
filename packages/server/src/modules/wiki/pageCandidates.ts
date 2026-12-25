// Which pages are worth ranking for a sentence: the index names them, so the work does not grow with the size of the wiki.
import type { Database } from 'better-sqlite3';
import { normalizeText } from './textNormalize';

/** Pages ranked at most, and how much of each is read. */
export const CANDIDATE_LIMIT = 30;
export const RANKED_BODY_CHARS = 20_000;
const TITLE_CANDIDATES = 10;
/** The rarest trigrams tell the most and are the cheapest to look up. */
const QUERY_GRAMS = 24;
const EXPANSIONS_PER_PAIR = 4;

export interface Candidate {
  rowid: number;
  /** Normalized, the body cut at `RANKED_BODY_CHARS`. */
  title: string;
  body: string;
}

const inList = (values: unknown[]): string => values.map(() => '?').join(', ');

/** Trigrams of the pieces. A piece of two characters becomes the indexed trigrams that start with it. */
function gramsOf(db: Database, pieces: string[]): string[] {
  const expand = db.prepare('SELECT term FROM wiki_vocab WHERE term >= ? AND term < ? LIMIT ?').pluck();
  const grams = new Set<string>();
  for (const piece of pieces) {
    const chars = [...piece];
    if (chars.length === 2) (expand.all(piece, `${piece}\u{10ffff}`, EXPANSIONS_PER_PAIR) as string[]).forEach((g) => grams.add(g));
    for (let i = 0; i + 3 <= chars.length; i++) grams.add(chars.slice(i, i + 3).join(''));
  }
  return [...grams];
}

/** The rarest of them; one that most pages hold says nothing and costs the most. */
function rarest(db: Database, grams: string[], pages: number): string[] {
  const count = db.prepare('SELECT doc FROM wiki_vocab WHERE term = ?').pluck();
  const found = grams.map((gram) => ({ gram, pages: (count.get(gram) as number | undefined) ?? 0 }))
    .filter((g) => g.pages > 0)
    .sort((a, b) => a.pages - b.pages);
  const telling = found.filter((g) => g.pages <= Math.max(3, pages / 2));
  return (telling.length > 0 ? telling : found.slice(0, 3)).slice(0, QUERY_GRAMS).map((g) => g.gram);
}

function matching(db: Database, folders: string[], grams: string[]): number[] {
  if (grams.length === 0) return [];
  const query = grams.map((g) => `"${g.replace(/"/g, '""')}"`).join(' OR ');
  return db.prepare(
    `SELECT p.id FROM wiki_fts JOIN wiki_pages p ON p.id = wiki_fts.rowid
     WHERE wiki_fts MATCH ? AND p.folder IN (${inList(folders)}) ORDER BY bm25(wiki_fts) LIMIT ${CANDIDATE_LIMIT}`,
  ).pluck().all(query, ...folders) as number[];
}

/** Titles are short: all of them can be looked at, also for words the trigrams miss. */
function titled(db: Database, folders: string[], pieces: string[]): number[] {
  const rows = db.prepare(`SELECT id, title FROM wiki_pages WHERE folder IN (${inList(folders)})`).all(...folders) as Array<{ id: number; title: string }>;
  return rows.map((row) => {
    const title = normalizeText(row.title);
    return { id: row.id, held: pieces.filter((piece) => title.includes(piece)).length };
  }).filter((row) => row.held > 0).sort((a, b) => b.held - a.held).slice(0, TITLE_CANDIDATES).map((row) => row.id);
}

export function findCandidates(db: Database, folders: string[], pieces: string[]): Candidate[] {
  const pages = db.prepare('SELECT COUNT(*) FROM wiki_pages').pluck().get() as number;
  const rowids = [...new Set([...matching(db, folders, rarest(db, gramsOf(db, pieces), pages)), ...titled(db, folders, pieces)])];
  const read = db.prepare(`SELECT rowid, title, substr(body, 1, ${RANKED_BODY_CHARS}) AS body FROM wiki_fts WHERE rowid = ?`);
  return rowids.map((rowid) => read.get(rowid) as Candidate);
}
