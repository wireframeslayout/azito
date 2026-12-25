// Which pages are worth ranking for a sentence, and which part of each: the index names them, so the work does not grow
// with the size of the wiki. Everything here is counted within the folders that may be seen: what another project holds
// does not change what is found.
import type { Database } from 'better-sqlite3';
import { pairQuery } from './shortTerms';
import { normalizeText } from './textNormalize';

/** Pages ranked at most, and how much of each is read. */
export const CANDIDATE_LIMIT = 30;
export const RANKED_BODY_CHARS = 20_000;
/** Read before and after each place a piece was found. */
const WINDOW_CHARS = 600;

export interface Candidate {
  rowid: number;
  /** Normalized; the body is the start of the page and what surrounds the pieces found in it. */
  title: string;
  body: string;
}

const inList = (values: unknown[]): string => values.map(() => '?').join(', ');

/** The rows of the visible folders that hold the piece. */
function holding(db: Database, piece: string, visible: Set<number>): number[] {
  const short = [...piece].length < 3;
  const rows = short
    ? db.prepare('SELECT rowid FROM wiki_pairs WHERE wiki_pairs MATCH ?').pluck().all(pairQuery(piece))
    : db.prepare('SELECT rowid FROM wiki_fts WHERE wiki_fts MATCH ?').pluck().all(`"${piece.replace(/"/g, '""')}"`);
  return (rows as number[]).filter((rowid) => visible.has(rowid));
}

/** At most `RANKED_BODY_CHARS`: the whole body, or the places where the pieces stand (the rarest first). */
function passageOf(body: string, pieces: string[]): string {
  if (body.length <= RANKED_BODY_CHARS) return body;
  const windows: Array<[number, number]> = [];
  let length = 0;
  for (const piece of pieces) {
    const at = body.indexOf(piece);
    if (at < 0 || windows.some(([from, to]) => at >= from && at < to)) continue;
    const window: [number, number] = [Math.max(0, at - WINDOW_CHARS), Math.min(body.length, at + WINDOW_CHARS)];
    windows.push(window);
    length += window[1] - window[0];
    if (length >= RANKED_BODY_CHARS) break;
  }
  if (windows.length === 0) return body.slice(0, RANKED_BODY_CHARS);
  return windows.sort((a, b) => a[0] - b[0]).map(([from, to]) => body.slice(from, to)).join('\n').slice(0, RANKED_BODY_CHARS);
}

/** Pages scored by which pieces they hold, rare ones (among the visible pages) counting more. */
function score(db: Database, folders: string[], pieces: string[]): Map<number, { score: number; pieces: Array<{ piece: string; pages: number }> }> {
  const rows = db.prepare(`SELECT id, title FROM wiki_pages WHERE folder IN (${inList(folders)})`).all(...folders) as Array<{ id: number; title: string }>;
  const titles = new Map(rows.map((row) => [row.id, normalizeText(row.title)]));
  const visible = new Set(titles.keys());
  const scores = new Map<number, { score: number; pieces: Array<{ piece: string; pages: number }> }>();
  for (const piece of pieces) {
    const found = holding(db, piece, visible);
    const rarity = Math.log(1 + (visible.size - found.length + 0.5) / (found.length + 0.5));
    for (const rowid of found) {
      const entry = scores.get(rowid) ?? { score: 0, pieces: [] };
      entry.score += titles.get(rowid)!.includes(piece) ? rarity * 2 : rarity;
      entry.pieces.push({ piece, pages: found.length });
      scores.set(rowid, entry);
    }
  }
  return scores;
}

export function findCandidates(db: Database, folders: string[], pieces: string[]): Candidate[] {
  const best = [...score(db, folders, pieces)]
    .sort(([a, left], [b, right]) => right.score - left.score || a - b)
    .slice(0, CANDIDATE_LIMIT);
  const read = db.prepare('SELECT title, body FROM wiki_fts WHERE rowid = ?');
  return best.map(([rowid, entry]) => {
    const { title, body } = read.get(rowid) as { title: string; body: string };
    const rarestFirst = entry.pieces.sort((a, b) => a.pages - b.pages).map((p) => p.piece);
    return { rowid, title, body: passageOf(body, rarestFirst) };
  });
}
