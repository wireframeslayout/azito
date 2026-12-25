import type Database from 'better-sqlite3';

export const version = 94;
export const description = 'Add the wiki: page index, full-text index, proposals, operations and settings';

export function up(db: Database.Database): void {
  // An index of the page files (rebuilt from them at every start). `folder` is `global` or the project's folder name.
  db.exec(`
    CREATE TABLE wiki_pages (
      id INTEGER PRIMARY KEY,
      folder TEXT NOT NULL,
      page_id TEXT NOT NULL,
      title TEXT NOT NULL,
      kind TEXT NOT NULL,
      source TEXT NOT NULL,
      reviewed_on TEXT,
      locked INTEGER NOT NULL,
      auto_updated INTEGER NOT NULL,
      version TEXT NOT NULL,
      body TEXT NOT NULL,
      UNIQUE (folder, page_id)
    )
  `);
  db.exec(`CREATE VIRTUAL TABLE wiki_fts USING fts5(title, body, tokenize = 'trigram')`);
  // Pairs of characters, for terms too short for trigrams (see shortTerms.ts).
  db.exec(`CREATE VIRTUAL TABLE wiki_pairs USING fts5(pairs, content = '', contentless_delete = 1, detail = none)`);
  // The trigrams of that index, to pick the telling ones of a query.
  db.exec(`CREATE VIRTUAL TABLE wiki_vocab USING fts5vocab(wiki_fts, 'row')`);
  db.exec(`
    CREATE TABLE wiki_proposals (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      folder TEXT NOT NULL,
      page_id TEXT NOT NULL,
      base_content TEXT,
      content TEXT NOT NULL,
      provenance_by TEXT NOT NULL,
      provenance_source TEXT NOT NULL,
      provenance_source_version TEXT,
      session_id TEXT,
      external INTEGER NOT NULL,
      manual_reasons TEXT NOT NULL,
      conflict TEXT NOT NULL CHECK (conflict IN ('none', 'yes', 'unknown')),
      secret_findings TEXT NOT NULL,
      revision INTEGER NOT NULL DEFAULT 1,
      status TEXT NOT NULL CHECK (status IN ('pending', 'applied', 'rejected', 'stale', 'failed')),
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      decided_at TEXT
    )
  `);
  db.exec(`CREATE INDEX idx_wiki_proposals_page ON wiki_proposals (folder, page_id, status)`);
  // One row per change of a page file. Its key is written at the end of the commit message, which ties the two together.
  db.exec(`
    CREATE TABLE wiki_operations (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      op_key TEXT NOT NULL UNIQUE,
      folder TEXT NOT NULL,
      page_id TEXT NOT NULL,
      kind TEXT NOT NULL CHECK (kind IN ('apply', 'revert', 'review')),
      proposal_id INTEGER REFERENCES wiki_proposals(id),
      target_operation_id INTEGER REFERENCES wiki_operations(id),
      auto INTEGER NOT NULL,
      before_content TEXT,
      after_content TEXT,
      committed_before TEXT,
      status TEXT NOT NULL CHECK (status IN ('started', 'cancelling', 'done', 'failed', 'conflict')),
      -- What a person has seen once this change is in (null = unchanged), and whether it stops or allows automatic updates.
      seen_after TEXT,
      auto_apply TEXT CHECK (auto_apply IN ('block', 'allow')),
      commit_sha TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      reviewed_at TEXT,
      reverted_at TEXT
    )
  `);
  db.exec(`CREATE INDEX idx_wiki_operations_page ON wiki_operations (folder, page_id, status)`);
  // Per page: the content a person last saw (the automatic limits count from it) and whether a refusal stopped automatic updates.
  db.exec(`
    CREATE TABLE wiki_page_state (
      folder TEXT NOT NULL,
      page_id TEXT NOT NULL,
      seen_content TEXT,
      seen_commit TEXT,
      auto_blocked INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (folder, page_id)
    )
  `);
  db.exec(`
    CREATE TABLE wiki_settings (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      auto_apply_enabled INTEGER NOT NULL,
      auto_apply_max_lines INTEGER NOT NULL
    )
  `);
  db.prepare('INSERT INTO wiki_settings (id, auto_apply_enabled, auto_apply_max_lines) VALUES (1, 1, 10)').run();
}
