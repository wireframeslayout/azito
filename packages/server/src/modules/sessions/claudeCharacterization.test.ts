// What the runner and the hub make of one recorded run of the fake claude (`testing/claudeConversation.fixture.jsonl`: the
// messages, answers and lines in the order they happened). The expected values were written by the code from before the
// common side was separated from Claude Code's lines; they are not to change with a change of structure.
import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { openDatabase, type SqliteDatabase } from '../../shared/db/Database';
import { claudeReader } from '../../shared/sessionRunner/harness/claudeEvents';
import { harnessReader } from '../../shared/sessionRunner/harness/harnessReaders';
import { ScheduleTracker } from '../../shared/sessionRunner/scheduleTracker';
import type { OutputRecord, RunnerCommand } from '../../shared/sessionRunner/protocol';
import type { ClaudeProcess } from '../../runner/ClaudeProcess';
import { CommandLedger } from '../../runner/CommandLedger';
import { Conversation } from '../../runner/Conversation';
import { claudeDriverOf } from '../../runner/harness/claudeDriver';
import { OutputLog } from '../../runner/OutputLog';
import { applyRunnerRecord } from './applyRunnerRecord';
import type { SessionCommand } from './Session';
import type { Answer } from './requests/PendingRequest';
import { SessionRequests } from './requests/SessionRequests';
import { SqliteRequestRepository } from './requests/SqliteRequestRepository';
import { SqliteSessionRepository } from './SqliteSessionRepository';
import { SqliteTurnRepository } from './SqliteTurnRepository';

interface Step {
  at: number;
  t: 'command' | 'line' | 'respond' | 'title' | 'mode' | 'drain' | 'exit';
  command?: RunnerCommand;
  writeFails?: boolean;
  data?: Record<string, unknown>;
  requestId?: string;
  answer?: Answer;
  text?: string;
  id?: string;
  mode?: string;
  on?: boolean;
  exit?: { code: number | null; signal: string | null; stderrTail: string };
}

const fixture = fs.readFileSync(path.join(__dirname, 'testing/claudeConversation.fixture.jsonl'), 'utf8')
  .split('\n').filter(Boolean).map((line) => JSON.parse(line) as Step);

let dir: string;
let db: SqliteDatabase;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'azito-characterization-'));
  db = openDatabase(':memory:');
  vi.useFakeTimers({ toFake: ['Date'] });
});

afterEach(() => {
  vi.useRealTimers();
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

/** How the two sides are put together. What this gives is all that may follow a change of structure. */
function subjects() {
  const written: Record<string, unknown>[] = [];
  let failWrites = false;
  const claude = {
    takesInput: true,
    alive: true,
    closed: Promise.resolve(),
    write: async (line: Record<string, unknown>) => {
      if (failWrites) throw new Error('write EPIPE');
      written.push(line);
    },
  } as unknown as ClaudeProcess;
  const tracker = new ScheduleTracker({ conversationId: 'conv-1', schedules: [], unknown: false, unconfirmed: [] });
  const conversation = new Conversation(new CommandLedger(path.join(dir, 'ledger')), new OutputLog(path.join(dir, 'output'), 1 << 24, claudeReader), claudeReader, { tracker, save: () => {} });
  conversation.attach(claudeDriverOf(claude));
  db.prepare("INSERT INTO projects (id, name) VALUES (1, 'p')").run();
  const stores = { sessions: new SqliteSessionRepository(db), turns: new SqliteTurnRepository(db), requests: new SessionRequests(new SqliteRequestRepository(db), () => 'claude'), readerOf: harnessReader };
  return { conversation, stores, written, failWrites: (on: boolean) => { failWrites = on; } };
}

/** Times the database writes are of this machine's clock. */
const table = (name: string): unknown[] => db.prepare(`SELECT * FROM ${name} ORDER BY rowid`).all().map((row) => Object.fromEntries(
  Object.entries(row as Record<string, unknown>).map(([key, value]) => [key, key.endsWith('_at') && value !== null ? 'set' : value]),
));

describe('a recorded conversation of claude', () => {
  it('is made of the same records, writes and rows', async () => {
    const { conversation, stores, written, failWrites } = subjects();
    const id = stores.sessions.create({
      projectId: 1, serverName: 'local', taskId: null, harness: 'claude', harnessSessionId: 'conv-1', cwd: '/project', configDir: null,
      model: null, effort: null, permissionMode: 'bypassPermissions',
    }).id;
    db.prepare("UPDATE sessions SET title = 'hi', title_source = 'first_message' WHERE id = ?").run(id);

    const records: OutputRecord[] = [];
    const partials: unknown[] = [];
    let work: unknown = null;
    conversation.listen({ record: (r) => records.push(r), partial: (p) => partials.push(p), work: (w) => { work = w; } });

    const trace: unknown[] = [];
    let applied = 0;
    // What stays the same from the step before is not written again.
    const last = new Map<string, string>();
    const onChange = (key: string, value: unknown): Record<string, unknown> => {
      const json = JSON.stringify(value);
      if (last.get(key) === json) return {};
      last.set(key, json);
      return { [key]: value };
    };
    for (const [index, step] of fixture.entries()) {
      vi.setSystemTime(step.at);
      const before = { written: written.length, partials: partials.length };
      const result: Record<string, unknown> = { step: index, t: step.t };
      work = null;
      if (step.t === 'line') conversation.onLine(step.data!);
      else if (step.t === 'exit') conversation.onExit({ ...step.exit!, instance: 1 });
      else if (step.t === 'title') conversation.title(step.requestId!, step.text!);
      else if (step.t === 'drain') conversation.drain(step.on!);
      else if (step.t === 'mode') void conversation.setPermissionMode(step.id!, step.mode!).then((refused) => trace.push({ mode: step.id, refused }));
      else if (step.t === 'command') {
        const command = step.command!;
        stores.turns.record({
          id: command.id, sessionId: id, generation: 1, kind: command.kind as SessionCommand['kind'], body: command.kind === 'user' ? command.text : null,
          targetCommandId: command.kind === 'interrupt' ? command.target : null,
        });
        failWrites(step.writeFails === true);
        result.receipt = await conversation.take(command);
        failWrites(false);
      } else {
        const row = stores.requests.list(id).find((r) => r.state === 'open')!;
        stores.requests.answer(id, row.id, step.answer!, null);
        for (const { requestId, response } of stores.requests.unsent(id)) await conversation.respond(requestId, response);
      }
      // What is written without being waited for (a title, a refusal) has been by now.
      await new Promise((resolve) => setImmediate(resolve));

      const changed: boolean[] = [];
      while (applied < records.length) changed.push(applyRunnerRecord(stores, stores.sessions.find(id)!, records[applied++]).changed);
      trace.push({
        ...result,
        records: records.slice(applied - changed.length),
        changed,
        written: written.slice(before.written),
        partials: partials.length - before.partials,
        work,
        working: conversation.working,
        busy: conversation.busy,
        open: conversation.requests.length,
        ...onChange('turns', stores.turns.recent(id, 100).map((t) => `${t.commandId}:${t.state}:${t.notices.map((n) => n.kind).join(',')}`)),
        ...onChange('requests', stores.requests.list(id).map((r) => ({ ...r, createdAt: 'set', answeredAt: r.answeredAt && 'set' }))),
        ...onChange('unsent', stores.requests.unsent(id)),
      });
    }

    const json = `${trace.map((entry) => JSON.stringify(entry)).join('\n')}\n`;
    const uuids = new Map<string, string>();
    // IDs the runner makes itself for a turn of its own.
    const stable = json.replace(/self-[0-9a-f-]{36}/g, (self) => uuids.get(self) ?? uuids.set(self, `self-${uuids.size + 1}`).get(self)!);
    await expect(stable).toMatchFileSnapshot('testing/claudeConversation.expected.jsonl');
    const rows = Object.fromEntries(['sessions', 'session_commands', 'session_turns', 'pending_requests', 'session_conversations', 'session_cursors']
      .map((name) => [name, table(name)]));
    await expect(`${JSON.stringify(rows, null, 1).replace(/self-[0-9a-f-]{36}/g, (self) => uuids.get(self)!)}\n`)
      .toMatchFileSnapshot('testing/claudeConversation.rows.json');
  });
});
