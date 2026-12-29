import type Database from 'better-sqlite3';

export const version = 107;
export const description = 'runs: which execution system carries the run out (legacy or steps). Runs that already exist are legacy';

export function up(db: Database.Database): void {
  // `legacy`: the execution system of today (a window and a worker in it). `steps`: the system made next, which runs a phase
  // without a terminal. The engine is fixed when the run is made and is not handed to the next run.
  db.exec("ALTER TABLE runs ADD COLUMN engine TEXT NOT NULL DEFAULT 'legacy' CHECK (engine IN ('legacy', 'steps'))");
}
