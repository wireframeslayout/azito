import type { CommandResult } from '../../shared/exec/commandSpec';
import type { IServerTransport } from '../servers/transport/ServerTransport';
import type { GitDiffResult } from './GitDiffService';
import type { FileDiff } from './DiffParser';
import { isHostPathContained, pathApiFor } from '../../shared/os/hostPath';
import { normalizeGitPath, type GitTransport } from './gitPath';

type ReadGit = (...args: string[]) => Promise<CommandResult>;
interface ProtectedGit { git: ReadGit; loadFilterOverrides(): Promise<void> }
type ChildGit = (path: string, timeout: () => number) => ProtectedGit;
const MAX_SUBMODULES = 50;
const SUBMODULE_BUDGET_MS = 10_000;
const CONCURRENCY = 4;

function gitmodulesPaths(output: string): Set<string> {
  const paths = new Set<string>();
  for (const entry of output.split('\0')) {
    const split = entry.indexOf('\n');
    if (split >= 0) paths.add(entry.slice(split + 1));
  }
  return paths;
}

function gitlinkPaths(output: string, fromTree = false): Map<string, string> {
  const links = new Map<string, string>();
  for (const entry of output.split('\0')) {
    const tab = entry.indexOf('\t');
    if (tab < 0) continue;
    const [mode, second, third] = entry.slice(0, tab).split(' ');
    const hash = fromTree ? third : second;
    if (mode === '160000' && hash) links.set(entry.slice(tab + 1), hash);
  }
  return links;
}

function sortFiles(files: FileDiff[]): void {
  const order = { staged: 0, unstaged: 1, untracked: 2 };
  files.sort((a, b) => (order[a.group ?? 'unstaged'] ?? 1) - (order[b.group ?? 'unstaged'] ?? 1));
}

function hasTrackedChanges(output: string): boolean {
  const tokens = output.split('\0');
  for (const item of tokens) {
    if (item.length < 4) continue;
    const xy = item.slice(0, 2);
    if (xy !== '??' && (xy[0] !== ' ' || xy[1] !== ' ')) return true;
  }
  return false;
}

/** Adds tracked, dirty child worktrees to a diff without entering paths that resolve outside the parent repository. */
export async function withDirtySubmodules(
  transport: GitTransport & Pick<IServerTransport, 'files'>,
  dirPath: string,
  git: ReadGit,
  result: GitDiffResult,
  childGitFor: ChildGit,
  treeRef = 'HEAD',
  timeoutMs = SUBMODULE_BUDGET_MS,
  rootStatusOutput?: string,
): Promise<GitDiffResult> {
  const original = result;
  const updated: GitDiffResult = { ...result, files: result.files.map((file) => ({ ...file, hunks: file.hunks.map((hunk) => ({ ...hunk, lines: [...hunk.lines] })) })) };
  const started = Date.now();
  const remaining = () => Math.max(1, timeoutMs - (Date.now() - started));
  const ops = transport.files();
  const api = pathApiFor(ops.platform);
  const run = (...args: string[]) => git(...args);
  try {
    const rootResult = await run('rev-parse', '--show-toplevel');
    if (rootResult.exitCode !== 0) throw new Error(rootResult.stderr.trim() || `exit ${rootResult.exitCode}`);
    const root = normalizeGitPath(ops.platform, rootResult.stdout);
    const rootGit = childGitFor(root, remaining).git;
    const modulesFile = api.join(root, '.gitmodules');
    const modulesResult = await rootGit('config', '--no-includes', '--null', '--file', modulesFile, '--get-regexp', '^submodule\\..*\\.path$');
    if (modulesResult.exitCode === 1) return result;
    if (modulesResult.exitCode !== 0) throw new Error(modulesResult.stderr.trim() || `exit ${modulesResult.exitCode}`);
    const paths = gitmodulesPaths(modulesResult.stdout);
    if (!paths.size) return result;
    const specs = [...paths].map((path) => `:(literal)${path}`);
    const [indexResult, treeResult, commonResult] = await Promise.all([
      rootGit('ls-files', '--stage', '-z', '--', ...specs),
      rootGit('ls-tree', '-z', treeRef, '--', ...specs),
      rootGit('rev-parse', '--git-common-dir'),
    ]);
    for (const [what, response] of [['gitlinks', indexResult], ['comparison tree', treeResult], ['git common dir', commonResult]] as const) {
      if (response.exitCode !== 0) throw new Error(`${what}: ${response.stderr.trim() || `exit ${response.exitCode}`}`);
    }
    const indexedLinks = gitlinkPaths(indexResult.stdout);
    const treeLinks = gitlinkPaths(treeResult.stdout, true);
    const candidates = [...new Set([...indexedLinks.keys(), ...treeLinks.keys()])].filter((path) => paths.has(path));
    const candidateCount = candidates.length;
    if (candidateCount > MAX_SUBMODULES) updated.truncated = true;
    const commonRaw = commonResult.stdout.trim();
    const commonDir = api.isAbsolute(commonRaw) ? commonRaw : api.resolve(root, commonRaw);
    const [realCommon, realRoot] = await Promise.all([ops.realpath(commonDir), ops.realpath(root)]);
    const rootStates = new Map<string, string>();
    for (const item of (rootStatusOutput ?? '').split('\0')) {
      if (item.length >= 4) rootStates.set(item.slice(3), item.slice(0, 2));
    }
    let cursor = 0;
    let exceeded = false;
    const worker = async () => {
      while (true) {
        const position = cursor++;
        if (position >= Math.min(candidateCount, MAX_SUBMODULES)) return;
        if (Date.now() - started >= timeoutMs) { exceeded = true; return; }
        const relative = candidates[position];
        const indexHash = indexedLinks.get(relative);
        const oldHash = treeLinks.get(relative);
        const segments = relative.split('/');
        if (!relative || api.isAbsolute(relative) || segments.some((part) => !part || part === '.' || part === '..')) continue;
        const childPath = api.join(root, ...segments);
        let safe = true;
        try {
          for (let i = 1; i <= segments.length; i++) {
            const component = api.join(root, ...segments.slice(0, i));
            const stat = await ops.stat(component, { followLinks: false });
            if (!stat || stat.kind === 'symlink' || (i < segments.length && stat.kind !== 'directory')) { safe = false; break; }
            if (i === segments.length) {
              const realChild = await ops.realpath(childPath);
              if (!isHostPathContained(ops.platform, { target: realChild, allowedRoot: realRoot })) safe = false;
            }
          }
        } catch (err) {
          console.warn(`Could not inspect submodule ${relative}: ${err instanceof Error ? err.message : String(err)}`);
          safe = false;
        }
        let currentHash = indexHash;
        let dirty = false;
        if (safe) {
          // Validate a .git indirection before starting Git: Git would otherwise read an arbitrary external repository.
          try {
            const metadataPath = api.join(childPath, '.git');
            const metadata = await ops.stat(metadataPath, { followLinks: false });
            if (!metadata || metadata.kind === 'symlink') safe = false;
            else {
              let declaredGitDir: string;
              if (metadata.kind === 'directory') declaredGitDir = await ops.realpath(metadataPath);
              else if (metadata.kind === 'file') {
                const raw = (await ops.read(metadataPath, { maxBytes: 16_384 })).data.toString('utf8');
                const match = /^gitdir:\s*(.+?)\s*$/m.exec(raw);
                if (!match) safe = false;
                const declared = match ? (api.isAbsolute(match[1]) ? match[1] : api.resolve(childPath, match[1])) : '';
                declaredGitDir = safe ? await ops.realpath(declared) : '';
              } else { safe = false; declaredGitDir = ''; }
              if (safe && !isHostPathContained(ops.platform, { target: declaredGitDir, allowedRoot: realCommon })
                && !isHostPathContained(ops.platform, { target: declaredGitDir, allowedRoot: await ops.realpath(childPath) })) safe = false;
            }
          } catch (err) {
            console.warn(`Could not inspect submodule git directory ${relative}: ${err instanceof Error ? err.message : String(err)}`);
            safe = false;
          }
        }
        if (safe) {
          const protectedChild = childGitFor(childPath, remaining);
          const childGit = protectedChild.git;
          try {
            await protectedChild.loadFilterOverrides();
            const identity = await childGit('rev-parse', '--is-inside-work-tree', '--absolute-git-dir', 'HEAD');
            const [inside, rawGitDir, headHash] = identity.stdout.trim().split(/\r?\n/);
            if (identity.exitCode === 0 && inside === 'true' && rawGitDir && headHash) {
              const childGitDir = await ops.realpath(normalizeGitPath(ops.platform, rawGitDir));
              if (isHostPathContained(ops.platform, { target: childGitDir, allowedRoot: realCommon })
                || isHostPathContained(ops.platform, { target: childGitDir, allowedRoot: await ops.realpath(childPath) })) {
                currentHash = headHash;
                try {
                  const status = await childGit('status', '--porcelain', '-z', '-uno', '--ignore-submodules=all');
                  if (status.exitCode !== 0) throw new Error(status.stderr.trim() || `exit ${status.exitCode}`);
                  dirty = hasTrackedChanges(status.stdout);
                } catch (err) {
                  console.warn(`Could not inspect submodule status ${relative}: ${err instanceof Error ? err.message : String(err)}`);
                }
              }
            }
          } catch (err) {
            if (Date.now() - started >= timeoutMs) exceeded = true;
            console.warn(`Could not inspect submodule ${relative}: ${err instanceof Error ? err.message : String(err)}`);
          }
        }
        if (oldHash === currentHash && !dirty) continue;
        if (!oldHash && !currentHash) continue;
        const status: FileDiff['status'] = !oldHash ? 'A' : !currentHash ? 'D' : 'M';
        const xy = rootStates.get(relative);
        const group = dirty || (xy !== undefined && xy[1] !== ' ') || indexHash !== currentHash
          ? 'unstaged'
          : (xy !== undefined && xy[0] !== ' ') || (indexHash === currentHash && oldHash !== indexHash) ? 'staged' : 'unstaged';
        const lines: FileDiff['hunks'][number]['lines'] = [];
        if (oldHash) lines.push({ type: 'del', content: `Subproject commit ${oldHash}`, oldLine: 1, newLine: null });
        if (currentHash) lines.push({ type: 'add', content: `Subproject commit ${currentHash}${dirty ? '-dirty' : ''}`, oldLine: null, newLine: 1 });
        updated.files.push({
          file: relative, status, additions: currentHash ? 1 : 0, deletions: oldHash ? 1 : 0, isBinary: false, group,
          hunks: [{ oldStart: 1, oldLines: oldHash ? 1 : 0, newStart: 1, newLines: currentHash ? 1 : 0, header: `@@ -${oldHash ? 1 : 0}${oldHash ? '' : ',0'} +${currentHash ? 1 : 0}${currentHash ? '' : ',0'} @@`, lines }],
        });
      }
    };
    await Promise.all(Array.from({ length: Math.min(CONCURRENCY, candidateCount, MAX_SUBMODULES) }, worker));
    exceeded ||= Date.now() - started >= timeoutMs;
    if (exceeded || candidateCount > MAX_SUBMODULES) {
      updated.truncated = true;
      console.warn(`Dirty submodule inspection truncated in ${dirPath}: ${exceeded ? '10 second time limit' : '50 submodule limit'}`);
    }
    sortFiles(updated.files);
    return updated;
  } catch (err) {
    console.warn(`Could not inspect dirty submodules in ${dirPath}: ${err instanceof Error ? err.message : String(err)}`);
    return original;
  }
}
