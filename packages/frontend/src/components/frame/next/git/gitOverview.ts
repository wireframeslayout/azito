import type { RouteResponse } from '@azito/contract';
import type { HostPathApi } from '@azito/shared';
import { callApiWithStatusAt } from '../../../../api/contractClient';
import { refusalOf } from '../../../chat/sessionErrors';
import type { FileDiff } from '../../../diff/types';

/** Changed files shown in the Git tab; the rest are counted. */
export const FILE_LIMIT = 300;

export type Run = RouteResponse<'GET /api/tasks/:id/runs'>[number];
export type ProjectServer = RouteResponse<'GET /api/projects/:id/servers'>[number];
export type Pull = RouteResponse<'GET /api/projects/:id/remote-pulls'>['pullRequests'][number];

export interface Repository {
  id: number;
}

/** A request that was refused: its answer is handed on as it is. */
export class Refused extends Error {
  constructor(readonly status: number, readonly body: unknown) {
    super(refusalOf(body)?.error ?? `HTTP ${status}`);
  }
}

export async function okBody<T>(asked: Promise<{ status: number; body: unknown }>): Promise<T> {
  const { status, body } = await asked;
  if (status !== 200) throw new Refused(status, body);
  return body as T;
}

/** The base of the thread's latest run when that run was in this place, else the branch of the project's server. */
export function mergeBaseOf(runs: readonly Run[], row: ProjectServer | undefined, serverName: string, path: string, api: HostPathApi): string | null {
  const latest = runs.at(-1);
  const isHere = latest?.serverName === serverName && !!latest.worktreePath && api.samePath(latest.worktreePath, path);
  return (isHere && latest.baseBranch) || row?.branch || null;
}

export async function readServerRow(projectId: number, serverName: string): Promise<ProjectServer | undefined> {
  const rows = await okBody<ProjectServer[]>(callApiWithStatusAt('GET /api/projects/:id/servers', `/projects/${projectId}/servers`));
  return rows.find((candidate) => candidate.serverName === serverName);
}

/** Git's own words (the hub runs it in the C locale) for a branch it has none of. */
export function isUnknownRevision(error: unknown, revision: string): boolean {
  return error instanceof Refused && error.message.trim().endsWith(`Not a valid object name ${revision}`);
}

export async function readMergeBase(threadId: number, projectId: number, serverName: string, path: string, api: HostPathApi) {
  const [runs, row] = await Promise.all([
    okBody<Run[]>(callApiWithStatusAt('GET /api/tasks/:id/runs', `/tasks/${threadId}/runs`)),
    readServerRow(projectId, serverName),
  ]);
  return { base: mergeBaseOf(runs, row, serverName, path, api), row };
}

/** The repository the server hands code out from, else the project's first one (as the hub picks it). */
export function repositoryOf<R extends Repository>(repositories: readonly R[], row: ProjectServer | undefined): R | null {
  const chosen = row?.distributionRepositoryId;
  return (chosen == null ? repositories[0] : repositories.find((repository) => repository.id === chosen)) ?? null;
}

export function isDefaultBranch(branch: string, defaultBranch: string | null | undefined): boolean {
  return branch === defaultBranch || branch === 'main' || branch === 'master';
}

/**
 * The pull request of this repository's branch: an open one first, then the newest. `unknownHead`: only ones of which the
 * provider did not say where the head is.
 */
export function pickPull(pulls: readonly Pull[], branch: string): Pull | 'unknownHead' | null {
  const named = pulls.filter((pull) => pull.headBranch === branch && pull.fromFork !== true);
  const own = named.filter((pull) => pull.fromFork === false).sort((a, b) =>
    Number(b.state === 'open') - Number(a.state === 'open') || Date.parse(b.createdAt) - Date.parse(a.createdAt));
  return own[0] ?? (named.length > 0 ? 'unknownHead' : null);
}

export function isWebUrl(url: string): boolean {
  return /^https?:\/\//i.test(url);
}

export interface ChangedFile extends Pick<FileDiff, 'file' | 'status' | 'additions' | 'deletions' | 'isBinary'> {
  /** Not tracked by git yet: it is in the diff of the uncommitted changes only. */
  untracked: boolean;
}

export function changedFiles(diff: readonly FileDiff[]): ChangedFile[] {
  return diff.map(({ file, status, additions, deletions, isBinary, group }) =>
    ({ file, status, additions, deletions, isBinary, untracked: group === 'untracked' }));
}

/** What a place that cannot be read as a working tree is called, by the hub's code. */
export const WORKTREE_PROBLEMS: Record<string, string | undefined> = {
  worktree_gone: 'threadGit.gone',
  worktree_unverified: 'threadGit.unverified',
};

/** Whether a folder of a project is a working tree chosen beside its working folder. */
export function isWorktreePlace(row: ProjectServer | undefined, path: string, api: HostPathApi): boolean {
  return !row?.workingDirectory || !api.samePath(row.workingDirectory, path);
}
