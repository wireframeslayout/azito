import type Database from 'better-sqlite3';

export const version = 118;
export const description = "Thread references, filled from each task's issue and each run's pull request";

// A copy of the rules in modules/threads/references/referenceTarget.ts as of this migration: the application code changes
// later, what a migration writes must not.

interface Row {
  kind: 'issue' | 'pull_request';
  target: Record<string, string | null>;
  key: string;
}

const FORGE_PATH = /^\/([^/]+(?:\/[^/]+)+?)\/(?:-\/)?(issues|pull|merge_requests)\/(\d+)\/?$/;
const ISSUE_REF = /^([\w.-]+(?:\/[\w.-]+)+)#([1-9]\d*)$/;

function hasCredentials(text: string): boolean {
  const trimmed = text.trim();
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) || !URL.canParse(trimmed)) return false;
  const url = new URL(trimmed);
  return url.password !== '' || ((url.protocol === 'http:' || url.protocol === 'https:') && url.username !== '');
}

function withoutCredentials(text: string): string {
  const url = new URL(text.trim());
  url.username = '';
  url.password = '';
  url.search = '';
  url.hash = '';
  return url.toString();
}

function forgeRow(text: string): Row | null {
  if (!URL.canParse(text) || hasCredentials(text)) return null;
  const url = new URL(text);
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
  const match = FORGE_PATH.exec(url.pathname);
  if (!match) return null;
  const [, repo, type, digits] = match;
  const number = Number(digits);
  if (!Number.isSafeInteger(number) || number === 0) return null;
  const ref = `${repo}#${number}`;
  const key = `${url.host}/${ref}`.toLowerCase();
  if (type !== 'issues') return { kind: 'pull_request', target: { url: url.href, ref }, key };
  const provider = url.host === 'github.com' ? 'github' : url.host === 'gitlab.com' ? 'gitlab' : null;
  return { kind: 'issue', target: { url: url.href, provider, ref }, key };
}

function rawRef(text: string): { ref: string; key: string } {
  const ref = hasCredentials(text) ? withoutCredentials(text) : text;
  return { ref, key: `raw:${ref}` };
}

export function issueRow(source: string, sourceRef: string): Row {
  const fromUrl = forgeRow(sourceRef);
  if (fromUrl?.kind === 'issue') return fromUrl;
  const match = ISSUE_REF.exec(sourceRef);
  if (match && source === 'gitlab') {
    return { kind: 'issue', target: { url: null, provider: source, ref: sourceRef }, key: `gitlab:${sourceRef}`.toLowerCase() };
  }
  if (match && source === 'github') {
    const url = `https://github.com/${match[1]}/issues/${match[2]}`;
    return { kind: 'issue', target: { url, provider: source, ref: sourceRef }, key: `github.com/${sourceRef}`.toLowerCase() };
  }
  const { ref, key } = rawRef(sourceRef);
  return { kind: 'issue', target: { url: null, provider: null, ref }, key };
}

export function pullRequestRow(prUrl: string): Row {
  const fromUrl = forgeRow(prUrl);
  if (fromUrl?.kind === 'pull_request') return fromUrl;
  const { ref, key } = rawRef(prUrl);
  return { kind: 'pull_request', target: { url: null, ref }, key };
}

export function up(db: Database.Database): void {
  db.exec(`
    CREATE TABLE thread_references (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      thread_id INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
      kind TEXT NOT NULL,
      target TEXT NOT NULL,
      target_key TEXT NOT NULL,
      title TEXT NOT NULL DEFAULT '',
      automatic INTEGER NOT NULL CHECK (automatic IN (0, 1)),
      created_by_kind TEXT NOT NULL CHECK (created_by_kind IN ('operator', 'session', 'system')),
      created_by_id INTEGER,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE (thread_id, kind, target_key)
    )
  `);
  // The first row of the same target wins: runs are read oldest first.
  const insert = db.prepare(`
    INSERT INTO thread_references (thread_id, kind, target, target_key, automatic, created_by_kind, created_at)
    VALUES (?, ?, ?, ?, 1, 'system', ?)
    ON CONFLICT (thread_id, kind, target_key) DO NOTHING
  `);
  const write = (threadId: number, row: Row, createdAt: string): void => {
    insert.run(threadId, row.kind, JSON.stringify(row.target), row.key, createdAt);
  };
  const tasks = db.prepare("SELECT id, source, source_ref, created_at FROM tasks WHERE source_ref != '' ORDER BY id").all() as
    { id: number; source: string; source_ref: string; created_at: string }[];
  for (const task of tasks) write(task.id, issueRow(task.source, task.source_ref), task.created_at);
  const runs = db.prepare("SELECT task_id, pr_url, created_at FROM runs WHERE pr_url != '' ORDER BY task_id, number").all() as
    { task_id: number; pr_url: string; created_at: string }[];
  for (const run of runs) write(run.task_id, pullRequestRow(run.pr_url), run.created_at);
}
