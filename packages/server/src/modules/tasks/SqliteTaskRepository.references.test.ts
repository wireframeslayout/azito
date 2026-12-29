import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { openDatabase, type SqliteDatabase } from '../../shared/db/Database';
import { SqliteThreadReferenceRepository } from '../threads/references/SqliteThreadReferenceRepository';
import { SqliteTaskRepository } from './SqliteTaskRepository';
import type { Task } from './Task';
import { SqliteTaskTokenRepository } from './tokens/SqliteTaskTokenRepository';

let db: SqliteDatabase;
let repo: SqliteTaskRepository;
let references: SqliteThreadReferenceRepository;

const PR = (number: number): string => `https://github.com/o/r/pull/${number}`;

beforeEach(() => {
  db = openDatabase(':memory:');
  repo = new SqliteTaskRepository(db, new SqliteTaskTokenRepository(db));
  references = new SqliteThreadReferenceRepository(db);
  db.prepare("INSERT INTO projects (id, name, slug) VALUES (1, 'p', 'p')").run();
});

afterEach(() => db.close());

function create(data: Partial<Task> = {}): number {
  return repo.create({ projectId: 1, unitId: null, title: 't', createdByKind: 'operator', ...data } as Task);
}

const refs = (taskId: number): string[] =>
  references.list(taskId).map((r) => `${r.kind} ${'ref' in r.target ? r.target.ref : ''}${r.automatic ? ' auto' : ''}`);

describe('the automatic references follow the task and its runs', () => {
  it('are made at creation, replaced with the issue and removed with it', () => {
    const id = create({ source: 'github', sourceRef: 'o/r#1', prUrl: PR(2) });
    expect(refs(id)).toEqual(['issue o/r#1 auto', 'pull_request o/r#2 auto']);

    repo.update(id, { sourceRef: 'o/r#5' });
    expect(refs(id)).toEqual(['pull_request o/r#2 auto', 'issue o/r#5 auto']);

    repo.update(id, { source: 'local', sourceRef: null });
    expect(refs(id)).toEqual(['pull_request o/r#2 auto']);
  });

  it('keeps a pull request another run still has, through a write to an earlier run', () => {
    const id = create();
    const first = repo.startRun(id, { unitId: null, serverName: null });
    repo.updateRun(first, { prUrl: PR(1), status: 'review' });
    const second = repo.startRun(id, { unitId: null, serverName: null });
    repo.updateRun(second, { prUrl: PR(1) });

    repo.updateRun(first, { prUrl: PR(2) });
    expect(refs(id)).toEqual(['pull_request o/r#1 auto', 'pull_request o/r#2 auto']);

    repo.updateRun(second, { prUrl: PR(3) });
    expect(refs(id)).toEqual(['pull_request o/r#2 auto', 'pull_request o/r#3 auto']);

    repo.updateRun(first, { prUrl: null });
    expect(refs(id)).toEqual(['pull_request o/r#3 auto']);
  });

  it('marks what a person added, and only takes the mark away when the source changes', () => {
    const id = create();
    const run = repo.startRun(id, { unitId: null, serverName: null });
    const added = references.add(id, { kind: 'url', target: { url: PR(1) }, title: 'mine' }, { kind: 'operator' });

    repo.updateRun(run, { prUrl: PR(1) });
    expect(references.list(id)).toEqual([expect.objectContaining({ id: added.reference.id, automatic: true, createdBy: { kind: 'operator', id: null } })]);

    repo.updateRun(run, { prUrl: PR(2) });
    expect(references.list(id)[0]).toMatchObject({ id: added.reference.id, title: 'mine', automatic: false });
    expect(refs(id)).toEqual(['pull_request o/r#1', 'pull_request o/r#2 auto']);
  });

  it('drops the pull request a withdrawn successor was handed', () => {
    const id = create();
    const first = repo.startRun(id, { unitId: null, serverName: null });
    repo.updateRun(first, { prUrl: PR(1), status: 'review' });
    repo.prepareRun(id);
    repo.updateRun(first, { prUrl: PR(2) });
    expect(refs(id)).toEqual(['pull_request o/r#1 auto', 'pull_request o/r#2 auto']);

    repo.continueRun(id);
    expect(refs(id)).toEqual(['pull_request o/r#2 auto']);
  });

  it('drops the pull request of a withdrawn successor whose row stays', () => {
    const id = create();
    const first = repo.startRun(id, { unitId: null, serverName: null });
    repo.updateRun(first, { prUrl: PR(1), status: 'review' });
    const successor = repo.prepareRun(id);
    // Something of its own keeps the row.
    repo.recordSnapshot(successor, { fingerprint: 'f', content: 'c' });
    repo.updateRun(first, { prUrl: PR(2) });

    repo.continueRun(id);

    expect(db.prepare('SELECT end_reason, started_at, pr_url FROM runs WHERE id = ?').get(successor.runId))
      .toEqual({ end_reason: 'withdrawn', started_at: null, pr_url: PR(1) });
    expect(refs(id)).toEqual(['pull_request o/r#2 auto']);
  });

  it('writes neither the source nor the reference when the reference cannot be written', () => {
    const id = create({ source: 'github', sourceRef: 'o/r#1' });
    const run = repo.currentRun(id);
    db.exec("CREATE TRIGGER refuse BEFORE INSERT ON thread_references BEGIN SELECT RAISE(ABORT, 'refused'); END");

    expect(() => repo.update(id, { sourceRef: 'o/r#2' })).toThrow('refused');
    expect(() => repo.updateRun(run, { prUrl: PR(3) })).toThrow('refused');
    expect(() => create({ source: 'github', sourceRef: 'o/r#4' })).toThrow('refused');

    expect(repo.findById(id)).toMatchObject({ sourceRef: 'o/r#1', prUrl: null });
    expect(repo.findAll()).toHaveLength(1);
    expect(refs(id)).toEqual(['issue o/r#1 auto']);
  });

  it('go away with the task and with its project', () => {
    const count = (): unknown => db.prepare('SELECT COUNT(*) AS n FROM thread_references').get();
    const first = create({ source: 'github', sourceRef: 'o/r#1' });
    create({ source: 'github', sourceRef: 'o/r#2' });
    repo.delete(first);
    expect(count()).toEqual({ n: 1 });
    db.prepare('DELETE FROM projects WHERE id = ?').run(1);
    expect(count()).toEqual({ n: 0 });
  });
});
