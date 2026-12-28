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

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function errorCode(err: unknown): string | undefined {
  return (err as NodeJS.ErrnoException | undefined)?.code;
}

function isSymbolicLinkError(message: string, target: string): SkillFileProblem {
  return { code: 'skill_unreadable', path: target, message };
}

function walk(dir: string, baseDir: string, relPaths: string[], problems: SkillFileProblem[]): void {
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch (err) {
    const rel = path.relative(baseDir, dir).split(path.sep).join('/');
    problems.push({ code: 'skill_unreadable', path: rel || null, message: `cannot read folder: ${errorMessage(err)}` });
    return;
  }
  for (const entry of entries) {
    const abs = path.join(dir, entry.name);
    const rel = path.relative(baseDir, abs).split(path.sep).join('/');
    if (entry.isSymbolicLink()) {
      problems.push(isSymbolicLinkError(`symbolic links are not followed: ${rel}`, rel));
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
    problems.push({ code: 'skill_unreadable', path: rel, message: `not a regular file: ${rel}` });
  }
}

/** Reads scripts/ and references/ under `dir` as the snapshot's skill files. */
export function readSkillFiles(dir: string, limits: ReadSkillFilesLimits): ReadSkillFilesResult {
  if (limits.bodyBytes > limits.maxBytes) {
    return {
      ok: false,
      problems: [{ code: 'too_large', path: null, message: `skill content is over the ${limits.maxBytes} byte limit` }],
    };
  }

  const relPaths: string[] = [];
  const problems: SkillFileProblem[] = [];
  for (const target of ROOTS) {
    const targetPath = path.join(dir, target);
    let stat: fs.Stats;
    try {
      stat = fs.lstatSync(targetPath);
    } catch (err) {
      if (errorCode(err) === 'ENOENT') continue;
      problems.push({ code: 'skill_unreadable', path: target, message: `cannot read ${target}: ${errorMessage(err)}` });
      continue;
    }
    if (stat.isSymbolicLink()) {
      problems.push(isSymbolicLinkError(`${target} is a symbolic link`, target));
      continue;
    }
    if (!stat.isDirectory()) {
      problems.push({ code: 'skill_unreadable', path: target, message: `${target} is not a directory` });
      continue;
    }
    walk(targetPath, dir, relPaths, problems);
  }
  relPaths.sort();

  if (relPaths.length > limits.maxFiles) {
    problems.push({
      code: 'too_large',
      path: null,
      message: `${relPaths.length} files, over the ${limits.maxFiles} file limit`,
    });
    return { ok: false, problems };
  }

  const files: SnapshotSkillFile[] = [];
  let totalBytes = limits.bodyBytes;
  for (const rel of relPaths) {
    const abs = path.join(dir, ...rel.split('/'));
    let stat: fs.Stats;
    try {
      stat = fs.lstatSync(abs);
    } catch (err) {
      problems.push({ code: 'skill_unreadable', path: rel, message: `cannot read ${rel}: ${errorMessage(err)}` });
      continue;
    }
    if (stat.isSymbolicLink() || !stat.isFile()) {
      problems.push({ code: 'skill_unreadable', path: rel, message: `not a regular file: ${rel}` });
      continue;
    }
    if (totalBytes + stat.size > limits.maxBytes) {
      problems.push({
        code: 'too_large',
        path: rel,
        message: `skill content is over the ${limits.maxBytes} byte limit`,
      });
      break;
    }
    let buffer: Buffer;
    try {
      buffer = fs.readFileSync(abs);
    } catch (err) {
      problems.push({ code: 'skill_unreadable', path: rel, message: `cannot read ${rel}: ${errorMessage(err)}` });
      continue;
    }
    totalBytes += buffer.length;
    if (totalBytes > limits.maxBytes) {
      problems.push({
        code: 'too_large',
        path: rel,
        message: `skill content is over the ${limits.maxBytes} byte limit`,
      });
      break;
    }
    let content: string;
    try {
      content = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(buffer);
    } catch {
      problems.push({ code: 'skill_unreadable', path: rel, message: `file is not valid UTF-8: ${rel}` });
      continue;
    }
    files.push({
      path: rel,
      content,
      executable: (stat.mode & 0o111) !== 0,
      sha256: createHash('sha256').update(buffer).digest('hex'),
    });
  }

  if (problems.length > 0) return { ok: false, problems };
  return { ok: true, files };
}
