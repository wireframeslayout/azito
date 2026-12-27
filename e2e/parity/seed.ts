// The same sample data for every build that is compared. Made through the HTTP API where there is one, and in the database
// for states only an agent run would reach. Nothing here is real: invented names, an empty git repository, a fake agent.
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import type { Harness } from '../fixtures/harness';
import { createGitRepo } from '../fixtures/scriptedTask';
import { createTranscriptFixture } from '../fixtures/transcript';

export interface Seed {
  projectId: number;
  unitId: number;
  repo: string;
  /** By the state they are in; the value is the title shown. */
  tasks: Record<TaskKind, { id: number; title: string }>;
  /** `readInput`: what was typed into the window's pane. */
  chat: { windowId: number; label: string; filePath: string; readInput(): string; showScreen(screen: string): void };
}

export type TaskKind = 'open' | 'nounit' | 'running' | 'plan' | 'question' | 'approval' | 'review' | 'archived' | 'failed';

const TITLES: Record<TaskKind, string> = {
  open: '見本 未着手のタスク',
  nounit: '見本 Unit の無いタスク',
  running: '見本 実行中のタスク',
  plan: '見本 計画の承認待ち',
  question: '見本 質問待ち',
  approval: '見本 実行の承認待ち',
  review: '見本 レビュー待ち',
  archived: '見本 アーカイブ済み',
  failed: '見本 失敗したタスク',
};

const SUMMARY = JSON.stringify({
  phases: [
    { phase: 'planning', status: 'completed', summary: '計画を作りました', tokensUsed: { input: 1200, output: 340 }, durationSeconds: 42 },
    { phase: 'implementing', status: 'completed', summary: '実装しました', tokensUsed: { input: 5600, output: 2100 }, durationSeconds: 318 },
  ],
  totalTokens: { input: 6800, output: 2440 },
  completedAt: '2026-01-15T09:30:00.000Z',
});

const QUESTIONS = JSON.stringify([
  { text: '色はどれにしますか', type: 'select', options: ['青', '赤'], selected: 1 },
  { text: '名前を入力してください', type: 'text' },
]);

export async function seed(harness: Harness): Promise<Seed> {
  // `PARITY_PANE_BASE=1`: tmux numbers panes from 1, as many users set it. Read when the tmux server starts, below.
  if (process.env.PARITY_PANE_BASE) {
    const home = path.join(harness.dataDir, '..', 'home');
    fs.writeFileSync(path.join(home, '.tmux.conf'), `set -g pane-base-index ${Number(process.env.PARITY_PANE_BASE)}\n`);
  }
  const repo = createGitRepo();
  // The project's session is there before a server is bound to the project, which would make one (with a window of a random
  // name) where the build can tell there is none.
  await harness.tmux(['new-session', '-d', '-s', 'parity', '-n', 'shell']);
  const projectId = await harness.createProject('parity');
  await harness.api(`/projects/${projectId}/servers/local`, { method: 'PUT', body: JSON.stringify({ working_directory: repo }) });
  const { id: unitId } = await harness.api<{ id: number }>('/units', {
    method: 'POST',
    body: JSON.stringify({ name: '見本 Unit', worker_type: 'claude' }),
  });
  // Registered by hand, on a port nothing listens on: how a server that cannot be reached looks.
  await harness.api('/servers', { method: 'POST', body: JSON.stringify({ name: 'offline-agent', type: 'agent', host: '127.0.0.1', agentPort: 1, agentToken: 'not-a-token' }) });
  // Something for the screens that change or remove these to act on. The repository's host does not exist.
  await harness.api(`/projects/${projectId}/repositories`, { method: 'POST', body: JSON.stringify({ url: 'https://git.invalid/example/parity.git', name: 'parity-repo' }) });
  await harness.api(`/projects/${projectId}/secrets`, { method: 'POST', body: JSON.stringify({ name: 'PARITY_SECRET', value: 'not-a-secret' }) });
  await harness.api('/sidekicks', { method: 'POST', body: JSON.stringify({ name: 'parity-skill', description: '見本のスキル' }) });
  fs.writeFileSync(path.join(repo, 'notes.txt'), '見本\n');
  // A window that keeps a pane whose program has ended: the only place the screens offer to delete a pane.
  await harness.tmux(['new-session', '-d', '-s', 'parity-dead', '-n', 'ended', 'sleep 600']);
  if (process.env.PARITY_PANE_BASE) {
    const { stdout } = await harness.tmux(['display-message', '-p', '-t', 'parity-dead:ended', '#{pane_index}']);
    if (stdout.trim() !== process.env.PARITY_PANE_BASE) throw new Error(`pane-base-index is not in effect: ${stdout.trim()}`);
  }
  await harness.tmux(['set-option', '-t', 'parity-dead:ended', 'remain-on-exit', 'on']);
  await harness.tmux(['split-window', '-d', '-t', 'parity-dead:ended', 'true']);
  const tasks = {} as Seed['tasks'];
  for (const kind of Object.keys(TITLES) as TaskKind[]) {
    const { id } = await harness.api<{ id: number }>('/tasks', {
      method: 'POST',
      body: JSON.stringify({
        project_id: projectId,
        ...(kind === 'nounit' ? {} : { unit_id: unitId }),
        server_name: 'local',
        title: TITLES[kind],
        description: '## 見本の説明\n\n本文です。\n\n- 1 つ目\n- 2 つ目',
        base_branch: 'main',
        require_plan_approval: kind === 'plan',
      }),
    });
    tasks[kind] = { id, title: TITLES[kind] };
  }
  const agent = await harness.startFakeAgent('parity', 'worker', { supervised: false });
  const taskWindow = await harness.registerAgentWindow(projectId, agent.target, { label: 'parity-task-window' });
  const chat = await seedChat(harness, projectId);
  const split = await harness.startFakeAgent('parity-split', 'two', { supervised: false });
  await harness.tmux(['split-window', '-d', '-t', split.target]);
  await harness.registerAgentWindow(projectId, split.target, { label: 'parity-split-window' });
  const lost = await harness.startFakeAgent('parity-lost', 'gone', { supervised: false });
  await harness.registerAgentWindow(projectId, lost.target, { label: 'parity-lost-window' });
  await harness.tmux(['kill-window', '-t', lost.target]);
  inDatabase(harness, (db) => {
    // Since v0.14.0 the state of an execution is a row of `runs`; before, it was columns of the task.
    const hasRuns = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'runs'").get() !== undefined;
    const runOf = (taskId: number): number => {
      const found = db.prepare('SELECT id FROM runs WHERE task_id = ? ORDER BY number DESC').get(taskId) as { id: number } | undefined;
      return found?.id ?? Number(db.prepare('INSERT INTO runs (task_id, number) VALUES (?, 1)').run(taskId).lastInsertRowid);
    };
    const set = (kind: TaskKind, column: string, value: string | number) => {
      if (hasRuns) db.prepare(`UPDATE runs SET ${column} = ? WHERE id = ?`).run(value, runOf(tasks[kind].id));
      else db.prepare(`UPDATE tasks SET ${column} = ? WHERE id = ?`).run(value, tasks[kind].id);
    };
    set('running', 'status', 'in_progress');
    set('running', 'tmux_window', agent.target);
    set('plan', 'status', 'phase_review');
    set('plan', 'plan_markdown', '# 見本の計画\n\n1. 調べる\n2. 直す');
    set('question', 'status', 'waiting_input');
    set('question', 'pending_questions', QUESTIONS);
    set('approval', 'status', 'pending_approval');
    set('review', 'status', 'review');
    set('review', 'summary_json', SUMMARY);
    set('review', 'worktree_path', repo);
    set('review', 'worktree_branch', 'main');
    set('archived', 'status', 'archived');
    set('failed', 'status', 'failed');
    db.prepare("UPDATE windows SET task_id = ?, owner_type = 'task' WHERE id = ?").run(tasks.running.id, taskWindow);
    if (hasRuns) db.prepare('UPDATE windows SET run_id = ? WHERE id = ?').run(runOf(tasks.running.id), taskWindow);
  });
  return { projectId, unitId, repo, tasks, chat };
}

/**
 * An agent waiting at an empty input, as the hub reads a pane before it types into it. The rules are short so that they do not
 * wrap in a pane that a terminal on a phone has made narrow (P0639 does), and a reply stands above them, as in a tall pane of a
 * real agent: otherwise the hub cannot tell that the input is empty, and refuses.
 */
export const READY_SCREEN = [
  '● 見本の返事です。', '', '─'.repeat(20), '❯ ', '─'.repeat(20), '  bypass permissions on (shift+tab to cycle)',
].join('\n');

/** A conversation with one of each thing the chat view draws. */
async function seedChat(harness: Harness, projectId: number): Promise<Seed['chat']> {
  const label = 'parity-chat';
  const agent = await harness.startFakeAgent(label, 'chat', { supervised: false, recordInput: true });
  const fixture = createTranscriptFixture(harness.claudeConfigDir, `-${label}`);
  const at = (minute: number) => new Date(Date.now() - (30 - minute) * 60_000).toISOString();
  const assistant = (uuid: string, minute: number, content: unknown[]) => ({ uuid, type: 'assistant', timestamp: at(minute), message: { role: 'assistant', model: 'claude-parity', content } });
  const user = (uuid: string, minute: number, content: unknown) => ({ uuid, type: 'user', timestamp: at(minute), message: { role: 'user', content } });
  const records = [
    user('u1', 1, '見本の依頼です'),
    assistant('a1', 2, [{ type: 'thinking', thinking: '見本の思考', signature: 'x' }, { type: 'text', text: '## 見出し\n\n本文です。\n\n```ts\nconst a = 1;\n```' }, { type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'ls -la' } }]),
    user('u2', 3, [{ type: 'tool_result', tool_use_id: 't1', content: 'a\nb\nc\nd\ne\nf\ng\nh' }]),
    assistant('a2', 4, [{ type: 'tool_use', id: 't2', name: 'Read', input: { file_path: 'README.md' } }]),
    user('u3', 5, [{ type: 'tool_result', tool_use_id: 't2', content: 'error', is_error: true }]),
    assistant('a3', 6, [{ type: 'tool_use', id: 't3', name: 'Glob', input: { pattern: '*.md' } }]),
    user('u4', 7, [{ type: 'tool_result', tool_use_id: 't3', content: 'README.md' }]),
    user('u5', 8, '<command-name>/model</command-name><command-message>model</command-message><command-args></command-args>'),
    user('u6', 9, [{ type: 'text', text: '[Request interrupted by user]' }]),
    assistant('a4', 10, [{ type: 'text', text: '見本の返事です。' }]),
  ];
  fs.writeFileSync(fixture.filePath, records.map((record) => JSON.stringify(record)).join('\n') + '\n');
  fixture.appendAnsweredQuestion('見本の質問', ['はい', 'いいえ'], 'はい');
  const windowId = await harness.registerAgentWindow(projectId, agent.target, { label, agentSessionId: fixture.sessionId });
  return { windowId, label, filePath: fixture.filePath, readInput: () => agent.readInput(), showScreen: (screen) => agent.showScreen(screen) };
}

interface Database {
  prepare(sql: string): { run(...values: unknown[]): { lastInsertRowid: number | bigint }; get(...values: unknown[]): unknown };
  close(): void;
}

/** The hub's database: `data.db`, or the file of its newest database generation (`data.g2.db`, …) once it has one. */
function databaseFile(dataDir: string): string {
  const generations = fs.readdirSync(dataDir).map((name) => /^data\.g(\d+)\.db$/.exec(name)).filter((match) => match !== null);
  return generations.sort((a, b) => Number(b[1]) - Number(a[1]))[0]?.[0] ?? 'data.db';
}

function inDatabase(harness: Harness, work: (db: Database) => void): void {
  const load = createRequire(path.join(__dirname, '..', '..', 'packages', 'server', 'package.json'));
  const Sqlite = load('better-sqlite3') as new (file: string) => Database;
  const db = new Sqlite(path.join(harness.dataDir, databaseFile(harness.dataDir)));
  try {
    work(db);
  } finally {
    db.close();
  }
}
