import type { InvalidRequest } from '@azito/contract';
import type { Client, NewClient } from '../modules/clients/Client';
import { resolveCurrentUiToken } from '../shared/currentUiToken';
import { readEnvValue, resolveServerEnvPath } from '../shared/envFile';
import { isReleaseMode } from '../shared/releaseInfo';
import type { SecretFileGuard } from '../shared/os/secretFileGuard';

const USAGE = `Usage:
  azito client add <name> --scope <operator|read> --kind <browser|mobile|desktop|cli|other>
  azito client list
  azito client revoke <id>`;

export interface HubApi {
  url: string;
  uiToken: string;
  /** AZITO_PUBLIC_URL, when set: the address other devices open. */
  publicUrl?: string;
}

/** Where the hub of this machine takes its settings from. */
export interface HubSettingsSource {
  env: NodeJS.ProcessEnv;
  envFile: string;
  /** A release hub is started by run.sh / run.ps1, which load `hub/.env` over the environment; `--env-file` (source) does not override. */
  releaseMode: boolean;
}

/**
 * The command goes through the running hub, not the database: only the hub can cut what a revoked client holds open.
 * It authenticates with the UI token of this machine, which is what managing clients requires. The settings are read in the
 * hub's own order, so that the token is not sent to whatever listens on a port this shell happens to name.
 */
export function resolveLocalHubApi(guard: SecretFileGuard, source: HubSettingsSource): HubApi {
  const setting = (key: string): string | undefined => {
    const fromEnv = source.env[key] || undefined;
    const fromFile = readEnvValue(source.envFile, key) || undefined;
    return source.releaseMode ? fromFile ?? fromEnv : fromEnv ?? fromFile;
  };
  const uiToken = setting('AZITO_UI_TOKEN') ?? resolveCurrentUiToken(guard)?.token;
  if (!uiToken) throw new Error('UI token not found on this machine. Start the hub once, or set AZITO_UI_TOKEN.');
  // The hub's own defaults (main.ts).
  const port = setting('PORT') ?? '3001';
  const bind = setting('AZITO_BIND') ?? '127.0.0.1';
  const host = bind.includes(':') ? `[${bind}]` : bind;
  return { url: `http://${host}:${port}`, uiToken, publicUrl: setting('AZITO_PUBLIC_URL') };
}

/** Asked without a credential first: the UI token must not be handed to another service that took the port. */
async function assertIsHub(url: string): Promise<void> {
  let body: unknown;
  try {
    const response = await fetch(`${url}/api/health`, { signal: AbortSignal.timeout(10_000) });
    body = await response.json();
  } catch (err) {
    throw new Error(`Could not reach the hub at ${url} (is it running?): ${err instanceof Error ? err.message : String(err)}`);
  }
  if (typeof body !== 'object' || body === null || !('scopedAuthEnabled' in body)) {
    throw new Error(`The service at ${url} is not an AZITO hub. Check PORT / AZITO_BIND.`);
  }
}

/** A refusal of the input (`invalid_request`) names the fields; anything else is shown as the hub sent it. */
function failureMessage(status: number, text: string): string {
  const refusal = status === 400 ? parseInvalidRequest(text) : null;
  if (!refusal) return `The hub answered ${status}: ${text}`;
  const fields = refusal.issues.map((issue) => `${issue.path} (${issue.code})`).join(', ');
  return `The hub refused the request: ${fields}\n${USAGE}`;
}

function parseInvalidRequest(text: string): InvalidRequest | null {
  try {
    const body = JSON.parse(text) as Partial<InvalidRequest> | null;
    return body?.code === 'invalid_request' && Array.isArray(body.issues) ? body as InvalidRequest : null;
  } catch {
    // Not JSON: not a refusal of ours. The caller shows the text as it is.
    return null;
  }
}

export async function call<T>(hub: HubApi, method: string, path: string, body?: unknown): Promise<T> {
  await assertIsHub(hub.url);
  const response = await fetch(`${hub.url}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${hub.uiToken}`,
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) throw new Error(failureMessage(response.status, await response.text()));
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

/** The settings of this machine's hub, for every command that talks to it. */
export function currentHubSettings(): HubSettingsSource {
  return { env: process.env, envFile: resolveServerEnvPath(), releaseMode: isReleaseMode() };
}

export async function clientCommand(args: string[], guard: SecretFileGuard): Promise<void> {
  try {
    await runClientCommand(args, () => resolveLocalHubApi(guard, currentHubSettings()), (line) => console.log(line));
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    process.exitCode = 1;
  }
}
