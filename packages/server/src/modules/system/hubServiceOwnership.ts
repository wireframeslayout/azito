import fs from 'fs';
import path from 'path';
import { resolveInstallPrefix } from './misao/misaoPaths';
import type { ServiceManager } from './serviceManager';

export type HubServiceOwnership =
  | { kind: 'same'; prefix: string }
  | { kind: 'different'; prefix: string; currentPrefix: string }
  | { kind: 'unknown'; reason: string; currentPrefix: string | null };

function canonicalPrefix(prefix: string): string {
  const absolute = path.resolve(prefix);
  try { return fs.realpathSync.native(absolute); } catch { return absolute; }
}

function prefixFromExecutable(executable: string): string | null {
  const match = /^(.*)[\\/]hub[\\/](?:current|v[0-9]+\.[0-9]+\.[0-9]+(?:-[A-Za-z0-9.-]+)?)[\\/](?:run\.sh|node|azito-hub\.cjs)$/i.exec(executable);
  return match?.[1] ? path.resolve(match[1]) : null;
}

function executableOf(manager: ServiceManager, definition: string): string | null {
  if (manager.kind === 'systemd') {
    const line = /^ExecStart=(.*)$/m.exec(definition)?.[1]?.trim();
    if (!line) return null;
    const command = line.replace(/^-/, '');
    if (command.startsWith('"')) return /^"([^"\r\n]+)"(?:\s|$)/.exec(command)?.[1] ?? null;
    return /^([^\s]+)(?:\s|$)/.exec(command)?.[1] ?? null;
  }
  const programArguments = /<key>ProgramArguments<\/key>\s*<array>([\s\S]*?)<\/array>/.exec(definition)?.[1];
  const first = programArguments ? /<string>([\s\S]*?)<\/string>/.exec(programArguments)?.[1] : undefined;
  return first?.replaceAll('&amp;', '&').replaceAll('&lt;', '<').replaceAll('&gt;', '>') ?? null;
}

export function inspectHubServiceOwnership(manager: ServiceManager, bundleRoot: string | null): HubServiceOwnership {
  const current = bundleRoot === null ? null : resolveInstallPrefix(bundleRoot);
  if (!current) return { kind: 'unknown', reason: 'the running CLI is not inside a release install', currentPrefix: null };
  const definition = manager.readDefinition();
  if (definition === undefined) return { kind: 'unknown', reason: 'the registered service definition cannot be read', currentPrefix: canonicalPrefix(current) };
  const executable = executableOf(manager, definition);
  const registered = executable ? prefixFromExecutable(executable) : null;
  if (!registered) return { kind: 'unknown', reason: 'the registered service definition does not identify a managed hub path', currentPrefix: canonicalPrefix(current) };
  const currentPrefix = canonicalPrefix(current);
  const prefix = canonicalPrefix(registered);
  return prefix === currentPrefix ? { kind: 'same', prefix } : { kind: 'different', prefix, currentPrefix };
}

export function serviceOwnershipMessage(ownership: HubServiceOwnership): string {
  if (ownership.kind === 'different') return `The registered hub service belongs to a different install at ${ownership.prefix}; this azito belongs to ${ownership.currentPrefix}. No service action was taken.`;
  if (ownership.kind === 'unknown') return `The registered hub service's install location could not be confirmed (${ownership.reason}). No service action was taken.`;
  return '';
}
