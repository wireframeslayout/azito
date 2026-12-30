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
let warnings: string[];

beforeEach(() => {
  db = openDatabase(':memory:');
  db.prepare("INSERT INTO projects (id, name) VALUES (1, 'p')").run();
  const sessions = new SqliteSessionRepository(db);
  sessionId = Number(db.prepare(
    "INSERT INTO sessions (number, project_id, server_name, harness, harness_session_id, cwd, permission_mode, title) VALUES (1, 1, 'local', 'claude', 'h', '/w', 'default', 'Talk')",
  ).run().lastInsertRowid);
  requests = new SessionRequests(new SqliteRequestRepository(db), () => 'claude');
  warnings = [];
  source = sessionRequestSource({ requests, sessions, warn: (message) => warnings.push(message), service: { answer: async () => { throw new Error('not used'); } } });
});

afterEach(() => db.close());

function ask(tool: string, input: Record<string, unknown>): string {
  requests.receive({ sessionId, turnId: null, generation: 1, runnerInstance: 1 }, {
    kind: 'request', requestId: `r${source.list().length}`, requestKind: tool === 'AskUserQuestion' ? 'question' : 'permission', tool, input, suggestions: [],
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
    expect(item).toMatchObject({ kind: 'confirm', openFirst: false, irreversible: false, sessionId, title: 'Color', commentable: null });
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

  it.each<[string, string, Record<string, unknown>, string | undefined]>([
    ['a command, as written', 'Bash', { command: 'git push\nrm -r build\u202e', description: 'push' }, 'git push\nrm -r build\u202e'],
    ['the path of a file', 'Edit', { file_path: '/w/a.ts', old_string: 'x', new_string: 'y' }, '/w/a.ts'],
    ['a long command, cut and marked', 'Bash', { command: 'é'.repeat(200) }, `${'é'.repeat(160)}…`],
    ['nothing where the input names neither', 'mcp__x__send', { to: 'someone' }, undefined],
  ])('tells beside the name of the tool %s', (_name, tool, input, subject) => {
    const item = source.read(ask(tool, input))!;
    expect(item.title).toBe(tool);
    expect(item.subject).toBe(subject);
  });

  it('gives the whole request and its conversation as the detail', async () => {
    const id = ask('Bash', { command: 'ls' });
    expect(await source.detail(id)).toMatchObject({
      request: { input: { command: 'ls' }, kind: 'permission' }, session: { id: sessionId, number: 1, title: 'Talk' },
    });
    expect(await source.detail('99')).toBeNull();
  });
});

describe('a request that cannot be read', () => {
  it('offers nothing when its options are not a list, and hides no permission request', () => {
    ask('Bash', { command: 'ls' });
    askOf(question({ options: 'secret-options' }));
    expect(source.list().map((item) => [item.title, item.choices])).toEqual([['Bash', []], ['Color', []]]);
  });

  it.each([
    ['its row', "UPDATE pending_requests SET input = 'secret-broken' WHERE id = ?"],
    ['what it asks', `UPDATE pending_requests SET input = '{"questions":[null]}' WHERE id = ?`],
  ])('is left out alone when %s is broken, and told of once', (_name, breakIt) => {
    const broken = askOf(question());
    ask('Bash', { command: 'ls' });
    db.prepare(breakIt).run(Number(broken));
    expect(source.list().map((item) => item.title)).toEqual(['Bash']);
    expect(source.list()).toHaveLength(1);
    expect(warnings).toEqual([expect.stringMatching(new RegExp(`^\\[waiting-items\\] session request ${broken} cannot be read \\(\\w+Error\\)$`))]);
  });
});
