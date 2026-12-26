import Fastify, { type FastifyInstance } from 'fastify';

import { resolveDataDir, getLegacyPaths } from './shared/dataDir';
import { getBundleRoot, getReleaseInfo } from './shared/releaseInfo';
import { migrateDataIfNeeded } from './shared/dataMigration';
import { initSecretBox } from './shared/crypto/SecretBox';
import { initVapidKeyManager } from './modules/notifications/push/VapidKeyManager';
import { openDatabase } from './shared/db/Database';
import { resolveUiToken, resolveWebhookToken } from './shared/uiToken';
import { buildWiring } from './app/wiring';
import { buildServer } from './app/buildServer';
import { resolvePublicUrl } from './app/resolvePublicUrl';
import { TaskTempFiles } from './shared/os/taskTempFiles';
import { updateCliWrapper } from './modules/system/generation/cliWrapper';
import { startLiveWork } from './app/startLiveWork';
import { openHubDatabase } from './app/openHubDatabase';
import { resolveListenConfig } from './app/listenConfig';
import { recoverInterruptedIsolationCleanup } from './modules/servers/recoverInterruptedIsolationCleanup';
import { writeHubCanary } from './modules/servers/hubCanary';
import { AgentEventStream } from './modules/servers/transport/AgentEventStream';
import { invalidateSessionCache } from './modules/tmux/routes/sessions';
import { resolveCurrentHostEnv } from './shared/os/hostEnv';
import { createSecretFileGuard } from './shared/os/secretFileGuard';
import { tokenCommand } from './cli/tokenCommand';
import { authDoctorCommand } from './cli/authDoctorCommand';
import { misaoCommand } from './cli/misaoCommand';
import { serviceCommand } from './cli/serviceCommand';
import { dbCommand } from './cli/dbCommand';
import { loadHubDataEnv } from './cli/loadHubEnv';
import { rollbackCommand } from './cli/rollbackCommand';
import { initEnvCommand } from './cli/initEnvCommand';
import { clientCommand } from './cli/clientCommand';
import { pairCommand } from './cli/pairCommand';
import { hostRunsTmux } from './modules/servers/muxKinds';
import { runUpdate } from './modules/system/updateScript';
import { serializeRequestForLog } from './shared/redactUrlSecrets';
import { startHubExitWithParent, takeExitWithPid } from './app/hubExitWithParent';

function refreshCliWrapper(app: FastifyInstance, homeDir: string, platform: NodeJS.Platform): void {
  const bundleRoot = getBundleRoot();
  if (bundleRoot === null) return;
  try {
    const state = updateCliWrapper({ platform, homeDir, bundleRoot });
    if (state === 'outdated') app.log.info('The `azito` command was brought up to date');
    if (state === 'unrecognized') app.log.warn('The `azito` command is not one AZITO wrote, so it was left as it is: see "Database generations" in docs/*/install-and-update.md');
  } catch (err) {
    app.log.warn(`Could not bring the \`azito\` command up to date: ${(err as Error).message}`);
  }
}

// ─── Graceful shutdown ───

const SHUTDOWN_HARD_CAP_MS = 8000;
/** How long shutdown waits for an agent restart that has begun: inside the hard cap, with room for app.close(). */
const RECOVERY_DRAIN_MS = 4000;

// ─── Bootstrap ───

async function main(): Promise<void> {
  const hostEnv = resolveCurrentHostEnv();
  const secretFileGuard = createSecretFileGuard(hostEnv.platform, process.env);
  if (process.argv[2] === 'token') {
    await tokenCommand(process.argv.slice(3), hostEnv.homeDir, secretFileGuard);
    return;
  }

  if (process.argv[2] === 'client') {
    await clientCommand(process.argv.slice(3), secretFileGuard);
    return;
  }

  if (process.argv[2] === 'pair') {
    await pairCommand(process.argv.slice(3), secretFileGuard);
    return;
  }

  if (process.argv[2] === 'misao') {
    await misaoCommand(process.argv.slice(3), hostEnv, secretFileGuard);
    return;
  }

  if (process.argv[2] === 'init-env') {
    initEnvCommand(process.argv.slice(3), secretFileGuard);
    return;
  }

  if (process.argv[2] === 'service') {
    await serviceCommand(process.argv.slice(3), hostEnv, { bundleRoot: getBundleRoot(), pid: process.pid, secretFileGuard });
    return;
  }

  if (process.argv[2] === 'db') {
    loadHubDataEnv();
    await dbCommand(process.argv.slice(3), hostEnv, secretFileGuard, getBundleRoot());
    return;
  }

  if (process.argv[2] === 'rollback') {
    loadHubDataEnv();
    await rollbackCommand(process.argv.slice(3), hostEnv, secretFileGuard, { bundleRoot: getBundleRoot(), pid: process.pid, secretFileGuard });
    return;
  }

  if (process.argv[2] === 'auth' && process.argv[3] === 'doctor') {
    // Fix 1 (Issue #28 third-party review, Important): `authDoctorCommand`'s
    // task-owned-window check (checkTaskOwnedWindowsBeforeScopedAuth) reads
    // `servers.agent_token` and decrypts it via SecretBox's `open()` — but
    // `auth doctor` used to skip straight past the normal startup sequence
    // (resolveDataDir/migrateDataIfNeeded/initSecretBox happen further down,
    // AFTER this dispatch returns), so on any DB with an encrypted (`v1.*`)
    // agent token, `open()` throws "SecretBox not initialized" and crashes
    // the entire doctor run instead of reporting a single check's result.
    // Run the same data-dir resolution + migration + SecretBox init the
    // normal server startup does (but nothing heavier — no DB open, no
    // Fastify) so decryption has a key to work with.
    const doctorPaths = resolveDataDir(secretFileGuard);
    await migrateDataIfNeeded(doctorPaths, getLegacyPaths(), secretFileGuard);
    initSecretBox(doctorPaths.masterKey, secretFileGuard);
    await authDoctorCommand(hostEnv, secretFileGuard, TaskTempFiles.fromHostEnv(hostEnv));
    return;
  }

  if (process.argv[2] === '--version') {
    const release = getReleaseInfo();
    console.log(release?.version ?? 'dev');
    return;
  }

  if (process.argv[2] === 'update-run') {
    await runUpdate(process.argv.slice(3), hostEnv, secretFileGuard);
    // A step that was given up on (a download that stopped answering) may still hold a socket open: the run is over, so the process is too.
    process.exit(process.exitCode ?? 0);
  }

  const paths = resolveDataDir(secretFileGuard);
  const legacy = getLegacyPaths();

  const releaseInfo = getReleaseInfo();
  if (releaseInfo) {
    console.log(`[azito] Release mode: ${releaseInfo.version} (${releaseInfo.commit}, hash: ${releaseInfo.bundleHash})`);
    console.log(`[azito] Data directory: ${paths.dir}`);
  }


  // Isolation doctor FS-boundary canary (Issue #29 review, Critical finding
  // 1): best-effort, write failure only warns — never blocks startup. See
  // hubCanary.ts's own doc comment.
  if (writeHubCanary(paths.dir) === null) {
    console.warn('[azito] Failed to write isolation-doctor FS-boundary canary — the FS-boundary check will report "unknown" for every agent server until the hub restarts with a writable data directory');
  }

  const { port: PORT, host: HOST } = resolveListenConfig(process.env);
  // Read once here (and removed from the environment, so that no child inherits it): the process a task-launched hub follows.
  const exitWithPid = takeExitWithPid(process.env);
  // Run lock, data from the old location, the generation. What it holds is held until the process ends.
  const data = await openHubDatabase({ paths, legacy, hostEnv, secretFileGuard, listen: { host: HOST, port: PORT }, exitWithPid });
  initVapidKeyManager(paths.vapidKeys, secretFileGuard);
  const db = openDatabase(data.dbPath, { secretFileGuard });
  const uiToken = resolveUiToken(paths.uiToken, secretFileGuard);
  const webhookToken = resolveWebhookToken(paths.webhookToken, secretFileGuard);

  const app = Fastify({
    logger: {
      serializers: { req: serializeRequestForLog },
    },
  });
  if (HOST !== '127.0.0.1' && HOST !== '::1' && HOST !== 'localhost') {
    app.log.warn(
      `AZITO_BIND is set to a non-loopback address (${HOST}). Local tmux panes use` +
      ` http://127.0.0.1:${PORT} to reach the hub, which will fail when the hub does not` +
      ` listen on loopback. Consider removing AZITO_BIND and using 'tailscale serve' instead.`,
    );
  }
  const publicUrl = await resolvePublicUrl(PORT, HOST);

  const localUrl = `http://127.0.0.1:${PORT}`;
  const wiring = await buildWiring(db, publicUrl, localUrl, paths, uiToken, webhookToken, hostEnv, secretFileGuard, exitWithPid !== undefined, () => app.server.address());
  const { tmuxHookManager, agentEventStreams, misaoPaneStates } = await buildServer(app, wiring, PORT);

  app.log.info(`Public URL: ${publicUrl}`);

  // ─── Start ───

  await app.listen({ port: PORT, host: HOST });

  // Graceful shutdown: app.close() runs buildServer's onClose hook (browserSessionManager.stopAll +
  // tmux hook uninstall + agent event stream stop), then exits. A hard cap forces exit if close()
  // hangs (e.g. a stuck Chromium process), and a running flag ignores a second signal during shutdown.
  // This matters for tsx watch restarts on the hub too, since BrowserSession disables playwright's
  // own SIGTERM/SIGINT handlers (see BrowserSession.ts) — without this, a hub restart during an
  // active browser session would leave an orphaned Chromium process.
  let shuttingDown = false;
  const shutdown = (signal: NodeJS.Signals): void => {
    if (shuttingDown) return;
    shuttingDown = true;
    app.log.info(`Received ${signal}, shutting down gracefully`);
    const hardCap = setTimeout(() => {
      app.log.warn('Graceful shutdown exceeded hard cap, forcing exit');
      process.exit(0);
    }, SHUTDOWN_HARD_CAP_MS);
    hardCap.unref();
    // A restart of an agent that has begun is let finish (not cut between /End and /Run), within the hard cap.
    Promise.all([wiring.agentRecoveryWatchdog.drain(RECOVERY_DRAIN_MS), wiring.localMisaoWatchdog?.drain(RECOVERY_DRAIN_MS)]).catch(() => undefined).then(() => app.close()).then(() => process.exit(0)).catch(() => process.exit(0));
  };
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGHUP', () => shutdown('SIGHUP'));

  // A hub started by the Windows Task Scheduler task runs under `conhost.exe --headless`, and "End" (`azito stop`) ends only that
  // conhost: `run.ps1 -Service` names it in AZITO_HUB_EXIT_WITH_PID, and the hub shuts down when it is gone.
  startHubExitWithParent({
    hostEnv,
    pid: exitWithPid,
    onGone: (reason) => {
      app.log.info(`${reason}: shutting down`);
      shutdown('SIGTERM');
    },
    warn: (message) => app.log.warn(message),
    info: (message) => app.log.info(message),
  });

  // ─── Startup: recover a stranded isolation-cleanup pending marker ───
  // Synchronous/local-only (no remote side effects — see the function's own
  // doc comment for why it deliberately does not re-run cleanup itself), so
  // it runs before the loops below rather than fire-and-forget.
  {
    const recoveredCount = recoverInterruptedIsolationCleanup(wiring.serverRepo);
    if (recoveredCount > 0) {
      app.log.warn(`Startup recovery: marked ${recoveredCount} interrupted isolation-cleanup attempt(s) as failed (retry via a true->true PUT /api/servers/:name)`);
    }
  }

  // ─── Startup: install tmux hooks + connect agent event streams ───

  // A local server hosts both muxes, so it is in both selections; only its default mux is expected to answer.
  const allServers = wiring.serverRepo.findAll();
  const tmuxServers = allServers;

  // Not awaited: the daemon may come up later. Change events for a server installed while the daemon is down
  // start flowing as soon as the connection is established.
  const misao = wiring.misao;
  const localServers = allServers.filter((srv) => srv.type === 'local');
  void misao.connection.start().then(() => Promise.all([
    ...localServers.map((srv) => misao.driver.installChangeHooks(srv).catch((err) => {
      const message = `Change events for ${srv.name} are not active yet (will start when the misao daemon is reachable): ${err}`;
      if (srv.defaultMux === 'misao') app.log.warn(message); else app.log.debug(message);
    })),
    misaoPaneStates.start().catch((err) => {
      app.log.warn(`Activity events are not active yet (will start when the misao daemon is reachable): ${err}`);
    }),
  ]));

  // An agent server's misao is reached through its agent: it gets a node now when it uses misao (default mux, or a
  // misao window on record), and otherwise when the agent reports a daemon socket. Nothing here blocks startup.
  for (const srv of allServers.filter((s) => s.type === 'agent')) {
    const usesMisao = srv.defaultMux === 'misao' || wiring.windowRepo.findByServer(srv.name).some((w) => w.muxRef?.kind === 'misao');
    if (usesMisao) {
      misao.servers.ensureAgentNode(srv);
      continue;
    }
    void misao.servers.discoverAgentNode(srv).catch((err) => app.log.debug(`misao discovery on ${srv.name}: ${err}`));
  }

  for (const srv of allServers.filter((s) => !hostRunsTmux(s))) {
    app.log.info(`tmux is not used on ${srv.name}: its host (${srv.hostProfile?.platform}) has no tmux, so no hooks are installed and its windows run on misao`);
  }
  for (const srv of tmuxServers) {
    if (srv.type === 'local') {
      tmuxHookManager.install(srv).catch((err) => {
        const message = `Failed to install tmux hooks on ${srv.name}: ${err}`;
        if (srv.defaultMux === 'tmux') app.log.warn(message); else app.log.debug(message);
      });
    }
    if (srv.type === 'agent' && srv.host && srv.agentPort && srv.agentToken) {
      const wsBase = `ws://${srv.host}:${srv.agentPort}`;
      const auth = `Bearer ${srv.agentToken}`;
      const stream = new AgentEventStream(srv.name, wsBase, auth, wiring.notificationBus, invalidateSessionCache);
      stream.start();
      agentEventStreams.push(stream);
    }
  }

  // ─── Startup: what acts on running work waits for a confirmed upgrade and for the database locks ───

  // Without the locks another hub could start on the same data. Told at once when they went during the start.
  data.onLocksChange((held) => {
    app.log.warn(held ? 'The database locks are held again' : 'The database lock holder ended: nothing new runs until the locks are back');
    wiring.confirmationGate.locksHeld(held);
  });
  // The last look of the start: a holder that just died must not let recovery begin.
  await data.verifyLocks().catch(() => wiring.confirmationGate.locksHeld(false));

  wiring.confirmationGate.onConfirmed(() => startLiveWork(app, wiring));
  // The installed `azito` script is brought up to date once the upgrade is the one in use.
  wiring.confirmationGate.onConfirmed(() => refreshCliWrapper(app, hostEnv.homeDir, hostEnv.platform));
  wiring.confirmationGate.start();
  if (wiring.confirmationGate.blockedReason() === 'upgrade_unconfirmed') {
    app.log.warn('This version has not been confirmed yet: startup recovery and new runs wait. Press "Use this version" in the browser. On the command line: `bash <hub>/current/cli.sh db confirm` (Windows: `<hub>\\<version>\\cli.cmd db confirm`; from source: `npx tsx packages/server/src/main.ts db confirm`)');
  }
}

main().catch((err) => {
  console.error('Fatal error starting server:', err);
  process.exit(1);
});
