import type { IServerRepository } from '../servers/Server';
import type { TransportFactory } from '../servers/transport/TransportFactory';
import type { StepsHold } from './Run';
import { RunWorktreeKeptError, StepsStillRunningError } from './runEngine';

export interface StepsWorkDeps {
  serverRepo: Pick<IServerRepository, 'findByName'>;
  transportFactory: Pick<TransportFactory, 'getTransport'>;
}

/**
 * Asked by every way a Unit goes to work on a task (execute, an approval, a follow-up, a resume, a restore) before
 * anything is written or made: not beside a workflow partner that may still be at work, and not over a worktree a
 * workflow run left.
 */
export async function assertUnitMayWork(taskId: number, hold: StepsHold, { serverRepo, transportFactory }: StepsWorkDeps): Promise<void> {
  if (hold.unstopped > 0) throw new StepsStillRunningError(taskId);
  const { worktree } = hold;
  const server = worktree ? serverRepo.findByName(worktree.serverName) : null;
  if (worktree && server && await transportFactory.getTransport(server).files().stat(worktree.path) !== null) {
    throw new RunWorktreeKeptError(taskId, worktree.path);
  }
}
