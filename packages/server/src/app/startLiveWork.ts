import type { FastifyInstance } from 'fastify';
import { hostRunsTmux } from '../modules/servers/muxKinds';
import { RecoverStuckTasksUseCase } from '../modules/tasks/recovery/RecoverStuckTasksUseCase';
import { scheduleStartupRecovery } from '../modules/tasks/recovery/scheduleStartupRecovery';
import type { Wiring } from './wiring';

const PERIODIC_RECOVERY_MS = 5 * 60_000;

/**
 * The startup work that acts on what is already running (panes, agents, hosts): linked-session cleanup, task recovery, agent
 * and harness updates, watchdogs. After an upgrade it waits until the upgrade is confirmed, because an earlier version would
 * not know what had been done.
 */
export function startLiveWork(app: FastifyInstance, wiring: Wiring): void {
  cleanLinkedSessions(app, wiring);
  recoverTasks(app, wiring);
  recoverConversations(app, wiring);
  updateAgents(app, wiring);
  updateHarnesses(app, wiring);
  wiring.messages.dispatcher.start();
}

/**
 * The headless conversations whose runners outlived the hub, and after them the workflow steps they carry out (then the
 * fires of automations and the clock that makes them), the held answers and the answers to hand to conversations. All are taken up also when the conversations could not all be: each
 * row then says what became of it.
 */
function recoverConversations(app: FastifyInstance, wiring: Wiring): void {
  const recovered = wiring.sessions.recover()
    .catch((err) => { app.log.warn(`Recovery of conversations failed: ${err}`); });
  void recovered
    .then(() => wiring.stepExecution.recover())
    .catch((err) => { app.log.warn(`Recovery of workflow steps failed: ${err}`); })
    // Also after a failed recovery: each fire is decided by what its run says.
    .then(() => {
      wiring.automationSchedule.start();
      wiring.automationIssueWatch.start();
      wiring.automationFires.start();
    });
  void recovered
    .then(() => wiring.heldAnswers.start())
    .catch((err) => { app.log.warn(`Recovery of held answers failed: ${err}`); });
  void recovered
    .then(() => wiring.actionDelivery.start())
    .catch((err) => { app.log.warn(`Delivery of answers could not be started: ${err}`); });
}

/** Linked sessions leaked by an earlier run. */
function cleanLinkedSessions(app: FastifyInstance, wiring: Wiring): void {
  for (const srv of wiring.serverRepo.findAll().filter(hostRunsTmux)) {
    wiring.tmuxClient.cleanupLinkedSessions(srv).then((n) => {
      if (n > 0) app.log.info(`Startup GC: cleaned ${n} linked session(s) on ${srv.name}`);
    }).catch(() => {});
  }
}

function recoverTasks(app: FastifyInstance, wiring: Wiring): void {
  const recoverStuckTasks = new RecoverStuckTasksUseCase(
    wiring.taskRepo,
    wiring.unitRepo,
    wiring.serverRepo,
    wiring.projectRepo,
    wiring.projectServerRepo,
    wiring.logRepo,
    wiring.muxDriverRegistry,
    wiring.executeTaskUseCase,
    wiring.agentTurnRepo,
    app.log,
    wiring.unitTypeLoader,
    wiring.windowRepo,
    wiring.taskTempFiles,
  );
  // tmux tasks are recovered at once; misao tasks need the daemon, so recovery runs once more on its first connect (only the tasks the first run skipped).
  void scheduleStartupRecovery(
    {
      recover: () => recoverStuckTasks.run().catch((err) => { app.log.warn(`Startup recovery failed: ${err}`); }),
      recoverSkipped: () => recoverStuckTasks.runSkippedForDaemon().catch((err) => { app.log.warn(`Startup recovery of misao tasks failed: ${err}`); }),
      hasPending: () => recoverStuckTasks.hasPendingForDaemon(),
    },
    wiring.misao.connection,
  );
  setInterval(() => {
    // A rollback that began after the start stops recovery too.
    if (wiring.confirmationGate.blockedReason() !== null) return;
    recoverStuckTasks.runPeriodic(wiring.executeTaskUseCase.getRunning()).catch((err) => {
      app.log.warn(`Periodic stuck task recovery failed: ${err}`);
    });
  }, PERIODIC_RECOVERY_MS);
}

function updateAgents(app: FastifyInstance, wiring: Wiring): void {
  wiring.agentUpdater.checkAllServers().then((results) => {
    for (const r of results) {
      if (r.status === 'updated') app.log.info(`Agent updated on ${r.name} → ${r.currentVersion}`);
      else if (r.status === 'deferred') app.log.info(`Agent update deferred on ${r.name}: ${r.message}`);
      else if (r.status === 'error') app.log.warn(`Agent update error on ${r.name}: ${r.message}`);
      if (r.hostError) app.log.warn(`Could not record the host of agent server ${r.name}: ${r.hostError}`);
    }
  }).catch(() => {}).finally(() => {
    // After the start-up version check, which brings back an agent that is down by itself: the two never try at once.
    wiring.agentRecoveryWatchdog.start();
    wiring.localMisaoWatchdog?.start();
  });
}

function updateHarnesses(app: FastifyInstance, wiring: Wiring): void {
  wiring.harnessUpdater.checkAllServers().then((results) => {
    for (const r of results) {
      if (r.status === 'updated') app.log.info(`Harness updated on ${r.name}`);
      else if (r.status === 'skipped') app.log.info(`Harness update skipped on ${r.name}: ${r.message}`);
      else if (r.status === 'error') app.log.warn(`Harness update error on ${r.name}: ${r.message}`);
    }
  }).catch(() => {});
}
