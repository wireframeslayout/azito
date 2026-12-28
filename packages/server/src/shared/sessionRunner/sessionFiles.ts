import { createHash } from 'crypto';
import fs from 'fs';
import path from 'path';

// Where a conversation's runner files live: `<root>/g<db generation>-<session>/<session generation>/`. Every name carries
// the generation, so a hub of an older version never meets them.

export interface RunnerDirRef {
  sessionId: number;
  sessionGeneration: number;
}

export function sessionDir(root: string, dbGeneration: number, sessionId: number): string {
  return path.join(root, `g${dbGeneration}-${sessionId}`);
}

export function runnerDir(root: string, dbGeneration: number, ref: RunnerDirRef): string {
  return path.join(sessionDir(root, dbGeneration, ref.sessionId), String(ref.sessionGeneration));
}

export const RUNNER_FILES = {
  key: 'key',
  output: 'output.jsonl',
  ledger: 'commands.log',
  instance: 'instance',
  log: 'runner.log',
  /** In the conversation's folder: held by the runner from its start to its end. */
  lock: 'conversation.lock',
  /** In the conversation's folder: what `claude` has scheduled, for a later runner. */
  schedules: 'schedules.json',
  mcpConfig: 'mcp.json',
  spec: (instance: number): string => `spec-${instance}.json`,
  process: (instance: number): string => `runner-${instance}.json`,
} as const;

/** The folder of the runner sockets of this user. Short on purpose: a unix socket path is limited to about 100 bytes. */
export function unixSocketDir(uid: number): string {
  return `/tmp/azito-run-${uid}`;
}

/**
 * Where the runner of `instance` listens. Each start has its own name, so two starts never fight over one endpoint. The
 * Windows pipe name includes the key, so another user cannot work it out and take it first.
 */
export function runnerEndpoint(platform: NodeJS.Platform, dir: string, key: string, instance: number, uid: number): string {
  if (platform === 'win32') {
    const name = createHash('sha256').update(`${dir.toLowerCase()}\0${key}`).digest('hex').slice(0, 32);
    return `\\\\.\\pipe\\azito-run-${name}-${instance}`;
  }
  const name = createHash('sha256').update(dir).digest('hex').slice(0, 16);
  return `${unixSocketDir(uid)}/${name}-${instance}.sock`;
}

/** Makes the socket folder, and refuses one that is not this user's alone (someone else could have made it first). */
export function ensurePrivateSocketDir(dir: string, uid: number): void {
  try {
    fs.mkdirSync(dir, { mode: 0o700 });
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
  }
  const stat = fs.lstatSync(dir);
  if (!stat.isDirectory() || stat.uid !== uid || (stat.mode & 0o077) !== 0) {
    throw new Error(`${dir} is not a folder that only this user can use: remove it and try again`);
  }
}
