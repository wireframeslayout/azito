import type { SqliteDatabase } from '../../shared/db/Database';

export interface ThreadName {
  id: number;
  title: string;
  parent: { id: number; title: string } | null;
  archived: boolean;
}

export interface ProjectName {
  id: number;
  name: string;
}

export interface WaitingNames {
  threads: Map<number, ThreadName>;
  projects: Map<number, ProjectName>;
}

interface NameRow {
  kind: 'thread' | 'project';
  id: number;
  name: string;
  parent_id: number | null;
  parent_title: string | null;
  archived: number;
}

export class SqliteWaitingNamesRepository {
  constructor(private readonly db: SqliteDatabase) {}

  /** What the items are called, in one query however many there are. */
  namesOf(threadIds: number[], projectIds: number[]): WaitingNames {
    const rows = this.db.prepare(`
      SELECT 'thread' AS kind, t.id, t.title AS name, p.id AS parent_id, p.title AS parent_title, t.archived_at IS NOT NULL AS archived
      FROM tasks t LEFT JOIN tasks p ON p.id = t.parent_id WHERE t.id IN (SELECT value FROM json_each(@threads))
      UNION ALL
      SELECT 'project', id, name, NULL, NULL, 0 FROM projects WHERE id IN (SELECT value FROM json_each(@projects))
    `).all({ threads: JSON.stringify(threadIds), projects: JSON.stringify(projectIds) }) as NameRow[];
    const names: WaitingNames = { threads: new Map(), projects: new Map() };
    for (const row of rows) {
      if (row.kind === 'project') {
        names.projects.set(row.id, { id: row.id, name: row.name });
        continue;
      }
      const parent = row.parent_id === null ? null : { id: row.parent_id, title: row.parent_title! };
      names.threads.set(row.id, { id: row.id, title: row.name, parent, archived: row.archived === 1 });
    }
    return names;
  }
}
