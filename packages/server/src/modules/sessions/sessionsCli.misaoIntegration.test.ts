// A conversation on an agent server is opened in the CLI and taken back, and one a terminal window has is moved into the chat, with nothing of the mux stood in for: a real misao
// daemon, a real agent process in front of it, the hub's own MisaoMuxClient through the agent's relay, and the real terminal
// side of the conversation. Only `claude` is a stand-in (a script that says what it was started with and stays). On Windows
// this is the path of a Windows agent (the CLI is the first pane of its window); elsewhere the line is typed into a shell.
import { pathToFileURL } from 'node:url';
import { spawn, type ChildProcess } from 'node:child_process';
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as http from 'node:http';
import * as net from 'node:net';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { sessionKeyFormat } from '../../shared/auth/resolvePrincipal';
import { initSecretBox, seal } from '../../shared/crypto/SecretBox';
import { CURRENT_GENERATION } from '../../shared/db/generation/generations';
import { KeyedMutex } from '../../shared/keyedMutex';
import { MISAO_CLI } from '../../shared/misaoTestBinary';
import { resolveCurrentHostEnv } from '../../shared/os/hostEnv';
import { createSecretFileGuard } from '../../shared/os/secretFileGuard';
import { TaskTempFiles } from '../../shared/os/taskTempFiles';
import { testLocalHost } from '../../shared/os/testing/testLocalHost';
import { ensureClaudeTrust } from '../agents/claude/ensureClaudeTrust';
import { createConversationTools } from '../mcp/conversationTools';
import { SessionKeyService } from '../mcp/SessionKeyService';
import { SqliteSessionKeyRepository } from '../mcp/SqliteSessionKeyRepository';
import { windowsMisaoPipe } from '../servers/transport/agentMisaoSocket';
import { TransportFactory } from '../servers/transport/TransportFactory';
import { MuxDriverRegistry } from '../tmux/MuxDriverRegistry';
import { registerMisaoDriver, type MisaoHandle } from '../tmux/misao/misaoDriver';
import { hubPaneShell } from '../tmux/misao/paneShell';
import { SqliteWindowRepository } from '../windows/SqliteWindowRepository';
import { claudeFolders } from './claudeFolder';
import { createSessions, type Sessions } from './createSessions';
import { readHubId } from './host/hubId';
import { remoteCliTarget } from './remoteTools';
import { SqliteSessionRepository } from './SqliteSessionRepository';
import { cliToolsFiles } from './terminal/cliTools';
import { SessionTerminal } from './terminal/SessionTerminal';
import { createFixture, destroyFixture, isAlive, newConversation, openDb, sessionsDeps, until, type Fixture } from './testing/sessionHarness';
import { endWithThisProcess } from '../../test/endWithThisProcess';

vi.setConfig({ testTimeout: 180_000, hookTimeout: 120_000 });

const WINDOWS = process.platform === 'win32';
const AGENT_MAIN = path.resolve(__dirname, '../../agent/main.ts');
// Loaded into the agent's own node: `tsx` of the command line would start a second one, which a kill would leave.
const TSX = pathToFileURL(require.resolve('tsx')).href;
const TOKEN = crypto.randomBytes(16).toString('hex');

const CLI = `
const fs = require('fs');
// An idle Claude Code: what a move reads off the screen before it ends anything.
process.stdout.write('\\x1b[2J\\x1b[H' + ['──────────────────────', '> ', '──────────────────────', '  ? for shortcuts'].join('\\r\\n'));
fs.appendFileSync(process.env.AZITO_TEST_CLI_LOG || __dirname + '/starts.log', JSON.stringify({ pid: process.pid, argv: process.argv.slice(2), cwd: process.cwd(), configDir: process.env.CLAUDE_CONFIG_DIR || null }) + '\\n');
setInterval(() => {}, 1000);
`;

interface CliStart { pid: number; argv: string[]; cwd: string; configDir: string | null }

async function freePort(): Promise<number> {
  const server = net.createServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as net.AddressInfo;
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return port;
}

describe.skipIf(!fs.existsSync(MISAO_CLI))('a conversation on an agent server and the CLI, over a real misao', () => {
  let fixture: Fixture;
  let tmp: string;
  let home: string;
  let daemon: ChildProcess;
  let agent: ChildProcess;
  let answering: http.Server;
  let misao: MisaoHandle;
  let db: ReturnType<typeof openDb>;
  let sessions: Sessions;
  let keys: SessionKeyService;
  let registry: MuxDriverRegistry;
  let transportFactory: TransportFactory;
  let cliScript: string;
  let claudeCommand: string[];
  let session: number;
  let output = '';
  const warnings: string[] = [];

  const starts = (): CliStart[] => {
    const log = path.join(path.dirname(cliScript), 'starts.log');
    return fs.existsSync(log) ? fs.readFileSync(log, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line) as CliStart) : [];
  };
  const view = () => sessions.service.detail(session).session;
  const serverRow = () => deps().serverRepo.findByName('local')!;
  let built: ReturnType<typeof sessionsDeps>;
  const deps = () => built;
  const windowThere = async (windowId: number): Promise<boolean> => {
    const window = new SqliteWindowRepository(db).findById(windowId);
    return !!window && registry.resolve(serverRow()).windowExists(serverRow(), window.muxRef!);
  };
  const keyOf = (start: CliStart) => {
    const file = start.argv[start.argv.indexOf('--mcp-config') + 1];
    const config = JSON.parse(fs.readFileSync(file, 'utf8')) as { mcpServers: { azito: { headers: { Authorization: string } } } };
    return { file, ...sessionKeyFormat.parseHeader(config.mcpServers.azito.headers.Authorization)! };
  };

  beforeAll(async () => {
    fixture = createFixture();
    tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'azcli-')));
    home = path.join(tmp, 'home');
    fs.mkdirSync(path.join(home, '.claude'), { recursive: true });
    const claudeDir = path.join(tmp, 'node_modules', '@anthropic-ai', 'claude-code');
    fs.mkdirSync(claudeDir, { recursive: true });
    cliScript = path.join(claudeDir, 'cli.js');
    fs.writeFileSync(cliScript, CLI);
    // As an npm install has on Windows: a `.cmd` shim, so that the pane's process is cmd.exe with node below it.
    if (WINDOWS) {
      const shim = path.join(tmp, 'claude.cmd');
      fs.writeFileSync(shim, `@echo off\r\n"${process.execPath}" "${cliScript}" %*\r\n`);
      claudeCommand = [shim];
    } else {
      claudeCommand = [process.execPath, cliScript];
    }

    // Nothing of this machine's own: a home, a tmux folder and a daemon of the test's.
    // bash: a line longer than a few words is pasted as one (bracketed paste), which plain sh does not take.
    const env: NodeJS.ProcessEnv = { ...process.env, HOME: home, USERPROFILE: home, TMUX_TMPDIR: tmp, ...(WINDOWS ? {} : { SHELL: '/bin/bash' }) };
    for (const name of ['MISAO_SOCKET', 'TMUX', 'CLAUDE_CONFIG_DIR', 'AZITO_UI_TOKEN', 'AZITO_AGENT_TOKEN']) delete env[name];
    const socket = WINDOWS ? windowsMisaoPipe(path.join(tmp, 'misao'), os.userInfo().username) : path.join(tmp, 'm.sock');
    daemon = endWithThisProcess(spawn(MISAO_CLI, ['serve', '--socket', socket, '--data', path.join(tmp, 'misao')], { env, stdio: 'ignore', windowsHide: true }));

    const port = await freePort();
    agent = endWithThisProcess(spawn(process.execPath, ['--import', TSX, AGENT_MAIN], {
      env: { ...env, AZITO_AGENT_BIND: '127.0.0.1', AZITO_AGENT_TOKEN: TOKEN, PORT: String(port), MISAO_SOCKET: socket },
      stdio: ['ignore', 'pipe', 'pipe'], cwd: path.resolve(__dirname, '../../..'), windowsHide: true,
    }));
    agent.stdout?.on('data', (chunk: Buffer) => { output += chunk.toString(); });
    agent.stderr?.on('data', (chunk: Buffer) => { output += chunk.toString(); });
    await vi.waitFor(async () => {
      const answer = await fetch(`http://127.0.0.1:${port}/health`).catch(() => null);
      expect(answer?.ok, output).toBe(true);
    }, { timeout: 90_000, interval: 300 });

    answering = http.createServer((request, response) => response.writeHead(request.url === '/api/health' ? 200 : 404).end('{}'));
    await new Promise<void>((resolve) => answering.listen(0, '127.0.0.1', resolve));
    const endpoint = { url: `http://127.0.0.1:${(answering.address() as net.AddressInfo).port}`, host: '127.0.0.1' };

    const hostEnv = resolveCurrentHostEnv();
    const guard = createSecretFileGuard(hostEnv.platform, process.env);
    initSecretBox(path.join(fixture.dataDir, 'master.key'), guard);
    db = openDb(fixture);
    db.prepare("UPDATE servers SET type = 'agent', host = '127.0.0.1', agent_port = ?, agent_token = ?, host_platform = ?, host_arch = 'x64', default_mux = 'misao' WHERE name = 'local'")
      .run(port, seal(TOKEN), process.platform);
    transportFactory = new TransportFactory('http://hub.invalid', testLocalHost(), new TaskTempFiles('/tmp', 'linux'), { platform: 'linux', arch: 'x64' });
    const hubId = () => readHubId(fixture.dataDir);
    const sessionKeys = new SqliteSessionRepository(db);
    keys = new SessionKeyService({
      keys: new SqliteSessionKeyRepository(db), findSession: (id) => sessionKeys.find(id) ?? null, serverExists: () => true,
      holdsRunner: () => false, isOpening: (id) => sessions.isOpening(id), now: () => new Date(),
    });
    const tools = createConversationTools(keys, () => { throw new Error('the local address is not for an agent'); });
    registry = new MuxDriverRegistry();
    const sdk = await import('@misao/sdk');
    built = sessionsDeps(fixture, db, {
      tools: () => tools,
      publicHubEndpoint: endpoint,
      warn: (message) => warnings.push(message),
      terminal: (database, gate) => new SessionTerminal({
        windowRepo: new SqliteWindowRepository(database),
        muxDriverRegistry: registry,
        serverRepo: built.serverRepo,
        serverIsolationMutex: new KeyedMutex(),
        transportFactory,
        uiTokenEnv: () => ({}),
        claudeCommand,
        claudeFolder: claudeFolders(transportFactory, null),
        trustFolder: (_terminal, target, folder, configDir) => ensureClaudeTrust(transportFactory.getTransport(target), folder, configDir),
        cliTools: (conversation) => cliToolsFiles({
          tools, root: path.join(fixture.dataDir, 'sessions'), dbGeneration: CURRENT_GENERATION, guard,
          warn: (message) => warnings.push(message),
          host: () => ({ platform: process.platform, env: {} }),
          remote: () => remoteCliTarget({
            transportFactory, server: serverRow(), at: endpoint, hubId: hubId(), dbGeneration: CURRENT_GENERATION, sessionId: conversation.id,
          }),
        })(conversation),
        warn: (message) => warnings.push(message),
        windowsChanged: () => {},
      }, gate),
    });
    built.transportFactory = transportFactory;
    built.claudeCommand = claudeCommand;
    misao = registerMisaoDriver(registry, { sdk, socketPath: path.join(tmp, 'unused.sock'), paneShell: hubPaneShell('/bin/bash', { platform: 'linux', arch: 'x64' }) }, () => undefined, { warn: () => {} },
      { publicUrl: 'http://hub.invalid', localUrl: 'http://127.0.0.1:1', webhookToken: 'not-a-real-token', harnessPrefix: '' }, {
        target: (srv) => ({ connect: ({ signal }) => transportFactory.getAgentTransport(srv).connectMisaoRelay(signal) }),
        status: (srv) => transportFactory.getAgentTransport(srv).fetchMisaoStatus(),
        hostInfo: (srv) => transportFactory.getAgentTransport(srv).fetchHostInfo(),
        latest: serverRow,
      });
    await vi.waitFor(async () => expect(await misao.servers.discoverAgentNode(serverRow())).toBe(true), { timeout: 60_000, interval: 500 });
    const node = misao.servers.nodeFor(serverRow());
    await vi.waitFor(() => expect(node.connection.availability()).toEqual({ available: true }), { timeout: 60_000, interval: 300 });
    sessions = createSessions(built);
    // Starts the periodic look too: what finds a window whose making was not answered.
    await sessions.recover();
    session = await newConversation(sessions, fixture);
  });

  afterAll(async () => {
    void sessions?.stop();
    misao?.servers.closeAgentNodes();
    misao?.connection.close();
    for (const { pid } of starts()) if (isAlive(pid)) process.kill(pid, 'SIGKILL');
    for (const child of [agent, daemon]) {
      if (!child || child.exitCode !== null) continue;
      const exited = new Promise<void>((resolve) => child.once('exit', () => resolve()));
      child.kill('SIGKILL');
      await Promise.race([exited, new Promise((resolve) => setTimeout(resolve, 10_000))]);
    }
    answering?.close();
    db?.close();
    if (tmp) fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 20, retryDelay: 500 });
    if (fixture) await destroyFixture(fixture);
  });

  it('opens the CLI in a window of the agent, with the tools\' file written there', async () => {
    const { windowId } = await sessions.handoff.toTerminal(session, false);
    await until(() => starts().length === 1, `the CLI (${warnings.join(' / ')})`, 20_000).catch(async (err) => {
      const window = new SqliteWindowRepository(db).findById(windowId)!;
      const driver = registry.resolve(serverRow());
      const pane = await driver.resolvePane(serverRow(), window.muxRef!, 1);
      console.log('DBG', JSON.stringify((await driver.captureScreen(serverRow(), pane)).stdout), JSON.stringify(window.muxRef), await driver.paneCommandByHandle(serverRow(), pane));
      throw err;
    });
    const [start] = starts();
    expect(start.argv).toEqual(expect.arrayContaining([view().harnessSessionId, '--mcp-config']));
    expect(start.configDir).toBeNull();
    expect(view()).toMatchObject({ owner: 'cli', windowId });
    expect(await windowThere(windowId)).toBe(true);
    const key = keyOf(start);
    expect(key.file.startsWith(path.join(home, '.azito', 'agent-sessions'))).toBe(true);
    if (!WINDOWS) expect(fs.statSync(key.file).mode & 0o077).toBe(0);
    expect(keys.authenticate(key.subjectId, key.secret)).not.toBeNull();
  });

  it('takes it back, ending only the claude of the window, then opens it again', async () => {
    const windowId = view().windowId!;
    const first = starts()[0];
    const key = keyOf(first);
    // Another conversation's claude elsewhere on the agent: not this one's to end.
    const other = spawn(process.execPath, [cliScript, '--session-id', crypto.randomUUID()], { stdio: 'ignore' });
    try {
      const ask = (endSeen: string | null) => sessions.handoff.toChat(session, { end: true, endSeen, conversation: 'chat', seen: null });
      const refused = await ask(null).then(() => null, (err: { code: string; details: { running: string; processes: string[] } }) => err);
      // Nothing but the CLI is counted: what started it (a shell, a `.cmd` shim) is its own.
      expect(refused).toMatchObject({ code: 'terminal_running', details: { processes: [] } });
      expect(isAlive(first.pid)).toBe(true);
      await ask(refused!.details.running);
      await until(() => !isAlive(first.pid), 'the CLI to end', 30_000);
      expect(isAlive(other.pid!)).toBe(true);
    } finally {
      other.kill('SIGKILL');
    }
    expect(view()).toMatchObject({ owner: 'chat', windowId: null });
    await vi.waitFor(async () => expect(await windowThere(windowId)).toBe(false), { timeout: 30_000, interval: 300 });
    expect(keys.authenticate(key.subjectId, key.secret)).toBeNull();

    const again = await sessions.handoff.toTerminal(session, false);
    await until(() => starts().filter((s) => s.pid !== first.pid && isAlive(s.pid)).length === 1, 'the CLI again', 60_000);
    expect(view()).toMatchObject({ owner: 'cli', windowId: again.windowId });
  });

  // Where the CLI is started with its window, a lost answer leaves it running: the conversation must stay the CLI's.
  it.runIf(WINDOWS)('keeps a CLI whose making was not answered, finds it again and takes it back', async () => {
    const back = () => sessions.handoff.toChat(session, { end: true, endSeen: null, conversation: 'chat', seen: null })
      .catch((err: { details: { running: string } }) => sessions.handoff.toChat(session, { end: true, endSeen: err.details.running, conversation: 'chat', seen: null }));
    await back();
    const before = starts().length;
    const { connection } = misao.servers.nodeFor(serverRow());
    const request = connection.request.bind(connection) as (method: string, params: unknown) => Promise<never>;
    // The daemon does what it is asked; the answer to the pane does not arrive, and the window cannot be closed either.
    const lost = vi.spyOn(connection, 'request').mockImplementation((async (method: string, params: unknown) => {
      if (method === 'window.close') throw new Error('the connection was lost');
      const answer = await request(method, params);
      if (method === 'pane.open') throw new Error('the connection was lost');
      return answer;
    }) as never);
    try {
      await expect(sessions.handoff.toTerminal(session, false)).rejects.toMatchObject({ code: 'terminal_failed' });
    } finally {
      lost.mockRestore();
    }
    expect(view().owner).toBe('cli');
    await until(() => starts().length === before + 1, 'the CLI', 60_000);
    await vi.waitFor(() => expect(view().windowId).not.toBeNull(), { timeout: 30_000, interval: 300 });
    const windowId = view().windowId!;
    await back();
    await until(() => !isAlive(starts().at(-1)!.pid), 'the CLI to end', 30_000);
    expect(view()).toMatchObject({ owner: 'chat', windowId: null });
    await vi.waitFor(async () => expect(await windowThere(windowId)).toBe(false), { timeout: 30_000, interval: 300 });
  });

  /** A window the user made on the agent, with `claude` started in it as a person does. */
  async function userWindow(conversationId: string): Promise<number> {
    const server = serverRow();
    const driver = registry.resolve(server);
    const name = `user-${conversationId.slice(0, 8)}`;
    const argv = [...claudeCommand, '--resume', conversationId];
    const program = WINDOWS ? { argv, cwd: fixture.project, cols: 120, rows: 40 } : null;
    const created = await driver.openWorkspace(server, 'work', { windowName: name, exactName: true, ...(program ? { program } : {}) });
    const ref = created.ref!;
    const rows = new SqliteWindowRepository(db);
    const windowId = rows.add({
      ownerType: 'project', projectId: 1, taskId: null, serverName: server.name, tmuxTarget: `work:${ref.window}`, muxRef: ref,
      label: null, isPrimary: false, windowType: 'agent', workerType: 'claude', workerModel: null, agentSessionId: conversationId,
      launchCommand: null, workingDirectory: fixture.project, paneLayout: null, sleeping: false,
    });
    const pane = await driver.resolvePane(server, ref, 1);
    if (!program) {
      const line = `cd '${fixture.project}' && ${argv.map((word) => `'${word}'`).join(' ')}`;
      await driver.sendKeysToHandle(server, pane, [line, 'Enter']);
    }
    // As the hook of the harness does.
    rows.recordClaudeReport(windowId, { pane, sessionId: conversationId, configDir: path.join(home, '.claude'), atMs: Date.now() });
    return windowId;
  }

  it('moves the conversation of a terminal window into a chat, opens it in the CLI and takes it back', async () => {
    const conversationId = crypto.randomUUID();
    const at = new Date().toISOString();
    fs.writeFileSync(path.join(fixture.fakeStore, `${conversationId}.jsonl`), [
      { type: 'user', uuid: crypto.randomUUID(), cwd: fixture.project, sessionId: conversationId, timestamp: at, message: { role: 'user', content: 'hello' } },
      { type: 'assistant', uuid: crypto.randomUUID(), cwd: fixture.project, sessionId: conversationId, timestamp: at, message: { role: 'assistant', stop_reason: 'end_turn', content: [{ type: 'text', text: 'hi' }] } },
    ].map((line) => JSON.stringify(line)).join('\n') + '\n');
    const before = starts().length;
    const cli = () => starts().slice(before).filter((start) => start.argv.includes(conversationId));
    const windowId = await userWindow(conversationId);
    await until(() => cli().length === 1, `the claude of the user's window (${warnings.join(' / ')})`, 60_000);
    const typed = cli()[0].pid;

    // The screen may lag behind the process that drew it.
    await vi.waitFor(async () => expect((await sessions.adoption.preview(windowId, 1)).refusal).toBeNull(), { timeout: 30_000, interval: 500 });
    const move = (endSeen: string | null) => sessions.adoption.move(windowId, {
      projectId: 1, permissionMode: 'bypassPermissions', end: endSeen !== null, endSeen, conversation: null, seen: null, draft: null,
    });
    const refused = await move(null).then(() => null, (err: { code: string; details: { running: string } }) => err);
    expect(refused).toMatchObject({ code: 'terminal_running' });
    const moved = await move(refused!.details.running);
    await until(() => !isAlive(typed), 'the claude of the window to end', 30_000);
    const chat = () => sessions.service.detail(moved).session;
    expect(chat()).toMatchObject({ owner: 'chat', windowId: null, harnessSessionId: conversationId });

    const opened = await sessions.handoff.toTerminal(moved, false);
    await until(() => cli().filter((start) => isAlive(start.pid)).length === 1, 'the CLI of the chat', 60_000);
    expect(chat()).toMatchObject({ owner: 'cli', windowId: opened.windowId });

    const back = (endSeen: string | null) => sessions.handoff.toChat(moved, { end: true, endSeen, conversation: 'chat', seen: null });
    await back(null).catch((err: { details: { running: string } }) => back(err.details.running));
    await until(() => cli().every((start) => !isAlive(start.pid)), 'the CLI to end', 30_000);
    expect(chat()).toMatchObject({ owner: 'chat', windowId: null });
    await vi.waitFor(async () => expect(await windowThere(opened.windowId)).toBe(false), { timeout: 30_000, interval: 300 });
  });
});
