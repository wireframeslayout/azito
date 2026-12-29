import { describe, it, expect, vi } from 'vitest';
import { TmuxClient } from './TmuxClient';
import type { ServerConfig } from '../servers/Server';
import type { TransportFactory } from '../servers/transport/TransportFactory';
import { ISOLATION_HUB_SECRET_MASK, ISOLATION_MASKED_ENV } from '../../shared/auth/isolationMaskedEnv';
import { uiTokenEnv, uiTokenEnvForServer } from '../../shared/auth/uiTokenEnv';

const srv: ServerConfig = { name: 'local', type: 'local' } as ServerConfig;
const remoteSrv: ServerConfig = { name: 'remote', type: 'agent', host: '100.64.1.7' } as ServerConfig;
const PUBLIC_URL = 'http://100.64.1.42:3001';
const LOCAL_URL = 'http://127.0.0.1:3001';
const UI_TOKEN = 'test-ui-token-123';
const WEBHOOK_TOKEN = 'test-webhook-token-456';

function makeClient(
  handler: (args: string[]) => Promise<{ stdout: string; stderr: string; code: number }>,
  uiToken: string = UI_TOKEN,
  webhookToken: string = WEBHOOK_TOKEN,
): TmuxClient {
  const execMux = vi.fn((req: { kind: string; args: string[] }) => handler(req.args));
  const factory = {
    getTransport: () => ({ execMux }),
  } as unknown as TransportFactory;
  return new TmuxClient(factory, PUBLIC_URL, uiToken, LOCAL_URL, webhookToken, '');
}

function envValue(args: string[], key: string): string | undefined {
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '-e' && args[i + 1]?.startsWith(`${key}=`)) {
      return args[i + 1].slice(key.length + 1);
    }
  }
  return undefined;
}

describe('TmuxClient AZITO_URL injection', () => {
  it('prepares a session with its initial window and isolation environment', async () => {
    const calls: string[][] = [];
    const client = makeClient(async (args) => { calls.push(args); return { stdout: '', stderr: '', code: 0 }; });
    await client.prepareWorkspace(srv, 'prepared', { AZITO_UI_TOKEN: '' });
    expect(calls[0]).toEqual(expect.arrayContaining(['new-session', '-d', '-s', 'prepared', '-n']));
    expect(envValue(calls[0], 'AZITO_UI_TOKEN')).toBe('');
  });

  it('rejects workspace preparation when an agent reports a failed new-session', async () => {
    const client = makeClient(async () => ({ stdout: '', stderr: 'duplicate session', code: 1 }));
    await expect(client.prepareWorkspace(remoteSrv, 'prepared')).rejects.toThrow('duplicate session');
  });

  it('createSession on a local server uses the loopback URL', async () => {
    const calls: string[][] = [];
    const client = makeClient(async (args) => {
      calls.push(args);
      return { stdout: '', stderr: '', code: 0 };
    });
    await client.createSession(srv, 'test-session', { windowName: 'win' });
    expect(envValue(calls[0], 'AZITO_URL')).toBe(LOCAL_URL);
  });

  it('createWindow on a local server uses the loopback URL', async () => {
    const calls: string[][] = [];
    const client = makeClient(async (args) => {
      calls.push(args);
      return { stdout: '', stderr: '', code: 0 };
    });
    await client.createWindow(srv, 'test-session', 'win');
    expect(envValue(calls[0], 'AZITO_URL')).toBe(LOCAL_URL);
  });

  // A host does not necessarily reach itself through its public address (with
  // `tailscale serve` on WSL2 the MagicDNS name resolves but the connection to
  // the host's own Tailscale IP never completes), so panes on the hub's machine
  // must be given the loopback URL. Remote servers cannot use loopback at all.
  it('createWindow on a remote server keeps the public URL', async () => {
    const calls: string[][] = [];
    const client = makeClient(async (args) => {
      calls.push(args);
      return { stdout: '', stderr: '', code: 0 };
    });
    await client.createWindow(remoteSrv, 'test-session', 'win');
    expect(envValue(calls[0], 'AZITO_URL')).toBe(PUBLIC_URL);
  });

  it('createSession on a remote server keeps the public URL', async () => {
    const calls: string[][] = [];
    const client = makeClient(async (args) => {
      calls.push(args);
      return { stdout: '', stderr: '', code: 0 };
    });
    await client.createSession(remoteSrv, 'test-session', { windowName: 'win' });
    expect(envValue(calls[0], 'AZITO_URL')).toBe(PUBLIC_URL);
  });
});

describe('TmuxClient AZITO_WEBHOOK_TOKEN injection (#427)', () => {
  it('createSession injects AZITO_WEBHOOK_TOKEN for a non-isolated local server', async () => {
    const calls: string[][] = [];
    const client = makeClient(async (args) => { calls.push(args); return { stdout: '', stderr: '', code: 0 }; });
    await client.createSession(srv, 'test-session', { windowName: 'win' });
    expect(envValue(calls[0], 'AZITO_WEBHOOK_TOKEN')).toBe(WEBHOOK_TOKEN);
  });

  it('createWindow injects AZITO_WEBHOOK_TOKEN for a non-isolated local server', async () => {
    const calls: string[][] = [];
    const client = makeClient(async (args) => { calls.push(args); return { stdout: '', stderr: '', code: 0 }; });
    await client.createWindow(srv, 'test-session', 'win');
    expect(envValue(calls[0], 'AZITO_WEBHOOK_TOKEN')).toBe(WEBHOOK_TOKEN);
  });

  it('createSession blanks AZITO_WEBHOOK_TOKEN for an isolated server (an inherited session value must not survive)', async () => {
    const isolatedSrv: ServerConfig = { ...srv, isolationIntent: true };
    const calls: string[][] = [];
    const client = makeClient(async (args) => { calls.push(args); return { stdout: '', stderr: '', code: 0 }; });
    await client.createSession(isolatedSrv, 'test-session', { windowName: 'win' });
    expect(envValue(calls[0], 'AZITO_WEBHOOK_TOKEN')).toBe('');
  });

  it('an isolated server gets the credential mask last, so a caller cannot inject a hub token', async () => {
    const isolatedSrv: ServerConfig = { ...srv, isolationIntent: true };
    const calls: string[][] = [];
    const client = makeClient(async (args) => { calls.push(args); return { stdout: '', stderr: '', code: 0 }; });
    const leak = { AZITO_UI_TOKEN: 'ui', AZITO_AGENT_TOKEN: 'agent', AZITO_WEBHOOK_TOKEN: 'wh' };
    await client.createSession(isolatedSrv, 'test-session', { windowName: 'win', extraEnv: leak });
    await client.createWindow(isolatedSrv, 'test-session', 'win', { extraEnv: leak });
    for (const args of calls.filter((a) => a[0] === 'new-session' || a[0] === 'new-window')) {
      for (const key of Object.keys(leak)) expect(envValue(args, key)).toBe('');
    }
  });

  it('createWindow blanks AZITO_WEBHOOK_TOKEN for an isolated server (an inherited session value must not survive)', async () => {
    const isolatedSrv: ServerConfig = { ...srv, isolationIntent: true };
    const calls: string[][] = [];
    const client = makeClient(async (args) => { calls.push(args); return { stdout: '', stderr: '', code: 0 }; });
    await client.createWindow(isolatedSrv, 'test-session', 'win');
    expect(envValue(calls[0], 'AZITO_WEBHOOK_TOKEN')).toBe('');
  });
});

// Issue #28 Phase A後半: TmuxClient no longer injects AZITO_UI_TOKEN
// unconditionally into every window/session it creates — a task pane must
// NOT automatically carry the all-powerful UI token (design v3 §2/§9). Every
// caller now decides its own extraEnv explicitly; `uiTokenEnv()` below is
// the opt-in helper for callers that want the pre-Phase-A default (a plain
// terminal/manual/project window, not a task's — see the doc comment on
// `uiTokenEnv()` itself).
describe('TmuxClient AZITO_UI_TOKEN injection (Issue #28 Phase A後半: no longer unconditional)', () => {
  it('createSession does NOT include -e AZITO_UI_TOKEN unless the caller passes it via extraEnv', async () => {
    const calls: string[][] = [];
    const client = makeClient(async (args) => {
      calls.push(args);
      return { stdout: '', stderr: '', code: 0 };
    });
    await client.createSession(srv, 'test-session', { windowName: 'win' });
    expect(envValue(calls[0], 'AZITO_URL')).toBe(LOCAL_URL);
    expect(envValue(calls[0], 'AZITO_UI_TOKEN')).toBeUndefined();
  });

  it('createWindow does NOT include -e AZITO_UI_TOKEN unless the caller passes it via extraEnv', async () => {
    const calls: string[][] = [];
    const client = makeClient(async (args) => {
      calls.push(args);
      return { stdout: '', stderr: '', code: 0 };
    });
    await client.createWindow(srv, 'test-session', 'win');
    expect(envValue(calls[0], 'AZITO_URL')).toBe(LOCAL_URL);
    expect(envValue(calls[0], 'AZITO_UI_TOKEN')).toBeUndefined();
  });

  it('createSession/createWindow include -e AZITO_UI_TOKEN when the caller passes uiTokenEnv() as extraEnv', async () => {
    const calls: string[][] = [];
    const client = makeClient(async (args) => {
      calls.push(args);
      return { stdout: '', stderr: '', code: 0 };
    });
    await client.createSession(srv, 'test-session', { windowName: 'win', extraEnv: uiTokenEnv(UI_TOKEN) });
    await client.createWindow(srv, 'test-session', 'win', { extraEnv: uiTokenEnv(UI_TOKEN) });
    // Each call also emits a second `set-window-option` tmux invocation
    // (setWindowStatusFormat) — filter to just the new-session/new-window
    // calls that actually carry the env flags.
    const newSessionCall = calls.find((c) => c[0] === 'new-session')!;
    const newWindowCall = calls.find((c) => c[0] === 'new-window')!;
    expect(envValue(newSessionCall, 'AZITO_UI_TOKEN')).toBe(UI_TOKEN);
    expect(envValue(newWindowCall, 'AZITO_UI_TOKEN')).toBe(UI_TOKEN);
  });

  it('uiTokenEnv() returns an empty object when uiToken is empty', () => {
    expect(uiTokenEnv('')).toEqual({});
  });
});

// Issue #29 review (5th pass), Critical finding 1: uiTokenEnv() itself has
// no way to know which server it's injecting into, so every one of its
// legacy call sites (manual session/window/pane routes,
// WindowRespawnService's non-task fallback) happily injected the hub's
// AZITO_UI_TOKEN into an isolation_intent=1 server's pane too. This is the
// server-aware wrapper those call sites now use instead.
describe('uiTokenEnvForServer (shared/auth/uiTokenEnv)', () => {
  it('returns the legacy uiTokenEnv() for a non-isolated server', () => {
    expect(uiTokenEnvForServer(UI_TOKEN, srv)).toEqual({ AZITO_UI_TOKEN: UI_TOKEN });
  });

  it('masks the token with an explicit empty string for an isolation_intent server', () => {
    const isolatedSrv: ServerConfig = { ...remoteSrv, isolationIntent: true };
    expect(uiTokenEnvForServer(UI_TOKEN, isolatedSrv)).toEqual({ AZITO_UI_TOKEN: '', AZITO_AGENT_TOKEN: '', AZITO_WEBHOOK_TOKEN: '' });
  });

  it('masks even when the underlying uiToken is empty (still an explicit key, not omitted)', () => {
    const isolatedSrv: ServerConfig = { ...remoteSrv, isolationIntent: true };
    expect(uiTokenEnvForServer('', isolatedSrv)).toEqual({ AZITO_UI_TOKEN: '', AZITO_AGENT_TOKEN: '', AZITO_WEBHOOK_TOKEN: '' });
  });

  it('masks the exact same key set as ISOLATION_HUB_SECRET_MASK (single source shared with TaskPaneEnvironmentService)', () => {
    const isolatedSrv: ServerConfig = { ...remoteSrv, isolationIntent: true };
    expect(uiTokenEnvForServer(UI_TOKEN, isolatedSrv)).toEqual({ ...ISOLATION_HUB_SECRET_MASK });
    // Spelled out so that a change to the shared constants is noticed here.
    expect(ISOLATION_MASKED_ENV).toEqual({ AZITO_UI_TOKEN: '', AZITO_AGENT_TOKEN: '' });
    expect(ISOLATION_HUB_SECRET_MASK).toEqual({ AZITO_UI_TOKEN: '', AZITO_AGENT_TOKEN: '', AZITO_WEBHOOK_TOKEN: '' });
  });

  it('keeps the hub webhook token on a non-isolated server even when the caller passes the scoped-auth mask', async () => {
    const calls: string[][] = [];
    const client = makeClient(async (args) => { calls.push(args); return { stdout: '', stderr: '', code: 0 }; });
    await client.createWindow(srv, 'test-session', 'win', { extraEnv: { ...ISOLATION_MASKED_ENV } });
    const args = calls.find((a) => a[0] === 'new-window')!;
    expect(envValue(args, 'AZITO_WEBHOOK_TOKEN')).toBe(WEBHOOK_TOKEN);
    expect(envValue(args, 'AZITO_UI_TOKEN')).toBe('');
    expect(envValue(args, 'AZITO_AGENT_TOKEN')).toBe('');
  });

  it('lays the isolation mask over a tmux split on an isolated server, and gives a non-isolated one the hub env explicitly', async () => {
    const calls: string[][] = [];
    const client = makeClient(async (args) => { calls.push(args); return { stdout: '', stderr: '', code: 0 }; });
    await client.splitPane({ ...srv, isolationIntent: true }, 's:1', 'v', { AZITO_UI_TOKEN: 'leak' });
    for (const key of ['AZITO_UI_TOKEN', 'AZITO_AGENT_TOKEN', 'AZITO_WEBHOOK_TOKEN']) expect(envValue(calls[0], key)).toBe('');
    await client.splitPane(srv, 's:1', 'v');
    expect(envValue(calls[1], 'AZITO_URL')).toBe(LOCAL_URL);
    expect(envValue(calls[1], 'AZITO_WEBHOOK_TOKEN')).toBe(WEBHOOK_TOKEN);
  });
  it('createWindow targets the session with a trailing colon so a window named like the session cannot capture the index', async () => {
    const calls: string[][] = [];
    const client = makeClient(async (args) => {
      calls.push(args);
      return { stdout: '', stderr: '', code: 0 };
    });
    await client.createWindow(srv, 'azito', 'win');
    const newWindowCall = calls.find((c) => c[0] === 'new-window')!;
    const tIdx = newWindowCall.indexOf('-t');
    // `-t azito` would be resolved as a target-window and prefix-match a window
    // named `azito-rc`, making tmux try that window's index ("index 1 in use").
    expect(newWindowCall[tIdx + 1]).toBe('azito:');
  });
});

// #528: AZITO_PREFIX is part of the env every pane gets (hubPaneEnv), so a window opened by hand (Add Window, a new session) selects
// this hub's azitoctl[-<prefix>].env in azs just like a task window, and an inherited value is overridden even when the prefix is empty.
describe('TmuxClient AZITO_PREFIX injection (#528)', () => {
  function clientWithPrefix(harnessPrefix: string, calls: string[][]): TmuxClient {
    const execMux = vi.fn(async (req: { kind: string; args: string[] }) => { calls.push(req.args); return { stdout: '', stderr: '', code: 0 }; });
    return new TmuxClient({ getTransport: () => ({ execMux }) } as unknown as TransportFactory, PUBLIC_URL, UI_TOKEN, LOCAL_URL, WEBHOOK_TOKEN, harnessPrefix);
  }

  it.each([
    ['createWindow (Add Window)', (c: TmuxClient, s: ServerConfig) => c.createWindow(s, 'sess', 'win')],
    ['createSession', (c: TmuxClient, s: ServerConfig) => c.createSession(s, 'sess', { windowName: 'win' })],
    ['splitPane (a pane added by hand)', (c: TmuxClient, s: ServerConfig) => c.splitPane(s, 'sess:1', 'v')],
    ['splitPaneByHandle (secondary pane, respawn)', (c: TmuxClient, s: ServerConfig) => c.splitPaneByHandle(s, '%1' as never, 'h')],
  ])('%s gets the hub harness prefix, on a local, a remote and an isolated server', async (_name, open) => {
    for (const server of [srv, remoteSrv, { ...srv, isolationIntent: true } as ServerConfig]) {
      const calls: string[][] = [];
      await open(clientWithPrefix('dev', calls), server);
      expect(envValue(calls[0], 'AZITO_PREFIX')).toBe('dev');
    }
  });

  it('passes an empty value, not an absent key, when the hub has no prefix', async () => {
    const calls: string[][] = [];
    await clientWithPrefix('', calls).createWindow(srv, 'sess', 'win');
    expect(envValue(calls[0], 'AZITO_PREFIX')).toBe('');
  });
});

describe('TmuxClient AZITO_PANE_SERVER_NAME injection', () => {
  it('gives every pane the server name exactly as written, including Japanese and spaces', async () => {
    const named: ServerConfig = { ...srv, name: '開発 サーバー 1' };
    const calls: string[][] = [];
    const client = makeClient(async (args) => { calls.push(args); return { stdout: '', stderr: '', code: 0 }; });
    await client.createSession(named, 'test-session', { windowName: 'win' });
    expect(envValue(calls[0], 'AZITO_PANE_SERVER_NAME')).toBe('開発 サーバー 1');
    const windowCalls: string[][] = [];
    const second = makeClient(async (args) => { windowCalls.push(args); return { stdout: '', stderr: '', code: 0 }; });
    await second.createWindow(named, 'test-session', 'win');
    expect(envValue(windowCalls[0], 'AZITO_PANE_SERVER_NAME')).toBe('開発 サーバー 1');
  });

  it('keeps the server name on a remote server and on an isolated server', async () => {
    const isolated: ServerConfig = { ...remoteSrv, name: 'remote 1', isolationIntent: true };
    const calls: string[][] = [];
    const client = makeClient(async (args) => { calls.push(args); return { stdout: '', stderr: '', code: 0 }; });
    await client.createSession(isolated, 'test-session', { windowName: 'win' });
    expect(envValue(calls[0], 'AZITO_PANE_SERVER_NAME')).toBe('remote 1');
  });
});
