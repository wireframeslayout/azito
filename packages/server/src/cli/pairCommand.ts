import { CLIENT_SCOPES, type ClientScope } from '../shared/auth/Principal';
import type { SecretFileGuard } from '../shared/os/secretFileGuard';
import { call, currentHubSettings, resolveLocalHubApi, type HubApi } from './clientCommand';

const USAGE = `Usage:
  azito pair [--scope <operator|read>]`;

function parseScope(args: string[]): ClientScope {
  if (args.length === 0) return 'operator';
  const scope = CLIENT_SCOPES.find((s) => s === args[1]);
  if (args.length !== 2 || args[0] !== '--scope' || !scope) throw new Error(USAGE);
  return scope;
}

function isLoopback(url: string): boolean {
  return ['127.0.0.1', 'localhost', '[::1]'].includes(new URL(url).hostname);
}

export async function runPairCommand(args: string[], resolveHub: () => HubApi, print: (line: string) => void): Promise<void> {
  const scope = parseScope(args);
  const hub = resolveHub();
  const { code, ttlSeconds } = await call<{ code: string; ttlSeconds: number }>(hub, 'POST', '/api/pairing-codes', { scope });
  const base = hub.publicUrl ?? hub.url;
  print(`Pairing code (${scope}), valid for ${ttlSeconds / 60} minutes, usable once:`);
  print(code);
  print('Enter it on the new device, or open this address there:');
  // In the fragment, which a browser does not send to any server, so the code stays out of request logs.
  print(`${base.replace(/\/$/, '')}/#pair=${code}`);
  if (isLoopback(base)) print('This address only opens on this machine. From another device, open the hub by its usual address and enter the code.');
}

export async function pairCommand(args: string[], guard: SecretFileGuard): Promise<void> {
  try {
    await runPairCommand(args, () => resolveLocalHubApi(guard, currentHubSettings()), (line) => console.log(line));
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    process.exitCode = 1;
  }
}
