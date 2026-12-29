import Database from 'better-sqlite3';
import { afterEach, describe, expect, it } from 'vitest';
import { applyMigrations, type SqliteDatabase } from '../../../shared/db/Database';
import { ThreadError } from '../Thread';
import { SqliteThreadNoteRepository } from './SqliteThreadNoteRepository';
import { ThreadNoteError } from './ThreadNote';

const opened: Database.Database[] = [];
afterEach(() => { while (opened.length) opened.pop()!.close(); });

function setup(): { db: SqliteDatabase; notes: SqliteThreadNoteRepository } {
  const db = new Database(':memory:');
  opened.push(db);
  db.pragma('foreign_keys = ON');
  applyMigrations(db, {});
  db.prepare("INSERT INTO projects (id, name, slug) VALUES (1, 'p', 'p')").run();
  db.prepare("INSERT INTO tasks (id, project_id, title) VALUES (1, 1, 'thread'), (2, NULL, 'loose')").run();
  return { db: db as SqliteDatabase, notes: new SqliteThreadNoteRepository(db as SqliteDatabase) };
}

const operator = { kind: 'operator' } as const;

describe('SqliteThreadNoteRepository', () => {
  it('returns an empty version zero note for an existing thread, including a thread without a project', () => {
    const { notes } = setup();
    expect(notes.find(2)).toEqual({ threadId: 2, body: '', version: 0, updatedBy: null, updatedAt: null });
  });

  it('preserves exact text and appends versions while retaining only the latest 20', () => {
    const { notes } = setup();
    const exact = '🙂\r\n  tail  \u0000';
    const first = notes.write(1, { body: exact, baseVersion: 0 }, operator);
    expect(first).toMatchObject({ body: exact, version: 1, updatedBy: operator });
    expect(notes.find(1).body).toBe(exact);
    expect(notes.findVersion(1, 1).body).toBe(exact);
    for (let version = 2; version <= 22; version += 1) notes.write(1, { body: `v${version}`, baseVersion: version - 1 }, operator);
    expect(notes.listVersions(1).map((entry) => entry.version)).toEqual(Array.from({ length: 20 }, (_, index) => 22 - index));
    expect(() => notes.findVersion(1, 1)).toThrow(ThreadNoteError);
  });

  it('keeps the last version a person wrote beyond the latest 20', () => {
    const { notes } = setup();
    notes.write(1, { body: 'older by a person', baseVersion: 0 }, operator);
    notes.write(1, { body: 'last by a person', baseVersion: 1 }, operator);
    for (let version = 3; version <= 30; version += 1) notes.write(1, { body: `v${version}`, baseVersion: version - 1 }, { kind: 'session', sessionId: 1 });
    expect(notes.listVersions(1).map((entry) => entry.version)).toEqual([...Array.from({ length: 20 }, (_, index) => 30 - index), 2]);
    expect(notes.findVersion(1, 2).body).toBe('last by a person');
  });

  it('does not advance for the same body, even with a stale version, and refuses other stale writes with the current note', () => {
    const { notes } = setup();
    notes.write(1, { body: 'A', baseVersion: 0 }, operator);
    expect(notes.write(1, { body: 'A', baseVersion: 0 }, operator).version).toBe(1);
    notes.write(1, { body: 'B', baseVersion: 1 }, operator);
    notes.write(1, { body: 'A', baseVersion: 2 }, operator);
    expect(() => notes.write(1, { body: 'stale', baseVersion: 1 }, operator)).toThrow(expect.objectContaining({
      code: 'note_changed', note: expect.objectContaining({ body: 'A', version: 3 }),
    }));
  });

  it('supports clearing the body and keeps the version monotonic', () => {
    const { notes } = setup();
    notes.write(1, { body: 'filled', baseVersion: 0 }, operator);
    expect(notes.write(1, { body: '', baseVersion: 1 }, operator)).toMatchObject({ body: '', version: 2 });
  });

  it('round-trips a session writer by sessionId', () => {
    const { notes } = setup();
    const written = notes.write(1, { body: 'from conversation', baseVersion: 0 }, { kind: 'session', sessionId: 42 });
    expect(written.updatedBy).toEqual({ kind: 'session', sessionId: 42 });
    expect(notes.find(1).updatedBy).toEqual({ kind: 'session', sessionId: 42 });
    expect(notes.findVersion(1, 1).updatedBy).toEqual({ kind: 'session', sessionId: 42 });
    expect(notes.listVersions(1)[0]).toMatchObject({ version: 1, updatedBy: { kind: 'session', sessionId: 42 } });
  });

  it('rejects archived or missing threads without writing', () => {
    const { db, notes } = setup();
    db.prepare("UPDATE tasks SET archived_at = '2026-01-01' WHERE id = 1").run();
    expect(() => notes.write(1, { body: 'blocked', baseVersion: 0 }, operator)).toThrow(expect.objectContaining({ code: 'thread_archived' }));
    expect(() => notes.find(999)).toThrow(expect.objectContaining({ code: 'thread_not_found' }));
    expect(() => notes.write(999, { body: 'missing', baseVersion: 0 }, operator)).toThrow(ThreadError);
    expect(notes.find(1).version).toBe(0);
  });

  it('rolls back current and history together if a history insert fails', () => {
    const { db, notes } = setup();
    db.exec(`CREATE TRIGGER reject_note_history BEFORE INSERT ON thread_note_versions BEGIN SELECT RAISE(ABORT, 'history unavailable'); END`);
    expect(() => notes.write(1, { body: 'body', baseVersion: 0 }, operator)).toThrow();
    expect(notes.find(1).version).toBe(0);
    expect(notes.listVersions(1)).toEqual([]);
  });
});
