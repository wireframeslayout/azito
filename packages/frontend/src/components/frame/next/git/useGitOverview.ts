import type { RouteResponse } from '@azito/contract';
import type { HostPathApi } from '@azito/shared';
import { useContext, useEffect, useRef, useState } from 'react';
import { callApiWithStatusAt } from '../../../../api/contractClient';
import { findByPath } from '../../../../lib/serverPath';
import type { DiffResponse } from '../../../diff/types';
import { ThreadActivityContext } from '../../../threads/activity/threadActivityContext';
import { useSectionRead, useWorkEnded } from '../../../threads/activity/useThreadActivity';
import type { PlaceOwner } from '../../../threads/useThreadPlace';
import {
  changedFiles, isDefaultBranch, isUnknownRevision, isWorktreePlace, okBody, pickPull, readMergeBase, readServerRow, Refused, repositoryOf,
  type ChangedFile, type ProjectServer, type Pull,
} from './gitOverview';

type Commit = RouteResponse<'GET /api/servers/:name/git/commits'>[number];
type Worktrees = RouteResponse<'GET /api/servers/:name/git/worktrees'>;
type Pulls = RouteResponse<'GET /api/projects/:id/remote-pulls'>;
type Project = RouteResponse<'GET /api/projects/:id'>;

export type PullState =
  | { kind: 'found'; pull: Pull }
  /** `notSearched`: a detached or default branch. */
  | { kind: 'none' | 'notSearched' | 'noRepository' | 'unavailable' | 'unknownHead' };

export interface GitOverview {
  /** `name` null: not on a branch; `head` is its commit where the worktree list says it. */
  branch: { name: string | null; head: string | null };
  base: string | null;
  /** The project's default branch, where the folder's server has none of that name. */
  missingBase: string | null;
  pull: PullState;
  files: ChangedFile[];
  truncated: boolean;
  commits: Commit[];
}

export interface GitTarget {
  owner: PlaceOwner;
  projectId: number;
  serverName: string;
  path: string;
  api: HostPathApi;
}

async function readPull(project: Project, row: ProjectServer | undefined, branch: string | null, fresh: boolean): Promise<PullState> {
  if (branch === null || isDefaultBranch(branch, project.defaultBranch)) return { kind: 'notSearched' };
  const repository = repositoryOf(project.repositories, row);
  if (!repository) return { kind: 'noRepository' };
  const query = `repo_id=${repository.id}&state=all&per_page=100${fresh ? '&fresh=1' : ''}`;
  try {
    const { pullRequests } = await okBody<Pulls>(
      callApiWithStatusAt('GET /api/projects/:id/remote-pulls', `/projects/${project.id}/remote-pulls?${query}`),
    );
    const pull = pickPull(pullRequests, branch);
    if (pull === null) return { kind: 'none' };
    return pull === 'unknownHead' ? { kind: 'unknownHead' } : { kind: 'found', pull };
  } catch {
    // Said on its own row: the rest does not wait on the provider being there.
    return { kind: 'unavailable' };
  }
}

function readDiff(server: string, place: Record<string, string>, range: Record<string, string>): Promise<DiffResponse> {
  return okBody<DiffResponse>(callApiWithStatusAt('GET /api/servers/:name/git/diff', `/servers/${server}/git/diff?${new URLSearchParams({ ...place, ...range })}`));
}

const againstBase = (base: string): Record<string, string> => ({ scope: 'base', base, includeUncommitted: 'true', untracked: '1' });
const UNCOMMITTED: Record<string, string> = { scope: 'uncommitted' };

interface Changes {
  base: string | null;
  missingBase: string | null;
  diff: DiffResponse;
}

/**
 * The changes of a project's folder against the project's default branch. A folder that is on that branch has no base to
 * be compared with, and one whose server has no such branch is said so: both show what is not committed.
 */
async function readProjectChanges(server: string, place: Record<string, string>, defaultBranch: string | null | undefined): Promise<Changes> {
  const uncommitted = await readDiff(server, place, UNCOMMITTED);
  if (!defaultBranch || uncommitted.headBranch === defaultBranch) return { base: null, missingBase: null, diff: uncommitted };
  try {
    return { base: defaultBranch, missingBase: null, diff: await readDiff(server, place, againstBase(defaultBranch)) };
  } catch (error) {
    if (!isUnknownRevision(error, defaultBranch)) throw error;
    return { base: null, missingBase: defaultBranch, diff: uncommitted };
  }
}

async function readOverview(target: GitTarget, fresh: boolean, onBranch: (branch: GitOverview['branch']) => void): Promise<GitOverview> {
  const { owner, projectId, serverName, path, api } = target;
  const server = encodeURIComponent(serverName);
  const { row, threadBase } = owner.kind === 'thread'
    ? await readMergeBase(owner.thread.id, projectId, serverName, path, api).then((found) => ({ row: found.row, threadBase: found.base }))
    : { row: await readServerRow(projectId, serverName), threadBase: null };
  const place: Record<string, string> = isWorktreePlace(row, path, api) ? { path, worktree: '1' } : { path };
  // Started only now: what is under way has to be waited for below, or its failure would be nobody's.
  const projectRead = okBody<Project>(callApiWithStatusAt('GET /api/projects/:id', `/projects/${projectId}`));
  const changes = owner.kind === 'thread'
    ? readDiff(server, place, threadBase ? againstBase(threadBase) : UNCOMMITTED).then((diff): Changes => ({ base: threadBase, missingBase: null, diff }))
    : projectRead.then((project) => readProjectChanges(server, place, project.defaultBranch));
  const commitsOf = (base: string | null) => okBody<Commit[]>(callApiWithStatusAt('GET /api/servers/:name/git/commits', `/servers/${server}/git/commits?${new URLSearchParams(base ? { ...place, base } : place)}`));
  const [project, { base, missingBase, diff }, commits, listed] = await Promise.all([
    projectRead,
    changes,
    changes.then(({ base }) => commitsOf(base)),
    // Only for the commit of a detached head: without the list, the diff still names the branch.
    okBody<Worktrees>(callApiWithStatusAt('GET /api/servers/:name/git/worktrees', `/servers/${server}/git/worktrees?project_id=${projectId}&counts=0`))
      .then(({ worktrees }) => {
        const found = findByPath(api, worktrees, path);
        // Said at once: the changes of a large tree take longer.
        if (found) onBranch({ name: found.branch, head: found.head });
        return found;
      }, () => null),
  ]);
  const branch = listed
    ? { name: listed.branch, head: listed.head }
    : { name: diff.headBranch === 'HEAD' ? null : diff.headBranch, head: null };
  return {
    branch,
    base,
    missingBase,
    pull: await readPull(project, row, branch.name, fresh),
    files: changedFiles(diff.files),
    truncated: diff.truncated === true,
    commits,
  };
}

/**
 * What the Git view shows of one place, read when it is opened and when asked; also when work of a thread ends, or when
 * the view of a project is seen again. Null `target`: there is no place yet, and nothing is asked for.
 */
export function useGitOverview(owner: PlaceOwner, target: GitTarget | null, isVisible: boolean) {
  const host = useContext(ThreadActivityContext);
  if (owner.kind === 'thread' && !host) throw new Error('A git tab outside a thread');
  const fresh = useRef(false);
  const wanted = target ? [target.owner.kind === 'thread' ? target.owner.thread.id : 'project', target.projectId, target.serverName, target.path].join('\n') : '';
  // A place found while the tab is not seen is read once it is.
  const seen = useRef('');
  if (isVisible) seen.current = wanted;
  const key = seen.current === wanted ? wanted : '';
  const [early, setEarly] = useState<{ key: string; branch: GitOverview['branch'] } | null>(null);
  const read = useSectionRead<GitOverview | null>(key, isVisible, async () => {
    if (!target || !key) return { status: 200, body: null };
    const asked = fresh.current;
    fresh.current = false;
    try {
      return { status: 200, body: await readOverview(target, asked, (branch) => setEarly({ key, branch })) };
    } catch (error) {
      if (error instanceof Refused) return { status: error.status, body: error.body };
      throw error;
    }
  }, { poll: false, idle: !key });
  useWorkEnded(owner.kind === 'thread' ? host : null, read.request);
  // Nothing tells a project's screen that work has ended: it is read again each time it is seen again.
  const wasVisible = useRef(isVisible);
  useEffect(() => {
    if (owner.kind === 'project' && isVisible && !wasVisible.current && (read.data || read.error)) read.request();
    wasVisible.current = isVisible;
  }, [isVisible]);
  return {
    data: read.data,
    /** The branch of the place, as soon as it is known. */
    branch: early?.key === key ? early.branch : null,
    error: read.error,
    reading: read.reading !== 0,
    reload: () => {
      fresh.current = true;
      read.refresh();
    },
  };
}
