// A band of row numbers only narrows what a search reads. Were a row ever to stand in another folder's band, it still must
// not be shown to that folder's readers.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { openDatabase, type SqliteDatabase } from '../../shared/db/Database';
import type { PageContent } from './wikiTypes';
import { pairTokens } from './shortTerms';
import { SqliteWikiIndexRepository } from './SqliteWikiIndexRepository';

const BAND = 2 ** 32;
let db: SqliteDatabase;
let index: SqliteWikiIndexRepository;
beforeEach(() => {
  db = openDatabase(':memory:');
  index = new SqliteWikiIndexRepository(db);
});
afterEach(() => { db.close(); });

const page = (body: string): PageContent => ({ title: 'T', kind: 'fact', source: 's', reviewedOn: null, locked: false, autoUpdated: false, body });
/** Gives a page (its body told) other rows, as if it had been numbered `id`. */
function move(pageId: string, body: string, id: number): void {
  const from = db.prepare('SELECT id FROM wiki_pages WHERE page_id = ?').pluck().get(pageId) as number;
  db.prepare('UPDATE wiki_pages SET id = CAST(? AS INTEGER) WHERE id = ?').run(id, from);
  for (const table of ['wiki_fts', 'wiki_pairs']) db.prepare(`DELETE FROM ${table} WHERE rowid = ?`).run(from);
  db.prepare('INSERT INTO wiki_fts (rowid, title, body) VALUES (CAST(? AS INTEGER), ?, ?)').run(id, 't', body);
  db.prepare('INSERT INTO wiki_pairs (rowid, pairs) VALUES (CAST(? AS INTEGER), ?)').run(id, pairTokens(['t', body]));
}

describe('a page standing in the band of another folder', () => {
  it('is not found there, by words or by a sentence', () => {
    index.upsert('a', 'a1', page('deploy 手順'));
    index.upsert('b', 'b1', page('deploy 手順'));
    move('a1', 'deploy 手順', 2 * BAND + 5);
    for (const term of ['deploy', '手順']) {
      expect(index.search(['b'], [term]).map((p) => p.pageId)).toEqual(['b1']);
      expect(index.candidates(['b'], [term]).map((c) => c.page.pageId)).toEqual(['b1']);
    }
  });

  it('never gets there: a full band refuses the next page before anything is removed', () => {
    index.upsert('a', 'a1', page('one'));
    move('a1', 'one', 2 * BAND - 1);
    expect(() => index.upsert('a', 'a1', page('two'))).toThrow(/out of row numbers/);
    expect(index.search(['a'], ['one']).map((p) => p.pageId)).toEqual(['a1']);
  });
});
