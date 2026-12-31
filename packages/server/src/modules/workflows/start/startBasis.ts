import { resolveInputPolicy, type IProjectServerRepository } from '../../projects/ProjectServer';
import type { SqliteRunRepository } from '../../runs/SqliteRunRepository';
import type { IServerRepository } from '../../servers/Server';
import type { ITaskRepository } from '../../tasks/Task';
import type { SqliteThreadRepository } from '../../threads/SqliteThreadRepository';
import { canonicalJson } from '../snapshot/fingerprint';

export interface StartBasisDeps {
  tasks: Pick<ITaskRepository, 'findThreadTask'>;
  serverRepo: IServerRepository;
  projectServerRepo: IProjectServerRepository;
  threads: Pick<SqliteThreadRepository, 'find'>;
  runs: Pick<SqliteRunRepository, 'latest' | 'batchOwner'>;
}

/**
 * What the checks of a start rest on and a person can change while they are made (nothing of which takes the thread's
 * lock), as one text to compare: the thread's project and trust, the server, the project's registration on it, and of
 * each sub-thread a batch would take whether it is archived, held, or has had a run.
 */
export function startBasis(threadId: number, serverName: string, itemIds: readonly number[], deps: StartBasisDeps): string {
  const task = deps.tasks.findThreadTask(threadId);
  const server = deps.serverRepo.findByName(serverName);
  const registered = task && task.projectId !== null ? deps.projectServerRepo.find(task.projectId, serverName) : null;
  return canonicalJson({
    items: itemIds.map((id) => {
      const latest = deps.runs.latest(id);
      return {
        archivedAt: deps.threads.find(id)?.archivedAt, owner: deps.runs.batchOwner(id),
        run: latest && { id: latest.id, status: latest.status, working: latest.working },
      };
    }),
    task: task && { projectId: task.projectId, inputTrust: task.inputTrust },
    server: server && {
      type: server.type, host: server.host, sshHost: server.sshHost, agentPort: server.agentPort,
      isolationIntent: server.isolationIntent,
    },
    inputPolicy: resolveInputPolicy(registered),
    registered: registered && {
      workingDirectory: registered.workingDirectory, branch: registered.branch, distributeCode: registered.distributeCode,
      distributionRepositoryId: registered.distributionRepositoryId,
    },
  });
}
