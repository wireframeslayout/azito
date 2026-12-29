import type { Database } from 'better-sqlite3';
import { SqliteWikiIndexRepository } from './SqliteWikiIndexRepository';
import { SqliteWikiRepository } from './SqliteWikiRepository';
import { WikiChangeService } from './WikiChangeService';
import type { WikiFiles } from './WikiFiles';
import { WikiGit, type RunGitCommand } from './WikiGit';
import { WikiJournal } from './WikiJournal';
import { WikiPageService } from './WikiPageService';
import { WikiQueryService } from './WikiQueryService';
import { WikiRepositoryState } from './WikiRepositoryState';
import { WikiScopes } from './wikiScope';
import type { WikiProjectDirectory, WikiStatus } from './wikiTypes';

export interface WikiModuleDeps {
  db: Database;
  /** Rooted at `<data dir>/wiki`. */
  files: WikiFiles;
  run: RunGitCommand;
  platform: NodeJS.Platform;
  /** The hub's environment; git gets only what it needs of it. */
  env: Record<string, string | undefined>;
  projects: WikiProjectDirectory;
  log: { warn(message: string): void };
  /** Told after anything that may have added, decided or moved a proposal; must not throw. */
  changed(): void;
}

export interface WikiModule {
  /** Opens the wiki and settles what a previous run left unfinished. Never throws. */
  init(): Promise<WikiStatus>;
  /** Waits for what is being written and refuses anything new. The database stays the caller's to close. */
  close(): Promise<void>;
  queries: WikiQueryService;
  changes: WikiChangeService;
  pages: WikiPageService;
}

export function createWikiModule(deps: WikiModuleDeps): WikiModule {
  const store = new SqliteWikiRepository(deps.db);
  const index = new SqliteWikiIndexRepository(deps.db);
  const scopes = new WikiScopes(deps.projects);
  const git = new WikiGit({ root: deps.files.root, run: deps.run, platform: deps.platform, env: deps.env, log: deps.log });
  const journal = new WikiJournal(store, index, deps.files, git, deps.log);
  const state = new WikiRepositoryState({ git, files: deps.files, journal, store, index, scopes, log: deps.log, changed: deps.changed });
  return {
    init: () => state.status(),
    close: () => state.close(),
    queries: new WikiQueryService(state, store, index, scopes, deps.log),
    changes: new WikiChangeService(state, store, index, journal, scopes),
    pages: new WikiPageService(state, store, journal, scopes),
  };
}
