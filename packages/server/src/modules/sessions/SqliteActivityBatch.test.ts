import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { openDatabase, type SqliteDatabase } from '../../shared/db/Database';
import { SqliteTurnRepository } from './SqliteTurnRepository';
import { SqliteRequestRepository } from './requests/SqliteRequestRepository';

let db: SqliteDatabase;

beforeEach(() => { db = openDatabase(':memory:'); });
afterEach(() => db.close());

const sessionIds = () => Array.from({ length: 32_768 }, (_, index) => index + 1);

describe('batched session activity queries', () => {
  it('loads turn activity for more than SQLite’s usual bind parameter limit', () => {
    const ids = sessionIds();
    expect(new SqliteTurnRepository(db).activitySignals(ids).size).toBe(ids.length);
  });

  it('loads pending requests for more than SQLite’s usual bind parameter limit', () => {
    expect(new SqliteRequestRepository(db).waitingForUserOf(sessionIds())).toEqual(new Set());
  });
});
