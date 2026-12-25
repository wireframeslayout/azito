import type { Client, NewClient } from '../modules/clients/Client';
import { resolveCurrentUiToken } from '../shared/currentUiToken';
import { readEnvValue, resolveServerEnvPath } from '../shared/envFile';
import type { SecretFileGuard } from '../shared/os/secretFileGuard';

const USAGE = `Usage:
  azito client add <name> --scope <operator|read> --kind <browser|mobile|desktop|cli|other>
  azito client list
  azito client revoke <id>`;

export interface HubApi {
  url: string;
  uiToken: string;
}

/**
 * The command goes through the running hub, not the database: only the hub can cut the sockets a revoked client holds open.
 * It authenticates with the UI token of this machine, which is what managing clients requires.
 */
export function resolveLocalHubApi(guard: SecretFileGuard, env: NodeJS.ProcessEnv = process.env): HubApi {
  const current = resolveCurrentUiToken(guard);
  if (!current) throw new Error('UI token not found on this machine. Start the hub once, or set AZITO_UI_TOKEN.');
  const setting = (key: string): string | undefined => env[key] || readEnvValue(resolveServerEnvPath(), key) || undefined;
  // The hub's own defaults (main.ts).
  const port = setting('PORT') ?? '3001';
  const bind = setting('AZITO_BIND') ?? '127.0.0.1';
  const host = bind.includes(':') ? `[${bind}]` : bind;
  return { url: `http://${host}:${port}`, uiToken: current.token };
}

async function call<T>(hub: HubApi, method: string, path: string, body?: unknown): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`${hub.url}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${hub.uiToken}`,
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(10_000),
    });
  } catch (err) {
    throw new Error(`Could not reach the hub at ${hub.url} (is it running?): ${err instanceof Error ? err.message : String(err)}`);
  }
  if (!response.ok) throw new Error(`The hub answered ${response.status}: ${await response.text()}`);
  return await response.json() as T;
}

function parseAdd(args: string[]): NewClient {
  const option = (flag: string): string | undefined => {
    const at = args.indexOf(flag);
    return at === -1 ? undefined : args[at + 1];
  };
  const name = args[0];
  const scope = option('--scope');
  const kind = option('--kind');
  if (!name || name.startsWith('--') || !scope || !kind) throw new Error(USAGE);
  // The hub validates the values.
  return { name, scope, kind } as NewClient;
}

function formatList(clients: Client[]): string {
  if (clients.length === 0) return 'No clients registered.';
  return clients.map((c) => [
    c.id, c.name, c.kind, c.scope,
    `created ${c.createdAt}`, `last used ${c.lastUsedAt ?? 'never'}`,
    ...(c.revokedAt ? [`revoked ${c.revokedAt}`] : []),
  ].join('\t')).join('\n');
}

export async function runClientCommand(args: string[], resolveHub: () => HubApi, print: (line: string) => void): Promise<void> {
  const [subcommand, ...rest] = args;
  if (subcommand === 'add') {
    const fields = parseAdd(rest);
    const { client, token } = await call<{ client: Client; token: string }>(resolveHub(), 'POST', '/api/clients', fields);
    print(`Registered client ${client.id} (${client.name}, ${client.scope}). The token is shown only this once:`);
    print(token);
    return;
  }
  if (subcommand === 'list') {
    print(formatList(await call<Client[]>(resolveHub(), 'GET', '/api/clients')));
    return;
  }
  if (subcommand === 'revoke' && /^\d+$/.test(rest[0] ?? '')) {
    const client = await call<Client>(resolveHub(), 'POST', `/api/clients/${rest[0]}/revoke`);
    print(`Revoked client ${client.id} (${client.name}).`);
    return;
  }
  throw new Error(USAGE);
}

export async function clientCommand(args: string[], guard: SecretFileGuard): Promise<void> {
  try {
    await runClientCommand(args, () => resolveLocalHubApi(guard), (line) => console.log(line));
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    process.exitCode = 1;
  }
}
