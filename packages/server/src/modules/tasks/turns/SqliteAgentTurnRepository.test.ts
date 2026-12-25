import { describe, it, expect, beforeEach } from 'vitest';
import Database from 'better-sqlite3';

import { applyMigrations, type SqliteDatabase } from '../../../shared/db/Database';
import { runOf } from '../testing/runKeyedTaskRepo';

import { SqliteAgentTurnRepository } from './SqliteAgentTurnRepository';

function buildSeededDb(): Database.Database {
  const db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  applyMigrations(db, {});
  return db;
}

function insertProject(db: Database.Database, name: string): number {
  return Number(db.prepare('INSERT INTO projects (name, slug) VALUES (?, ?)').run(name, name).lastInsertRowid);
}

function insertTask(db: Database.Database, projectId: number, title: string): number {
  const taskId = Number(db.prepare('INSERT INTO tasks (project_id, title) VALUES (?, ?)').run(projectId, title).lastInsertRowid);
  // Its one run, numbered as `runOf` names it.
  db.prepare('INSERT INTO runs (id, task_id, number) VALUES (?, ?, 1)').run(taskId, taskId);
  return taskId;
}

function insertUnit(db: Database.Database, name: string): number {
  return Number(db.prepare('INSERT INTO units (name) VALUES (?)').run(name).lastInsertRowid);
}

describe('SqliteAgentTurnRepository', () => {
  let db: Database.Database;
  let repo: SqliteAgentTurnRepository;
  let projectId: number;
  let taskId: number;

  beforeEach(() => {
    db = buildSeededDb();
    repo = new SqliteAgentTurnRepository(db as unknown as SqliteDatabase);
    projectId = insertProject(db, 'proj');
    taskId = insertTask(db, projectId, 'task');
  });

  describe('create / findById', () => {
    it('creates a turn with defaults and reads it back', () => {
      const turn = repo.create({ run: runOf(taskId), kind: 'phase', phase: 'implementing', nonce: 'abc123' });

      expect(turn.id).toBeGreaterThan(0);
      expect(turn.taskId).toBe(taskId);
      expect(turn.unitId).toBeNull();
      expect(turn.kind).toBe('phase');
      expect(turn.phase).toBe('implementing');
      expect(turn.nonce).toBe('abc123');
      expect(turn.status).toBe('running');
      expect(turn.completionSource).toBeNull();
      expect(turn.confidence).toBeNull();
      expect(turn.endedAt).toBeNull();

      const found = repo.findById(turn.id);
      expect(found).toEqual(turn);
    });

    it('persists optional fields when provided', () => {
      const unitId = insertUnit(db, 'unit-a');
      const turn = repo.create({
        run: runOf(taskId),
        unitId,
        kind: 'follow_up',
        phase: null,
        nonce: 'n1',
        serverName: 'local',
        tmuxTarget: 'azito:1.0',
        outputFilePath: '/tmp/out.log',
      });

      expect(turn.unitId).toBe(unitId);
      expect(turn.kind).toBe('follow_up');
      expect(turn.phase).toBeNull();
      expect(turn.serverName).toBe('local');
      expect(turn.tmuxTarget).toBe('azito:1.0');
      expect(turn.outputFilePath).toBe('/tmp/out.log');
    });

    it('returns null for a non-existent id', () => {
      expect(repo.findById(999999)).toBeNull();
    });
  });

  describe('findLatestByRunPhase / findLatestByTask', () => {
    it('returns the most recently created turn for a task+phase', () => {
      repo.create({ run: runOf(taskId), kind: 'phase', phase: 'implementing', nonce: 'n1' });
      const second = repo.create({ run: runOf(taskId), kind: 'phase', phase: 'implementing', nonce: 'n2' });
      repo.create({ run: runOf(taskId), kind: 'phase', phase: 'reviewing', nonce: 'n3' });

      const latest = repo.findLatestByRunPhase(runOf(taskId), 'implementing');
      expect(latest?.id).toBe(second.id);
    });

    it('returns null when no turn matches the task+phase', () => {
      expect(repo.findLatestByRunPhase(runOf(taskId), 'pushing')).toBeNull();
    });

    it('returns the most recently created turn for a task regardless of phase', () => {
      repo.create({ run: runOf(taskId), kind: 'phase', phase: 'implementing', nonce: 'n1' });
      const last = repo.create({ run: runOf(taskId), kind: 'phase', phase: 'reviewing', nonce: 'n2' });

      expect(repo.findLatestByTask(taskId)?.id).toBe(last.id);
    });

    it('returns null when the task has no turns', () => {
      const otherTaskId = insertTask(db, projectId, 'other');
      expect(repo.findLatestByTask(otherTaskId)).toBeNull();
    });
  });

  describe('findRunningByTask', () => {
    it('returns the most recently created running turn for the task', () => {
      repo.create({ run: runOf(taskId), kind: 'phase', phase: 'implementing', nonce: 'n1' });
      const second = repo.create({ run: runOf(taskId), kind: 'phase', phase: 'implementing', nonce: 'n2' });

      expect(repo.findRunningByTask(taskId)?.id).toBe(second.id);
    });

    it('returns null when the task has no turns', () => {
      const otherTaskId = insertTask(db, projectId, 'other');
      expect(repo.findRunningByTask(otherTaskId)).toBeNull();
    });

    it('returns null once the only turn has ended', () => {
      const turn = repo.create({ run: runOf(taskId), kind: 'phase', phase: 'implementing', nonce: 'n1' });
      repo.markEnded(turn.id, { status: 'completed', completionSource: 'azitoctl', confidence: 'explicit' });

      expect(repo.findRunningByTask(taskId)).toBeNull();
    });

    it('ignores superseded turns and returns the still-running one', () => {
      const superseded = repo.create({ run: runOf(taskId), kind: 'phase', phase: 'implementing', nonce: 'n1' });
      const running = repo.create({ run: runOf(taskId), kind: 'phase', phase: 'implementing', nonce: 'n2' });
      repo.markEnded(superseded.id, { status: 'superseded', completionSource: 'abort', confidence: 'inferred' });

      expect(repo.findById(superseded.id)?.status).toBe('superseded');
      expect(repo.findRunningByTask(taskId)?.id).toBe(running.id);
    });
  });

  describe('markEnded', () => {
    it('updates status, completionSource, confidence, and endedAt', () => {
      const turn = repo.create({ run: runOf(taskId), kind: 'phase', phase: 'implementing', nonce: 'n1' });

      repo.markEnded(turn.id, { status: 'completed', completionSource: 'azitoctl', confidence: 'explicit' });

      const updated = repo.findById(turn.id);
      expect(updated?.status).toBe('completed');
      expect(updated?.completionSource).toBe('azitoctl');
      expect(updated?.confidence).toBe('explicit');
      expect(updated?.endedAt).not.toBeNull();
    });

    it('accepts an explicit endedAt timestamp', () => {
      const turn = repo.create({ run: runOf(taskId), kind: 'phase', phase: 'implementing', nonce: 'n1' });

      repo.markEnded(turn.id, {
        status: 'failed',
        completionSource: 'timeout',
        confidence: 'low',
        endedAt: '2026-01-01T00:00:00.000Z',
      });

      const updated = repo.findById(turn.id);
      expect(updated?.endedAt).toBe('2026-01-01T00:00:00.000Z');
      expect(updated?.status).toBe('failed');
    });
  });

  describe('supersedeRunning', () => {
    it('marks all running turns for a task as superseded', () => {
      const a = repo.create({ run: runOf(taskId), kind: 'phase', phase: 'implementing', nonce: 'n1' });
      const b = repo.create({ run: runOf(taskId), kind: 'phase', phase: 'implementing', nonce: 'n2' });

      repo.supersedeRunning(taskId);

      expect(repo.findById(a.id)?.status).toBe('superseded');
      expect(repo.findById(b.id)?.status).toBe('superseded');
    });

    it('supersedes only the turns of the named run when asked to', () => {
      const ofPrevious = repo.create({ run: runOf(taskId), kind: 'phase', phase: 'implementing', nonce: 'n1' });
      db.prepare('INSERT INTO runs (id, task_id, number) VALUES (?, ?, 2)').run(500, taskId);
      const ofCurrent = repo.create({ run: { taskId, runId: 500 }, kind: 'phase', phase: 'implementing', nonce: 'n2' });

      repo.supersedeRunningOfRun(runOf(taskId));

      expect(repo.findById(ofPrevious.id)?.status).toBe('superseded');
      expect(repo.findById(ofCurrent.id)?.status).toBe('running');
      expect(repo.findRunningByRun(500)?.id).toBe(ofCurrent.id);
      expect(repo.findLatestByRunPhase(runOf(taskId), 'implementing')?.id).toBe(ofPrevious.id);
    });

    it('does not affect turns already in a terminal state', () => {
      const a = repo.create({ run: runOf(taskId), kind: 'phase', phase: 'implementing', nonce: 'n1' });
      repo.markEnded(a.id, { status: 'completed', completionSource: 'azitoctl', confidence: 'explicit' });

      repo.supersedeRunning(taskId);

      expect(repo.findById(a.id)?.status).toBe('completed');
    });

    it('does not affect running turns belonging to a different task', () => {
      const otherTaskId = insertTask(db, projectId, 'other');
      const other = repo.create({ run: runOf(otherTaskId), kind: 'phase', phase: 'implementing', nonce: 'n1' });

      repo.supersedeRunning(taskId);

      expect(repo.findById(other.id)?.status).toBe('running');
    });
  });

  describe('appendEvent', () => {
    it('inserts an event row associated with the turn', () => {
      const turn = repo.create({ run: runOf(taskId), kind: 'phase', phase: 'implementing', nonce: 'n1' });

      repo.appendEvent(turn.id, { type: 'progress', payload: '{"a":1}', source: 'http' });

      const rows = db.prepare('SELECT * FROM agent_turn_events WHERE turn_id = ?').all(turn.id) as Array<{
        type: string;
        payload: string;
        source: string;
      }>;
      expect(rows).toHaveLength(1);
      expect(rows[0].type).toBe('progress');
      expect(rows[0].payload).toBe('{"a":1}');
      expect(rows[0].source).toBe('http');
    });

    it('truncates payloads larger than 256KB', () => {
      const turn = repo.create({ run: runOf(taskId), kind: 'phase', phase: 'implementing', nonce: 'n1' });
      const oversized = 'x'.repeat(300 * 1024);

      repo.appendEvent(turn.id, { type: 'progress', payload: oversized, source: 'http' });

      const row = db.prepare('SELECT payload FROM agent_turn_events WHERE turn_id = ?').get(turn.id) as { payload: string };
      expect(Buffer.byteLength(row.payload, 'utf-8')).toBe(256 * 1024);
    });

    it('stores a null payload as null', () => {
      const turn = repo.create({ run: runOf(taskId), kind: 'phase', phase: 'implementing', nonce: 'n1' });

      repo.appendEvent(turn.id, { type: 'duplicate', payload: null, source: 'http' });

      const row = db.prepare('SELECT payload FROM agent_turn_events WHERE turn_id = ?').get(turn.id) as { payload: string | null };
      expect(row.payload).toBeNull();
    });
  });

  describe('findLatestEventByType', () => {
    it('returns the most recent event of the given type for a turn', () => {
      const turn = repo.create({ run: runOf(taskId), kind: 'phase', phase: 'implementing', nonce: 'n1' });
      repo.appendEvent(turn.id, { type: 'complete', payload: '{"output":"first"}', source: 'http' });
      repo.appendEvent(turn.id, { type: 'complete', payload: '{"output":"second"}', source: 'http' });

      const event = repo.findLatestEventByType(turn.id, 'complete');

      expect(event?.payload).toBe('{"output":"second"}');
      expect(event?.turnId).toBe(turn.id);
      expect(event?.type).toBe('complete');
    });

    it('ignores events of other types', () => {
      const turn = repo.create({ run: runOf(taskId), kind: 'phase', phase: 'implementing', nonce: 'n1' });
      repo.appendEvent(turn.id, { type: 'progress', payload: null, source: 'http' });

      expect(repo.findLatestEventByType(turn.id, 'complete')).toBeNull();
    });

    it('returns null when the turn has no events', () => {
      const turn = repo.create({ run: runOf(taskId), kind: 'phase', phase: 'implementing', nonce: 'n1' });

      expect(repo.findLatestEventByType(turn.id, 'complete')).toBeNull();
    });
  });
});
