// The search index of the page files (FTS5 trigram). Words of fewer than three characters cannot use trigrams: LIKE.
import type { Database } from 'better-sqlite3';
import { versionOf } from './pageFormat';
import { normalizeText } from './textNormalize';
import type { PageContent, WikiPageKind } from './wikiTypes';

export interface IndexedPage extends PageContent {
  folder: string;
  pageId: string;
  version: string;
}

interface PageRow {
  folder: string;
  page_id: string;
  title: string;
  kind: WikiPageKind;
  source: string;
  reviewed_on: string | null;
  locked: number;
  auto_updated: number;
  version: string;
  body: string;
}

function toPage(row: PageRow): IndexedPage {
  return {
    folder: row.folder, pageId: row.page_id, title: row.title, kind: row.kind, source: row.source,
    reviewedOn: row.reviewed_on, locked: row.locked === 1, autoUpdated: row.auto_updated === 1,
    version: row.version, body: row.body,
  };
}

const inList = (values: string[]): string => values.map(() => '?').join(', ');

export class SqliteWikiIndexRepository {
  constructor(private readonly db: Database) {}

  upsert(folder: string, pageId: string, page: PageContent): void {
    this.remove(folder, pageId);
    const { lastInsertRowid } = this.db.prepare(
      `INSERT INTO wiki_pages (folder, page_id, title, kind, source, reviewed_on, locked, auto_updated, version, body)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(folder, pageId, page.title, page.kind, page.source, page.reviewedOn, Number(page.locked), Number(page.autoUpdated), versionOf(page), page.body);
    this.db.prepare('INSERT INTO wiki_fts (rowid, title, body) VALUES (?, ?, ?)')
      .run(lastInsertRowid, normalizeText(page.title), normalizeText(page.body));
  }

  remove(folder: string, pageId: string): void {
    this.db.prepare('DELETE FROM wiki_fts WHERE rowid IN (SELECT id FROM wiki_pages WHERE folder = ? AND page_id = ?)').run(folder, pageId);
    this.db.prepare('DELETE FROM wiki_pages WHERE folder = ? AND page_id = ?').run(folder, pageId);
  }

  replaceAll(pages: Array<{ folder: string; pageId: string; page: PageContent }>): void {
    this.db.transaction(() => {
      this.db.exec('DELETE FROM wiki_fts WHERE 1; DELETE FROM wiki_pages WHERE 1;');
      for (const { folder, pageId, page } of pages) this.upsert(folder, pageId, page);
    })();
  }

  list(folders: string[]): IndexedPage[] {
    const rows = this.db.prepare(`SELECT * FROM wiki_pages WHERE folder IN (${inList(folders)}) ORDER BY title, page_id`)
      .all(...folders) as PageRow[];
    return rows.map(toPage);
  }

  /** The pages that hold every term (already normalized) in their title or body. */
  search(folders: string[], terms: string[]): IndexedPage[] {
    const long = terms.filter((t) => [...t].length >= 3);
    const short = terms.filter((t) => [...t].length < 3);
    const conditions = [`p.folder IN (${inList(folders)})`];
    const params: string[] = [...folders];
    if (long.length > 0) {
      conditions.push('wiki_fts MATCH ?');
      params.push(long.map((t) => `"${t.replace(/"/g, '""')}"`).join(' AND '));
    }
    for (const term of short) {
      conditions.push(`(wiki_fts.title LIKE ? ESCAPE '\\' OR wiki_fts.body LIKE ? ESCAPE '\\')`);
      const pattern = `%${term.replace(/[\\%_]/g, '\\$&')}%`;
      params.push(pattern, pattern);
    }
    const rows = this.db.prepare(
      `SELECT p.* FROM wiki_fts JOIN wiki_pages p ON p.id = wiki_fts.rowid WHERE ${conditions.join(' AND ')}`,
    ).all(...params) as PageRow[];
    return rows.map(toPage);
  }
}
