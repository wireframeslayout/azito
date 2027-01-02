import fs from 'fs';
import path from 'path';
import type { ServiceManager, ServiceOwnership, ServiceSpec } from './serviceManager';

export type { ServiceOwnership };

/**
 * THE rule for the services of this machine (systemd units and launchd agents of the hub and of misao), whose names are one per
 * user whichever install registered them:
 *
 * An install operates, rewrites and counts as "running as a service" only the service whose registered definition points at its
 * own folder (real paths compared). One that points elsewhere, or that cannot be read, is left alone and both places are named.
 * With no definition, the service is not installed.
 *
 * Every systemd / launchd manager the hub builds is wrapped by {@link ownedServiceManager} (`serviceManagerOfKind` in createServiceManager.ts does it), so a
 * caller cannot operate another install's service by forgetting to ask. The shell copy of the rule for what runs without a hub
 * bundle is `service_owner` in install.sh and cli-wrapper.sh. The Windows tasks are judged by their launcher / action
 * (`windowsHubOperations`, `refuseTaskOfAnotherRoot`).
 */
export class ServiceOwnershipError extends Error {
  constructor(readonly ownership: ServiceOwnership, message: string) {
    super(message);
    this.name = 'ServiceOwnershipError';
  }
}

function realPlace(folder: string): string {
  const absolute = path.resolve(folder);
  try { return fs.realpathSync.native(absolute); } catch { return absolute; }
}

const unescapeXml = (text: string): string => text.replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&amp;', '&');

/** The words of the command the definition runs: systemd's last `ExecStart=`, or launchd's `ProgramArguments`. */
function commandWords(kind: ServiceManager['kind'], definition: string, homeDir: string): string[] {
  if (kind === 'systemd') {
    // `@ - : + !` before the program are systemd's marks, not part of its path; `%h` is the home folder.
    const lines = [...definition.matchAll(/^ExecStart=[ \t]*[-@:+!]*(.*)$/gm)].map((match) => match[1]!.trim()).filter((line) => line !== '');
    return [...(lines.at(-1) ?? '').matchAll(/"([^"]*)"|'([^']*)'|([^\s"']+)/g)].map((match) => (match[1] ?? match[2] ?? match[3]!).replaceAll('%h', () => homeDir));
  }
  const array = /<key>ProgramArguments<\/key>\s*<array>([\s\S]*?)<\/array>/.exec(definition)?.[1] ?? '';
  return [...array.matchAll(/<string>([\s\S]*?)<\/string>/g)].map((match) => unescapeXml(match[1]!));
}

/** `<place>` of a word naming a program under `<place>/<hub|misao>/<current|version>/`. */
export function placeOfDefinition(kind: ServiceManager['kind'], folder: ServiceSpec['folder'], definition: string, homeDir: string): string | null {
  // Either separator: the same code is exercised on a Windows runner with its paths.
  const program = new RegExp(`^(.+)[\\\\/]${folder}[\\\\/](?:current|v?\\d+\\.\\d+\\.\\d+[^\\\\/]*)[\\\\/][^\\\\/]+$`);
  for (const word of commandWords(kind, definition, homeDir)) {
    const place = program.exec(word)?.[1];
    if (place === undefined) continue;
    // Only an absolute folder says whose it is; with a specifier or a variable left in it, it cannot be compared.
    return path.isAbsolute(place) && !(kind === 'systemd' && /[%$]/.test(place)) ? place : null;
  }
  return null;
}

/** `prefix`: the folder of the install that asks; null for a hub that runs from no release install. */
export function inspectServiceOwnership(manager: Pick<ServiceManager, 'kind' | 'readDefinition'>, folder: ServiceSpec['folder'], prefix: string | null, homeDir: string): ServiceOwnership {
  const own = prefix === null ? null : realPlace(prefix);
  let definition: string | undefined;
  try {
    definition = manager.readDefinition();
  } catch (err) {
    return { kind: 'unknown', reason: `the registered service definition cannot be read (${(err as Error).message})`, own };
  }
  if (definition === undefined) return { kind: 'absent' };
  if (own === null) return { kind: 'unknown', reason: 'the running program is not inside a release install', own };
  const named = placeOfDefinition(manager.kind, folder, definition, homeDir);
  if (named === null) return { kind: 'unknown', reason: 'the registered service definition does not identify a managed install', own };
  const registered = realPlace(named);
  return registered === own ? { kind: 'same', place: own } : { kind: 'different', registered, own };
}

/** Why an operation on `service` was refused. */
export function ownershipMessage(ownership: ServiceOwnership, service: string): string {
  switch (ownership.kind) {
    case 'same': return '';
    case 'absent': return `The ${service} service is not installed.`;
    case 'different': return `The registered ${service} service belongs to a different install at ${ownership.registered}; this azito belongs to ${ownership.own}. No service action was taken.`;
    case 'unknown': return `The install the registered ${service} service belongs to could not be confirmed (${ownership.reason}); this azito belongs to ${ownership.own ?? 'no release install'}. No service action was taken.`;
  }
}

/** A manager that refuses to change anything of a service that is not this install's. Reading stays open: callers ask `ownership()`. */
export function ownedServiceManager(inner: ServiceManager, spec: ServiceSpec, prefix: string | null, homeDir: string): ServiceManager {
  const ownership = (): ServiceOwnership => inspectServiceOwnership(inner, spec.folder, prefix, homeDir);
  const assert = (allowAbsent: boolean): void => {
    const found = ownership();
    if (found.kind === 'same' || (allowAbsent && found.kind === 'absent')) return;
    throw new ServiceOwnershipError(found, ownershipMessage(found, spec.folder));
  };
  return {
    kind: inner.kind,
    templateName: inner.templateName,
    ownership,
    isInstalled: () => inner.isInstalled(),
    readDefinition: () => inner.readDefinition(),
    install: async (content) => { assert(true); await inner.install(content); },
    start: async () => { assert(false); await inner.start(); },
    stop: async () => { assert(false); await inner.stop(); },
    restart: async () => { assert(false); await inner.restart(); },
    reload: async () => { assert(false); await inner.reload(); },
    inspect: () => inner.inspect(),
    state: () => inner.state(),
    loadedDomain: () => inner.loadedDomain(),
  };
}
