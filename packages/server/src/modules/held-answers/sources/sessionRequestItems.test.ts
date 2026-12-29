// What the list shows of a request, and what can be answered from it.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { contract } from '@azito/contract';
import { openDatabase, type SqliteDatabase } from '../../../shared/db/Database';
import type { Answer } from '../../sessions/requests/PendingRequest';
import { SessionRequests } from '../../sessions/requests/SessionRequests';
import { SqliteRequestRepository } from '../../sessions/requests/SqliteRequestRepository';
import { SqliteSessionRepository } from '../../sessions/SqliteSessionRepository';
import { sessionRequestSource } from './sessionRequestSource';

const answerSchema = contract['POST /api/sessions/:id/requests/:requestId/answer'].body;

let db: SqliteDatabase;
let requests: SessionRequests;
let source: ReturnType<typeof sessionRequestSource>;
let sessionId: number;

beforeEach(() => {
  db = openDatabase(':memory:');
  db.prepare("INSERT INTO projects (id, name) VALUES (1, 'p')").run();
  const sessions = new SqliteSessionRepository(db);
  sessionId = Number(db.prepare(
    "INSERT INTO sessions (number, project_id, server_name, harness, harness_session_id, cwd, permission_mode, title) VALUES (1, 1, 'local', 'claude', 'h', '/w', 'default', 'Talk')",
  ).run().lastInsertRowid);
  requests = new SessionRequests(new SqliteRequestRepository(db));
  source = sessionRequestSource({ requests, sessions, service: { answer: async () => { throw new Error('not used'); } } });
});

afterEach(() => db.close());

function ask(tool: string, input: Record<string, unknown>): string {
  requests.receive({ sessionId, turnId: null, generation: 1, runnerInstance: 1 }, {
    request_id: `r${source.list().length}`, request: { subtype: 'can_use_tool', tool_name: tool, input },
  });
  return source.list().at(-1)!.itemId;
}

const option = (label: string, extra: object = {}) => ({ label, ...extra });
const question = (extra: object = {}) => ({ question: 'Which color?', header: 'Color', options: [option('Blue'), option('Red')], ...extra });
const askOf = (...questions: object[]) => ask('AskUserQuestion', { questions });

describe('a request as an item', () => {
  it('offers the options of a single question with one choice, each as an answer the check takes', () => {
    const id = askOf(question());
    const item = source.read(id)!;
    expect(item).toMatchObject({ kind: 'confirm', openFirst: false, irreversible: false, sessionId, title: 'Color' });
    expect(item.choices.map((choice) => [choice.label, choice.recommended])).toEqual([['Blue', false], ['Red', false]]);
    for (const choice of item.choices) {
      expect(() => source.check(id, answerSchema.parse(choice.answer) as Answer)).not.toThrow();
    }
  });

  it.each<[string, () => string]>([
    ['there are several questions', () => askOf(question(), question({ question: 'And?' }))],
    ['several choices are taken', () => askOf(question({ multiSelect: true }))],
    ['a choice has a preview', () => askOf(question({ options: [option('A', { preview: 'x' }), option('B')] }))],
  ])('offers nothing when %s', (_name, make) => {
    expect(source.read(make())).toMatchObject({ choices: [], openFirst: false });
  });

  it('has a permission request opened first and offers nothing', () => {
    expect(source.read(ask('Bash', { command: 'ls' }))).toMatchObject({ openFirst: true, irreversible: true, choices: [] });
  });

  it('gives the whole request and its conversation as the detail', async () => {
    const id = ask('Bash', { command: 'ls' });
    expect(await source.detail(id)).toMatchObject({
      request: { input: { command: 'ls' }, kind: 'permission' }, session: { id: sessionId, number: 1, title: 'Talk' },
    });
    expect(await source.detail('99')).toBeNull();
  });
});
