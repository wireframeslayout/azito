import Database from 'better-sqlite3';
import { describe, expect, it } from 'vitest';
import * as m110 from './110_run_steps';
import * as m113 from './113_run_step_message';

describe('113_run_step_message', () => {
  it('adds the message of a step to the rows of steps', () => {
    const db = new Database(':memory:');
    m110.up(db);
    m113.up(db);
    const columns = db.prepare("SELECT name FROM pragma_table_info('run_steps')").all() as Array<{ name: string }>;
    expect(columns.map((column) => column.name)).toContain('command_text');
    db.close();
  });
});
