import { createHash } from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import type { SnapshotSkillFile } from './RunSnapshotContent';

export type SkillFileProblemCode = 'skill_unreadable' | 'too_large';

export interface SkillFileProblem {
  code: SkillFileProblemCode;
  path: string | null;
  message: string;
}

export interface ReadSkillFilesLimits {
  maxFiles: number;
  maxBytes: number;
  /** Bytes already used by the skill's body; counted against `maxBytes`. */
  bodyBytes: number;
}

export type ReadSkillFilesResult =
  | { ok: true; files: SnapshotSkillFile[] }
  | { ok: false; problems: SkillFileProblem[] };

const ROOTS = ['scripts', 'references'] as const;
const OPEN_FLAGS = fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0);
const READ_CHUNK_BYTES = 64 * 1024;

interface ReadState {
  dir: string;
  realRoot: string;
  limits: ReadSkillFilesLimits;
  maxBytes: bigint;
  problems: SkillFileProblem[];
  files: SnapshotSkillFile[];
  totalBytes: bigint;
  countExceeded: boolean;
  bytesLimitReported: boolean;
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function errorCode(err: unknown): string | undefined {
  return (err as NodeJS.ErrnoException | undefined)?.code;
}

function unreadable(rel: string | null, message: string): SkillFileProblem {
  return { code: 'skill_unreadable', path: rel, message };
}

function resolveSkillRoot(dir: string, problems: SkillFileProblem[]): string | null {
  let stat: fs.Stats;
  try {
    stat = fs.lstatSync(dir);
  } catch (err) {
    problems.push(unreadable(null, `skill folder cannot be read: ${errorMessage(err)}`));
    return null;
  }
  if (stat.isSymbolicLink()) {
    problems.push(unreadable(null, 'skill folder is a symbolic link'));
    return null;
  }
  if (!stat.isDirectory()) {
    problems.push(unreadable(null, 'skill folder is not a directory'));
    return null;
  }
  try {
    return fs.realpathSync.native(dir);
  } catch (err) {
    problems.push(unreadable(null, `skill folder cannot be resolved: ${errorMessage(err)}`));
    return null;
  }
}

function walk(dir: string, baseDir: string, relPaths: string[], problems: SkillFileProblem[]): void {
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch (err) {
    const rel = path.relative(baseDir, dir).split(path.sep).join('/');
    problems.push(unreadable(rel || null, `cannot read folder: ${errorMessage(err)}`));
    return;
  }
  for (const entry of entries) {
    const abs = path.join(dir, entry.name);
    const rel = path.relative(baseDir, abs).split(path.sep).join('/');
    if (entry.isSymbolicLink()) {
      problems.push(unreadable(rel, `symbolic links are not followed: ${rel}`));
      continue;
    }
    if (entry.isDirectory()) {
      walk(abs, baseDir, relPaths, problems);
      continue;
    }
    if (entry.isFile()) {
      relPaths.push(rel);
      continue;
    }
    problems.push(unreadable(rel, `not a regular file: ${rel}`));
  }
}

function collectRelPaths(dir: string, problems: SkillFileProblem[]): string[] {
  const relPaths: string[] = [];
  for (const target of ROOTS) {
    const targetPath = path.join(dir, target);
    let stat: fs.Stats;
    try {
      stat = fs.lstatSync(targetPath);
    } catch (err) {
      if (errorCode(err) === 'ENOENT') continue;
      problems.push(unreadable(target, `cannot read ${target}: ${errorMessage(err)}`));
      continue;
    }
    if (stat.isSymbolicLink()) {
      problems.push(unreadable(target, `${target} is a symbolic link`));
      continue;
    }
    if (!stat.isDirectory()) {
      problems.push(unreadable(target, `${target} is not a directory`));
      continue;
    }
    walk(targetPath, dir, relPaths, problems);
  }
  relPaths.sort();
  return relPaths;
}

function isInsideRoot(realRoot: string, realFile: string): boolean {
  const rel = path.relative(realRoot, realFile);
  return rel !== '' && rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
}

/**
 * Confirms, after reading, that the path still names the file the descriptor opened:
 * the real path is inside the skill folder, and both the real path and the path itself
 * have the descriptor's dev and ino.
 *
 * Node has no openat/dirfd, so a folder swapped after this check (or between realpath and
 * stat here) can still escape. The open itself uses O_NOFOLLOW, and the content read from
 * the descriptor is never used when this check fails.
 */
function openedFileMatchesPath(abs: string, realRoot: string, opened: fs.BigIntStats): boolean {
  if (opened.ino === 0n) return false;
  try {
    const real = fs.realpathSync.native(abs);
    if (!isInsideRoot(realRoot, real)) return false;
    const atRealPath = fs.statSync(real, { bigint: true });
    if (!atRealPath.isFile() || atRealPath.dev !== opened.dev || atRealPath.ino !== opened.ino) return false;
    const atPath = fs.lstatSync(abs, { bigint: true });
    return atPath.isFile() && atPath.dev === opened.dev && atPath.ino === opened.ino;
  } catch {
    return false;
  }
}

function decodeUtf8(buffer: Buffer): string | null {
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(buffer);
  } catch {
    return null;
  }
}

/** Validates UTF-8 while reading the descriptor in chunks, without keeping the content. */
function isUtf8Stream(fd: number): boolean {
  const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
  const chunk = Buffer.allocUnsafe(READ_CHUNK_BYTES);
  while (true) {
    const count = fs.readSync(fd, chunk, 0, chunk.length, null);
    if (count === 0) break;
    try {
      decoder.decode(chunk.subarray(0, count), { stream: true });
    } catch {
      return false;
    }
  }
  try {
    decoder.decode();
    return true;
  } catch {
    return false;
  }
}

function reportBytesTooLarge(state: ReadState, rel: string | null): void {
  if (state.bytesLimitReported) return;
  state.bytesLimitReported = true;
  state.files.length = 0;
  state.problems.push({ code: 'too_large', path: rel, message: `skill content is over the ${state.limits.maxBytes} byte limit` });
}

function reportReadFailure(state: ReadState, rel: string, message: string): void {
  state.problems.push(unreadable(rel, message));
}

function inspectFile(state: ReadState, rel: string): void {
  const abs = path.join(state.dir, ...rel.split('/'));
  let before: fs.BigIntStats;
  try {
    before = fs.lstatSync(abs, { bigint: true });
  } catch (err) {
    reportReadFailure(state, rel, `cannot read ${rel}: ${errorMessage(err)}`);
    return;
  }
  if (before.isSymbolicLink() || !before.isFile()) {
    reportReadFailure(state, rel, `not a regular file: ${rel}`);
    return;
  }

  let fd: number | null = null;
  try {
    fd = fs.openSync(abs, OPEN_FLAGS);
    const opened = fs.fstatSync(fd, { bigint: true });
    if (!opened.isFile()) {
      reportReadFailure(state, rel, `not a regular file: ${rel}`);
      return;
    }
    if (opened.size > state.maxBytes) {
      reportBytesTooLarge(state, rel);
      if (!openedFileMatchesPath(abs, state.realRoot, opened)) {
        reportReadFailure(state, rel, `opened file does not match its path: ${rel}`);
      }
      return;
    }

    const fits = !state.countExceeded && !state.bytesLimitReported && state.totalBytes + opened.size <= state.maxBytes;
    if (fits) {
      const buffer = fs.readFileSync(fd);
      if (!openedFileMatchesPath(abs, state.realRoot, opened)) {
        reportReadFailure(state, rel, `opened file does not match its path: ${rel}`);
        return;
      }
      state.totalBytes += BigInt(buffer.length);
      if (state.totalBytes > state.maxBytes) reportBytesTooLarge(state, rel);
      const content = decodeUtf8(buffer);
      if (content === null) {
        reportReadFailure(state, rel, `file is not valid UTF-8: ${rel}`);
        return;
      }
      if (!state.bytesLimitReported) {
        state.files.push({
          path: rel,
          content,
          executable: rel.startsWith('scripts/'),
          sha256: createHash('sha256').update(buffer).digest('hex'),
        });
      }
      return;
    }

    const validUtf8 = isUtf8Stream(fd);
    if (!openedFileMatchesPath(abs, state.realRoot, opened)) {
      reportReadFailure(state, rel, `opened file does not match its path: ${rel}`);
      return;
    }
    if (!validUtf8) reportReadFailure(state, rel, `file is not valid UTF-8: ${rel}`);
    state.totalBytes += opened.size;
    if (state.totalBytes > state.maxBytes) reportBytesTooLarge(state, rel);
  } catch (err) {
    reportReadFailure(state, rel, `cannot read ${rel}: ${errorMessage(err)}`);
  } finally {
    if (fd !== null) {
      try {
        fs.closeSync(fd);
      } catch (err) {
        reportReadFailure(state, rel, `cannot close ${rel}: ${errorMessage(err)}`);
      }
    }
  }
}

/** Reads scripts/ and references/ under `dir` as the snapshot's skill files. */
export function readSkillFiles(dir: string, limits: ReadSkillFilesLimits): ReadSkillFilesResult {
  const problems: SkillFileProblem[] = [];
  const realRoot = resolveSkillRoot(dir, problems);
  if (realRoot === null) return { ok: false, problems };

  const relPaths = collectRelPaths(dir, problems);
  if (relPaths.length > limits.maxFiles) {
    problems.push({
      code: 'too_large',
      path: null,
      message: `${relPaths.length} files, over the ${limits.maxFiles} file limit`,
    });
  }

  const state: ReadState = {
    dir,
    realRoot,
    limits,
    maxBytes: BigInt(limits.maxBytes),
    problems,
    files: [],
    totalBytes: BigInt(limits.bodyBytes),
    countExceeded: relPaths.length > limits.maxFiles,
    bytesLimitReported: false,
  };
  if (state.totalBytes > state.maxBytes) reportBytesTooLarge(state, null);

  for (const rel of relPaths) inspectFile(state, rel);

  if (state.problems.length > 0) return { ok: false, problems: state.problems };
  return { ok: true, files: state.files };
}
