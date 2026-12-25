// Which pages are worth ranking for a sentence, and which part of each. Only the rows of the folders that may be seen are
// read, so neither the answer nor the time depends on what other projects hold.
import type { Database } from 'better-sqlite3';
import { BETWEEN_ROWS, type RowRange } from './rowBands';
import { pairQuery } from './shortTerms';
import { charStart } from './textBytes';
import { normalizeText } from './textNormalize';

/** Pages ranked at most, and how much of each is read. */
export const CANDIDATE_LIMIT = 30;
export const RANKED_BODY_CHARS = 20_000;
/** Read before and after each place a piece was found (a Japanese character takes three bytes). */
const WINDOW_BYTES = 1800;
const RANKED_BODY_BYTES = RANKED_BODY_CHARS * 3;
/** How often a page says a piece is counted for the likeliest pages, up to this much text. */
const COUNTED_PAGES = 200;
const COUNTED_BYTES = 3_000_000;
const COUNTED_TIMES = 8;

export interface Candidate {
  rowid: number;
  /** Normalized; the body is the start of the page and what surrounds the pieces found in it. */
  title: string;
  body: string;
}

interface Visible {
  title: string;
  length: number;
}

interface Hit {
  piece: string;
  rarity: number;
  inTitle: boolean;
}

/** BM25's share of one piece: more for saying it often, less for a long page. */
const weight = (times: number, lengthRatio: number): number => (times * 2.2) / (times + 1.2 * (0.25 + 0.75 * lengthRatio));

function visiblePages(db: Database, folders: string[], ranges: RowRange[]): Map<number, Visible> {
  const read = db.prepare(`SELECT id, title, octet_length(body) AS length FROM wiki_pages WHERE id ${BETWEEN_ROWS} AND folder IN (${folders.map(() => '?').join(', ')})`);
  const rows = ranges.flatMap((range) => read.all(...range, ...folders) as Array<{ id: number; title: string; length: number }>);
  return new Map(rows.map((row) => [row.id, { title: normalizeText(row.title), length: row.length }]));
}

function hitsByPage(db: Database, ranges: RowRange[], pieces: string[], pages: Map<number, Visible>): Map<number, Hit[]> {
  const long = db.prepare(`SELECT rowid FROM wiki_fts WHERE wiki_fts MATCH ? AND rowid ${BETWEEN_ROWS}`).pluck();
  const short = db.prepare(`SELECT rowid FROM wiki_pairs WHERE wiki_pairs MATCH ? AND rowid ${BETWEEN_ROWS}`).pluck();
  const hits = new Map<number, Hit[]>();
  for (const piece of pieces) {
    const pair = [...piece].length < 3;
    const query = pair ? pairQuery(piece) : `"${piece.replace(/"/g, '""')}"`;
    const found = ranges.flatMap((range) => (pair ? short : long).all(query, ...range) as number[]).filter((rowid) => pages.has(rowid));
    const rarity = Math.log(1 + (pages.size - found.length + 0.5) / (found.length + 0.5));
    for (const rowid of found) {
      const hit = { piece, rarity, inTitle: pages.get(rowid)!.title.includes(piece) };
      hits.get(rowid)?.push(hit) ?? hits.set(rowid, [hit]);
    }
  }
  return hits;
}

function timesIn(body: Buffer, piece: string): number {
  const wanted = Buffer.from(piece);
  let times = 0;
  for (let at = body.indexOf(wanted); at >= 0 && times < COUNTED_TIMES; at = body.indexOf(wanted, at + wanted.length)) times++;
  return Math.max(1, times);
}

/** A page's normalized body as bytes, read once per search. */
function bodyReader(db: Database): (rowid: number) => Buffer {
  const read = db.prepare('SELECT CAST(body AS BLOB) FROM wiki_fts WHERE rowid = CAST(? AS INTEGER)').pluck();
  const kept = new Map<number, Buffer>();
  return (rowid) => {
    const body = kept.get(rowid) ?? (read.get(rowid) as Buffer);
    kept.set(rowid, body);
    return body;
  };
}

/** The likeliest pages, best first: by which pieces they hold and their length, then by how often for the first of them. */
function ranked(pages: Map<number, Visible>, hits: Map<number, Hit[]>, bodyOf: (rowid: number) => Buffer): Array<[number, Hit[]]> {
  const average = [...pages.values()].reduce((sum, page) => sum + page.length, 0) / Math.max(1, pages.size);
  const score = (rowid: number, times: (piece: string) => number): number => {
    const ratio = pages.get(rowid)!.length / Math.max(1, average);
    return hits.get(rowid)!.reduce((sum, hit) => sum + hit.rarity * (weight(times(hit.piece), ratio) + (hit.inTitle ? 1 : 0)), 0);
  };
  const order = (rows: Array<{ rowid: number; score: number }>) => rows.sort((a, b) => b.score - a.score || a.rowid - b.rowid);
  const likely = order([...hits.keys()].map((rowid) => ({ rowid, score: score(rowid, () => 1) }))).slice(0, COUNTED_PAGES);
  let counted = 0;
  for (const row of likely) {
    if (counted >= COUNTED_BYTES) break;
    const body = bodyOf(row.rowid);
    counted += body.length;
    row.score = score(row.rowid, (piece) => timesIn(body, piece));
  }
  return order(likely).map((row) => [row.rowid, hits.get(row.rowid)!]);
}

/** At most about `RANKED_BODY_CHARS`: the whole body, or the places where the pieces stand (the rarest first). */
function passageOf(body: Buffer, pieces: string[]): string {
  if (body.length <= RANKED_BODY_CHARS) return body.toString('utf-8');
  const windows: Array<[number, number]> = [];
  let length = 0;
  for (const piece of pieces) {
    const at = body.indexOf(piece);
    if (at < 0 || windows.some(([from, to]) => at >= from && at < to)) continue;
    const window: [number, number] = [charStart(body, at - WINDOW_BYTES), charStart(body, at + WINDOW_BYTES)];
    windows.push(window);
    length += window[1] - window[0];
    if (length >= RANKED_BODY_BYTES) break;
  }
  if (windows.length === 0) return body.toString('utf-8', 0, charStart(body, RANKED_BODY_CHARS));
  return windows.sort((a, b) => a[0] - b[0]).map(([from, to]) => body.toString('utf-8', from, to)).join('\n').slice(0, RANKED_BODY_CHARS);
}

export function findCandidates(db: Database, folders: string[], ranges: RowRange[], pieces: string[]): Candidate[] {
  const pages = visiblePages(db, folders, ranges);
  const bodyOf = bodyReader(db);
  const titleOf = db.prepare('SELECT title FROM wiki_fts WHERE rowid = CAST(? AS INTEGER)').pluck();
  return ranked(pages, hitsByPage(db, ranges, pieces, pages), bodyOf).slice(0, CANDIDATE_LIMIT).map(([rowid, hits]) => {
    const rarestFirst = [...hits].sort((a, b) => b.rarity - a.rarity).map((hit) => hit.piece);
    return { rowid, title: titleOf.get(rowid) as string, body: passageOf(bodyOf(rowid), rarestFirst) };
  });
}
