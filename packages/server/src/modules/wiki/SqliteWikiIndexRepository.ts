// The search index of the page files: FTS5 trigrams, and pairs of characters for words of fewer than three.
import type { Database } from 'better-sqlite3';
import { findCandidates, type Candidate } from './pageCandidates';
import { versionOf } from './pageFormat';
import { pairQuery, pairTokens } from './shortTerms';
import { normalizeText } from './textNormalize';
import type { PageContent, WikiPageKind } from './wikiTypes';

/** A page as listed: without its body, which only the pages that are shown are read for. */
export interface IndexedPage extends Omit<PageContent, 'body'> {
  rowid: number;
  folder: string;
  pageId: string;
  version: string;
}

interface PageRow {
  id: number;
  folder: string;
  page_id: string;
  title: string;
  kind: WikiPageKind;
  source: string;
  reviewed_on: string | null;
  locked: number;
  auto_updated: number;
  version: string;
}

const COLUMNS = ['id', 'folder', 'page_id', 'title', 'kind', 'source', 'reviewed_on', 'locked', 'auto_updated', 'version']
  .map((column) => `p.${column}`).join(', ');

function toPage(row: PageRow): IndexedPage {
  return {
    rowid: row.id, folder: row.folder, pageId: row.page_id, title: row.title, kind: row.kind, source: row.source,
    reviewedOn: row.reviewed_on, locked: row.locked === 1, autoUpdated: row.auto_updated === 1, version: row.version,
  };
}

const SNIPPET_MARGIN = 2000;

const inList = (values: string[]): string => values.map(() => '?').join(', ');

export class SqliteWikiIndexRepository {
  constructor(private readonly db: Database) {}

  upsert(folder: string, pageId: string, page: PageContent): void {
    this.remove(folder, pageId);
    const { lastInsertRowid } = this.db.prepare(
      `INSERT INTO wiki_pages (folder, page_id, title, kind, source, reviewed_on, locked, auto_updated, version, body)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(folder, pageId, page.title, page.kind, page.source, page.reviewedOn, Number(page.locked), Number(page.autoUpdated), versionOf(page), page.body);
    const [title, body] = [normalizeText(page.title), normalizeText(page.body)];
    this.db.prepare('INSERT INTO wiki_fts (rowid, title, body) VALUES (?, ?, ?)').run(lastInsertRowid, title, body);
    this.db.prepare('INSERT INTO wiki_pairs (rowid, pairs) VALUES (?, ?)').run(lastInsertRowid, pairTokens([title, body]));
  }

  remove(folder: string, pageId: string): void {
    this.db.prepare('DELETE FROM wiki_fts WHERE rowid IN (SELECT id FROM wiki_pages WHERE folder = ? AND page_id = ?)').run(folder, pageId);
    this.db.prepare('DELETE FROM wiki_pairs WHERE rowid IN (SELECT id FROM wiki_pages WHERE folder = ? AND page_id = ?)').run(folder, pageId);
    this.db.prepare('DELETE FROM wiki_pages WHERE folder = ? AND page_id = ?').run(folder, pageId);
  }

  replaceAll(pages: Array<{ folder: string; pageId: string; page: PageContent }>): void {
    this.db.transaction(() => {
      this.db.exec('DELETE FROM wiki_fts WHERE 1; DELETE FROM wiki_pairs WHERE 1; DELETE FROM wiki_pages WHERE 1;');
      for (const { folder, pageId, page } of pages) this.upsert(folder, pageId, page);
    })();
  }

  list(folders: string[]): IndexedPage[] {
    const rows = this.db.prepare(`SELECT ${COLUMNS} FROM wiki_pages p WHERE p.folder IN (${inList(folders)}) ORDER BY p.title, p.page_id`)
      .all(...folders) as PageRow[];
    return rows.map(toPage);
  }

  /** The page's body as written, around the first of the terms (given rarest first) it holds; else its start. */
  bodyAround(rowid: number, terms: string[]): string {
    // Found in the normalized text, whose length differs little from the written one: the margin covers it.
    const find = this.db.prepare('SELECT instr(body, ?) FROM wiki_fts WHERE rowid = ?').pluck();
    let at = 0;
    for (const term of terms) {
      at = find.get(term, rowid) as number;
      if (at > 0) break;
    }
    return this.db.prepare('SELECT substr(body, ?, ?) FROM wiki_pages WHERE id = ?').pluck()
      .get(Math.max(1, at - SNIPPET_MARGIN), SNIPPET_MARGIN * 3, rowid) as string;
  }

  /** The pages worth ranking for the pieces of a sentence. */
  candidates(folders: string[], pieces: string[]): Array<Candidate & { page: IndexedPage }> {
    const find = this.db.prepare(`SELECT ${COLUMNS} FROM wiki_pages p WHERE p.id = ?`);
    return findCandidates(this.db, folders, pieces).map((c) => ({ ...c, page: toPage(find.get(c.rowid) as PageRow) }));
  }

  /** The pages that hold every term (already normalized) in their title or body. */
  search(folders: string[], terms: string[]): IndexedPage[] {
    const long = terms.filter((t) => [...t].length >= 3);
    const short = terms.filter((t) => [...t].length < 3);
    const conditions = [`p.folder IN (${inList(folders)})`];
    const params: string[] = [...folders];
    if (long.length > 0) {
      conditions.push('p.id IN (SELECT rowid FROM wiki_fts WHERE wiki_fts MATCH ?)');
      params.push(long.map((t) => `"${t.replace(/"/g, '""')}"`).join(' AND '));
    }
    if (short.length > 0) {
      conditions.push('p.id IN (SELECT rowid FROM wiki_pairs WHERE wiki_pairs MATCH ?)');
      params.push(short.map(pairQuery).join(' AND '));
    }
    const rows = this.db.prepare(`SELECT ${COLUMNS} FROM wiki_pages p WHERE ${conditions.join(' AND ')}`).all(...params) as PageRow[];
    return rows.map(toPage);
  }
}
