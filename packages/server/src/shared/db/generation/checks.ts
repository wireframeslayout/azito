import { open } from '../../crypto/SecretBox';
import type { SqliteDatabase } from '../Database';
import { columnsOf, digestTable, listTables, quoteIdentifier, type ContentDigest } from './contentHash';
import { REWRITTEN_BY_CURRENT_GENERATION } from './generations';
import { assertLineage } from './lineage';
import { LINEAGE_RULES } from './lineageRules';

/** What a check of a built copy is given. */
export interface GenerationCheckInput {
  /** The copy, with every migration applied. */
  copy: SqliteDatabase;
  /** Taken from the copy before the current generation's migrations. */
  baseline: Baseline;
  /** Foreign-key violations the source already had (they are not the migrations' doing). */
  sourceViolations: ReadonlySet<string>;
  /** The migrations the source had already been through: this build did not run them. */
  appliedBefore: ReadonlySet<number>;
}

/** One check of a built copy. It throws with the reason; the copy is then not used. */
export interface GenerationCheck {
  name: string;
  run(input: GenerationCheckInput): void;
}

export function foreignKeyViolations(db: SqliteDatabase): Set<string> {
  const rows = db.pragma('foreign_key_check') as Array<{ table: string; rowid: number | null; parent: string; fkid: number }>;
  // Not the parent's name: a migration that renames the parent table would make an old broken reference look new.
  return new Set(rows.map((r) => `${r.table} row ${r.rowid} (reference #${r.fkid})`));
}

/** Every column the repositories `seal()`. */
const SEALED_COLUMNS: ReadonlyArray<readonly [table: string, column: string]> = [
  ['servers', 'agent_token'],
  ['llm_providers', 'api_key'],
  ['project_secrets', 'value'],
  ['project_repositories', 'token'],
  ['storage_settings', 'access_key'],
  ['storage_settings', 'secret_key'],
];

export function sealedValues(db: SqliteDatabase): Array<{ where: string; value: string }> {
  const tables = new Set(listTables(db));
  return SEALED_COLUMNS.flatMap(([table, column]) => {
    if (!tables.has(table) || !columnsOf(db, table).includes(column)) return [];
    const rows = db.prepare(`SELECT ${quoteIdentifier(column)} AS value FROM ${quoteIdentifier(table)} WHERE ${quoteIdentifier(column)} LIKE 'v1.%'`).all();
    return (rows as Array<{ value: string }>).map((r) => ({ where: `${table}.${column}`, value: r.value }));
  });
}

const integrity: GenerationCheck = {
  name: 'integrity_check',
  run({ copy }) {
    const rows = copy.pragma('integrity_check') as Array<{ integrity_check: string }>;
    if (rows.length !== 1 || rows[0].integrity_check !== 'ok') {
      throw new Error(rows.map((r) => r.integrity_check).join('; '));
    }
  },
};

const foreignKeys: GenerationCheck = {
  name: 'foreign_key_check',
  run({ copy, sourceViolations }) {
    const added = [...foreignKeyViolations(copy)].filter((v) => !sourceViolations.has(v));
    if (added.length > 0) throw new Error(`${added.length} broken reference(s), for example ${added.slice(0, 3).join(', ')}`);
  },
};

const sealedColumns: GenerationCheck = {
  name: 'sealed columns',
  run({ copy }) {
    for (const { where, value } of sealedValues(copy)) {
      try {
        open(value);
      } catch {
        throw new Error(`a value of ${where} cannot be decrypted with this master key`);
      }
    }
  },
};

/** What has to survive the current generation's migrations: every row of every existing table, and the id high-water marks. */
export interface Baseline {
  tables: ContentDigest;
  sequences: ReadonlyMap<string, number>;
}

function readSequences(db: SqliteDatabase): Map<string, number> {
  if (!listTables(db).includes('sqlite_sequence')) return new Map();
  const rows = db.prepare('SELECT name, seq FROM sqlite_sequence').all() as Array<{ name: string; seq: number }>;
  return new Map(rows.map((r) => [r.name, r.seq]));
}

/** `_migrations` grows by design and `sqlite_sequence` is compared by its values. */
export function takeBaseline(db: SqliteDatabase): Baseline {
  const tables: ContentDigest = new Map();
  for (const table of listTables(db)) {
    if (table === '_migrations' || table === 'sqlite_sequence' || REWRITTEN_BY_CURRENT_GENERATION.includes(table)) continue;
    const columns = columnsOf(db, table).filter((c) => !REWRITTEN_BY_CURRENT_GENERATION.includes(`${table}.${c}`));
    tables.set(table, digestTable(db, table, columns));
  }
  return { tables, sequences: readSequences(db) };
}

const content: GenerationCheck = {
  name: 'content',
  run({ copy, baseline }) {
    const tables = new Set(listTables(copy));
    for (const [table, before] of baseline.tables) {
      const present = tables.has(table) ? columnsOf(copy, table) : [];
      if (before.columns.some((c) => !present.includes(c))) throw new Error(`${table}: a table or column that held data is gone`);
      const after = digestTable(copy, table, before.columns);
      if (after.rows !== before.rows) throw new Error(`${table}: ${before.rows} rows became ${after.rows}`);
      if (after.hash !== before.hash) throw new Error(`${table}: the content of existing rows changed`);
    }
  },
};

/** An id that was ever used is never issued again: a rebuilt table must keep its high-water mark. */
const sequences: GenerationCheck = {
  name: 'id sequences',
  run({ copy, baseline }) {
    const after = readSequences(copy);
    for (const [table, seq] of baseline.sequences) {
      if ((after.get(table) ?? 0) < seq) throw new Error(`${table}: the next id would reuse one up to ${seq}`);
    }
  },
};

/** What was moved to a new place is there, under the same owner (see `lineageRules.ts`). */
const lineage: GenerationCheck = {
  name: 'lineage',
  run({ copy, appliedBefore }) {
    // Only what this build moved: after a move the old columns stay as they were while the new ones go on changing.
    assertLineage(copy, LINEAGE_RULES.filter((rule) => !appliedBefore.has(rule.migration)));
  },
};

/** The checks every build runs; a release adds its own to this list. */
export const GENERATION_CHECKS: readonly GenerationCheck[] = [integrity, foreignKeys, sealedColumns, content, sequences, lineage];
