import type { AddressInfo } from 'node:net';
import { CliConversationHooks, panePlaces } from '../modules/operations/CliConversationHooks';
import os from 'node:os';
import { isLaunchdHub } from '../modules/servers/launchdHub';
// ─── Dependency wiring ───
//
// Constructs all infrastructure/repository/domain/application instances via
// manual `new` (no DI container). Mirrors the former inline construction in
// main.ts; grouped into per-module factory functions for readability.

import { execFileSync } from 'child_process';
import { hkdfSync } from 'node:crypto';
import { getDistributionInfo } from '../shared/distributionInfo';
import { ActionDelivery } from '../modules/actions/ActionDelivery';
import { ActionService } from '../modules/actions/ActionService';
import { ConversationThreadTools } from '../modules/threads/ConversationThreadTools';
import { ThreadNoteService } from '../modules/threads/notes/ThreadNoteService';
import { HeldAnswerService, SEND_DELAY_MS, systemClock } from '../modules/held-answers/HeldAnswerService';
import { SqliteHeldAnswerRepository } from '../modules/held-answers/SqliteHeldAnswerRepository';
import { actionSource } from '../modules/held-answers/sources/actionSource';
import { runItemSource } from '../modules/held-answers/sources/runItemSource';
import { automationFireSource } from '../modules/held-answers/sources/automationFireSource';
import { WaitingBatchItems } from '../modules/workflows/batch/waitingBatchItems';
import { runStepSource } from '../modules/held-answers/sources/runStepSource';
import { sessionRequestSource } from '../modules/held-answers/sources/sessionRequestSource';
import { wikiProposalSource } from '../modules/held-answers/sources/wikiProposalSource';
import { runDecisionSource } from '../modules/held-answers/sources/runDecisionSource';
import { executionApprovalSource } from '../modules/held-answers/sources/executionApprovalSource';
import { SqliteWaitingNamesRepository } from '../modules/waiting-items/SqliteWaitingNamesRepository';
import { WaitingItems } from '../modules/waiting-items/WaitingItems';
import { WaitingItemsWatcher } from '../modules/waiting-items/WaitingItemsWatcher';
import { SqliteActionRepository } from '../modules/actions/SqliteActionRepository';
import { createWikiModule, type WikiModule } from '../modules/wiki/createWikiModule';
import { createMcpModule, type McpModule } from '../modules/mcp/createMcpModule';
import { StepReports } from '../modules/workflows/steps/runtime/StepReports';
import { SqliteStepsRunStore } from '../modules/workflows/steps/SqliteStepsRunStore';
import { WaitingSteps } from '../modules/workflows/steps/waitingSteps';
import { createStepExecution, DEFAULT_STEP_TIMING, stepToolServices, type StepExecution } from './createStepExecution';
import { DEFAULT_BATCH_TIMING } from '../modules/workflows/batch/BatchCoordinator';
import { BatchMerge, DEFAULT_MERGE_TIMEOUT_MS } from '../modules/workflows/batch/BatchMerge';
import { SqliteRunItemRepository } from '../modules/workflows/batch/SqliteRunItemRepository';
import { conversationsOfOpenProjects } from './projectClosing';
import { projectFolderRefusal } from './projectFolderRefusal';
import { runAnnouncer } from '../modules/workflows/start/announceRun';
import { WorkflowRunStarter } from '../modules/workflows/start/WorkflowRunStarter';
import { AutomationFireApproval } from '../modules/automations/AutomationFireApproval';
import { AutomationFireRunner } from '../modules/automations/AutomationFireRunner';
import { AutomationWorktreeCleanup } from '../modules/automations/AutomationWorktreeCleanup';
import { AutomationIssueWatch } from '../modules/automations/issues/AutomationIssueWatch';
import { IssueBaseline } from '../modules/automations/issues/enableBaseline';
import { SqliteAutomationIssueRepository } from '../modules/automations/issues/SqliteAutomationIssueRepository';
import { AutomationFireThreads } from '../modules/automations/AutomationFireThreads';
import { AutomationOutcomes } from '../modules/automations/AutomationOutcomes';
import { AutomationPreview } from '../modules/automations/AutomationPreview';
import { AutomationSchedule } from '../modules/automations/AutomationSchedule';
import { AutomationService } from '../modules/automations/AutomationService';
import { AutomationTrial } from '../modules/automations/AutomationTrial';
import { SqliteAutomationFireRepository } from '../modules/automations/SqliteAutomationFireRepository';
import { SqliteAutomationRepository } from '../modules/automations/SqliteAutomationRepository';
import { SqliteRunStepRepository } from '../modules/workflows/steps/SqliteRunStepRepository';
import { SqliteStepSessionRepository } from '../modules/workflows/steps/runtime/SqliteStepSessionRepository';
import { ChatNoticeCarrier } from '../modules/messages/ChatNoticeCarrier';
import { chatNoticeOutcome } from '../modules/messages/chatNoticeOutcome';
import { ClaudeSocketWaker } from '../modules/messages/ClaudeSocketWaker';
import { CodexQueueWaker } from '../modules/messages/CodexQueueWaker';
import { createCodexWindowProbe } from '../modules/messages/CodexWindowProbe';
import { TerminalCarrier } from '../modules/messages/TerminalCarrier';
import { createReferenceComposer, type ComposeReferences } from '../modules/messages/conversationReferences';
import { Conversations } from '../modules/messages/Conversations';
import { MessageDispatcher } from '../modules/messages/MessageDispatcher';
import { NoticeRouter } from '../modules/messages/NoticeRouter';
import { MessageService } from '../modules/messages/MessageService';
import { SqliteMessageRepository } from '../modules/messages/SqliteMessageRepository';
import { ownHubUrl } from '../modules/mcp/hubAddress';
import { WikiFiles } from '../modules/wiki/WikiFiles';
import { wikiGitRunner } from '../modules/wiki/WikiGit';
import { resolveStorageOnboarding } from '../modules/files/storageOnboarding';
import { StorageStatusService } from '../modules/files/storage/StorageStatusService';
import { EventEmitter } from 'events';
import type { HostEnv } from '../shared/os/hostEnv';
import { TaskTempFiles } from '../shared/os/taskTempFiles';
import type { SecretFileGuard } from '../shared/os/secretFileGuard';
import { HubGitSupport } from '../modules/git/HubGitSupport';
import * as path from 'path';
import type { SqliteDatabase } from '../shared/db/Database';
import { resolveBuiltinWorkflowsDir, type DataPaths } from '../shared/dataDir';
import type { ServerConfig } from '../modules/servers/Server';
import { uiTokenEnvForServer } from '../shared/auth/uiTokenEnv';
import { hubUrlForServer } from '../modules/tmux/hubPaneEnv';
import { SftpService } from '../modules/servers/ssh/SftpService';
import { HubRepoCache } from '../modules/git/hub-transfer/HubRepoCache';
import { RemoteBundleOps } from '../modules/git/hub-transfer/RemoteBundleOps';
import { CleanPusher } from '../modules/git/hub-transfer/CleanPusher';
import { SqliteDistributionStateRepository } from '../modules/git/hub-transfer/SqliteDistributionStateRepository';
import { FetchDistributionService } from '../modules/git/hub-transfer/FetchDistributionService';
import { PushNotaryService } from '../modules/git/hub-transfer/PushNotaryService';

import { SshClient, type FingerprintStore } from '../modules/servers/ssh/SshClient';
import { resolveSshClientEnv } from '../modules/servers/ssh/sshClientEnv';
import { TransportFactory } from '../modules/servers/transport/TransportFactory';
import { TmuxClient } from '../modules/tmux/TmuxClient';
import { MuxDriverRegistry } from '../modules/tmux/MuxDriverRegistry';
import { probeMisaoDaemon, registerMisaoDriver, resolveMisaoRuntimeForHub, type MisaoHandle, type MisaoRuntime } from '../modules/tmux/misao/misaoDriver';
import { getBundleRoot, getReleaseInfo } from '../shared/releaseInfo';
import { azitoMessageReadCommand, localAzitoMessageScript } from '../shared/azitoMessageCommand';
import { createSessions, RECONCILE_INTERVAL_MS, type Sessions } from '../modules/sessions/createSessions';
import { SqliteSessionRepository } from '../modules/sessions/SqliteSessionRepository';
import { runnerCommand } from '../modules/sessions/host/runnerEntry';
import { SessionTerminal } from '../modules/sessions/terminal/SessionTerminal';
import { ConversationGate } from '../modules/sessions/ConversationGate';
import { CURRENT_GENERATION } from '../shared/db/generation/generations';
import { cliToolsFiles, type CliToolsFor } from '../modules/sessions/terminal/cliTools';
import { conversationFiles } from '../modules/sessions/conversationExists';
import { claudeFolders } from '../modules/sessions/claudeFolder';
import { remoteCliTarget, remoteHubEndpoint } from '../modules/sessions/remoteTools';
import { readHubId } from '../modules/sessions/host/hubId';
import { waitNumberOfTask } from '../modules/tasks/waitNumber';
import { DEFAULT_RUNNER_TIMING } from '../modules/sessions/host/LocalRunnerHost';
import { systemdProbe } from '../modules/sessions/host/posixLaunch';
import { maxChatsOfServer } from '../modules/servers/maxChatsOfServer';
import { readMisaoBundle } from '../modules/system/misao/MisaoBundle';
import { HUB_SERVICE, runCommand } from '../modules/system/serviceManager';
import { createMisaoServiceManager, createServiceManager } from '../modules/system/createServiceManager';
import { MisaoServiceService } from '../modules/system/misao/MisaoServiceService';
import { isManagedMisaoDown } from '../modules/system/misao/MisaoWindowsInstaller';
import { MisaoAgentInstaller } from '../modules/system/misao/MisaoAgentInstaller';
import { misaoWindowsUserOf, resolveInstallPrefix, resolveMisaoPaths, type MisaoPaths } from '../modules/system/misao/misaoPaths';
import { createLocalMisaoWindows } from '../modules/system/misao/misaoLocalWindows';
import { invalidateSessionCache } from '../modules/tmux/routes/sessions';
import { CodexExecClient } from '../modules/llm/CodexExecClient';
import type { ILlmClient } from '../modules/llm/ILlmClient';
import { PaneClassifier } from '../modules/llm/PaneClassifier';
import { LlmContentExtractor } from '../modules/llm/LlmContentExtractor';
import type { IContentExtractor } from '../modules/llm/ContentExtractor';
import { PaneStreamFactory } from '../modules/tmux/PaneStreamFactory';
import { GitProviderService } from '../modules/git/providers/GitProviderService';
import { WorktreeServiceFactory } from '../modules/git/WorktreeServiceFactory';
import { MinioStorageClient } from '../modules/files/storage/MinioStorageClient';
import { getVapidKeys, type VapidKeys } from '../modules/notifications/push/VapidKeyManager';
import { resolveVapidSubject } from '../modules/notifications/push/vapidSubject';
import { PushNotificationService } from '../modules/notifications/push/PushNotificationService';
import { AgentBundler } from '../modules/servers/agent-deploy/AgentBundler';
import { AgentInstaller } from '../modules/servers/agent-deploy/AgentInstaller';
import { resolveWindowsAgentOptions, type WindowsAgentOptions } from '../modules/servers/agent-deploy/windowsAgentConfig';
import { AgentUpdater } from '../modules/servers/agent-deploy/AgentUpdater';
import { AgentRecoveryWatchdog } from '../modules/servers/agent-deploy/AgentRecoveryWatchdog';
import { createMisaoRootLock } from '../modules/system/misao/misaoRootLock';
import type { ProcessLock } from '../shared/processLock';
import { LocalMisaoWatchdog } from '../modules/system/misao/LocalMisaoWatchdog';
import { HostProfileError, resolveHubHostProfile, type HostProfile, type HubHostProfile } from '../shared/os/hostProfile';
import { registerTmuxDriver } from '../modules/tmux/registerTmuxDriver';
import { AgentHostRecorder } from '../modules/servers/agent-deploy/AgentHostRecorder';
import { HarnessInstaller } from '../modules/servers/agent-deploy/HarnessInstaller';
import { HarnessUpdater } from '../modules/servers/agent-deploy/HarnessUpdater';
import { TmuxInstaller } from '../modules/servers/agent-deploy/TmuxInstaller';
import { NotificationBus } from '../modules/notifications/NotificationBus';

import { SqliteServerRepository } from '../modules/servers/SqliteServerRepository';
import { SqliteServerAliasRepository } from '../modules/servers/SqliteServerAliasRepository';
import { SqliteProjectRepository } from '../modules/projects/SqliteProjectRepository';
import { SqliteProviderRepository } from '../modules/llm/SqliteProviderRepository';
import { SqliteUnitRepository } from '../modules/units/SqliteUnitRepository';
import { SqliteExecutionProfileRepository } from '../modules/profiles/SqliteExecutionProfileRepository';
import { SqliteTaskRepository } from '../modules/tasks/SqliteTaskRepository';
import { TaskCleanupService } from '../modules/tasks/TaskCleanupService';
import { FolderGuard } from '../modules/tasks/FolderGuard';
import { windowPresence } from '../modules/tasks/windowPresence';
import { TaskThreadRunCloser } from '../modules/tasks/TaskThreadRunCloser';
import { SqliteThreadRepository } from '../modules/threads/SqliteThreadRepository';
import { ThreadConversations } from '../modules/threads/ThreadConversations';
import { SqliteThreadNoteRepository } from '../modules/threads/notes/SqliteThreadNoteRepository';
import { SqliteThreadMarkRepository } from '../modules/threads/marks/SqliteThreadMarkRepository';
import { SqliteThreadActivityRepository } from '../modules/threads/activity/SqliteThreadActivityRepository';
import { ThreadArchiveService } from '../modules/threads/ThreadArchiveService';
import { SqliteThreadViewRepository } from '../modules/threads/SqliteThreadViewRepository';
import { ThreadViews } from '../modules/threads/ThreadViews';
import { ThreadChanges } from '../modules/threads/changes/ThreadChanges';
import { SqliteThreadPlaceRepository } from '../modules/threads/changes/SqliteThreadPlaceRepository';
import { GitDiffService } from '../modules/git/GitDiffService';
import { ThreadGate } from '../modules/threads/ThreadGate';
import { SqliteRunRepository } from '../modules/runs/SqliteRunRepository';
import { SqliteThreadReferenceRepository } from '../modules/threads/references/SqliteThreadReferenceRepository';
import { SqliteThreadArtifactRepository } from '../modules/threads/artifacts/SqliteThreadArtifactRepository';
import { ThreadArtifacts } from '../modules/threads/artifacts/ThreadArtifacts';
import { SqliteTaskTokenRepository } from '../modules/tasks/tokens/SqliteTaskTokenRepository';
import { SqliteExecutionLogRepository } from '../modules/tasks/SqliteExecutionLogRepository';
import { SqliteProjectServerRepository } from '../modules/projects/SqliteProjectServerRepository';
import { SqliteProjectSecretRepository } from '../modules/projects/SqliteProjectSecretRepository';
import { SqliteStorageSettingsRepository } from '../modules/files/SqliteStorageSettingsRepository';
import { SqliteUploadStagingRepository } from '../modules/files/upload/SqliteUploadStagingRepository';
import { SqliteFileUploadSettingsRepository } from '../modules/files/upload/SqliteFileUploadSettingsRepository';
import { SqlitePushSubscriptionRepository } from '../modules/notifications/SqlitePushSubscriptionRepository';
import { SqliteAgentWatchRepository } from '../modules/notifications/SqliteAgentWatchRepository';
import { SqliteWindowRepository } from '../modules/windows/SqliteWindowRepository';
import { SqliteAgentTurnRepository } from '../modules/tasks/turns/SqliteAgentTurnRepository';
import { SqliteResourceGuardSettingsRepository } from '../modules/servers/resources/SqliteResourceGuardSettingsRepository';
import { SqliteAuditLogRepository } from '../shared/audit/AuditLogRepository';
import { AuditLogService } from '../shared/audit/AuditLogService';
import { resolveScopedAuthEnabled } from '../shared/auth/scopedAuthFlag';
import { KeyedMutex } from '../shared/keyedMutex';
import { SqliteClientRepository } from '../modules/clients/SqliteClientRepository';
import { ClientService } from '../modules/clients/ClientService';
import { ClientConnections } from '../modules/clients/ClientConnections';
import { SqlitePairingCodeRepository } from '../modules/clients/SqlitePairingCodeRepository';
import { PairingService } from '../modules/clients/PairingService';
import { PairingAttemptLimiter } from '../modules/clients/PairingAttemptLimiter';
import { WsTicketStore } from '../shared/auth/WsTicketStore';
import { TaskOriginationService } from '../modules/tasks/origination/TaskOriginationService';
import { TaskPaneEnvironmentService } from '../modules/tasks/execution/TaskPaneEnvironmentService';
import { resolveHarnessPrefix } from './harnessPrefix';
import { ResourceGuard } from '../modules/servers/resources/ResourceGuard';
import { TurnSignalHub } from '../modules/tasks/turns/TurnSignalHub';
import { AgentSignalService } from '../modules/tasks/turns/AgentSignalService';
import { SidekickPackageLoader } from '../modules/sidekicks/SidekickPackageLoader';
import { SidekickPackageService } from '../modules/sidekicks/SidekickPackageService';
import { SidekickSyncService } from '../modules/sidekicks/SidekickSyncService';
import { UnitTypeLoader } from '../modules/sidekicks/UnitTypeLoader';
import { WorkflowLoader } from '../modules/workflows/WorkflowLoader';
import { ChatCommandLoader } from '../modules/chat-commands/ChatCommandLoader';
import { SupervisorRegistry } from '../modules/supervisors/SupervisorRegistry';
import { SqliteSupervisorLaunchRepository } from '../modules/supervisors/SupervisorLaunchRepository';
import { BrowserSessionManager } from '../modules/browser/BrowserSessionManager';
import { SqliteBrowserSnapshotRepository } from '../modules/browser/SqliteBrowserSnapshotRepository';
import { SqliteBrowserGroupRepository } from '../modules/browser/SqliteBrowserGroupRepository';

import { AgentRegistry, createDefaultRegistry } from '../modules/agents/registry';
import { InputCandidateService } from '../modules/agents/InputCandidateService';
import { InputCandidateTargetResolver } from '../modules/input-candidates/InputCandidateTargetResolver';
import type { WindowFolderDeps } from '../modules/windows/windowFolder';
import { overlaysFromChatCommands } from '../modules/input-candidates/overlay';
import { StartLocationPolicy } from '../modules/sessions/StartLocationPolicy';

import { ExecuteTaskUseCase } from '../modules/tasks/execution/ExecuteTaskUseCase';
import type { IPrimaryWindowWaker } from '../modules/tasks/execution/IPrimaryWindowWaker';
import { AgentActivityMonitor } from '../modules/operations/AgentActivityMonitor';
import { InteractionMonitor } from '../modules/notifications/InteractionMonitor';
import { PaneHandleResolver } from '../modules/operations/PaneHandleResolver';
import { WindowRespawnService } from '../modules/windows/WindowRespawnService';
import { WindowSleepService } from '../modules/windows/WindowSleepService';
import { SessionCaptureService } from '../modules/windows/SessionCaptureService';
import { WindowActivityStatusService } from '../modules/windows/WindowActivityStatusService';
import { WindowSessionResolver } from '../modules/transcripts/WindowSessionResolver';
import { TRANSCRIPT_SOURCES } from '../modules/transcripts/sources/registry';
import { CodexTranscriptSource } from '../modules/transcripts/sources/CodexTranscriptSource';
import { TranscriptConversationProbe } from '../modules/transcripts/TranscriptConversationProbe';
import { DaemonSessionChecker } from '../modules/agents/claude/DaemonSessionChecker';
import { HostTranscriptSourceProvider, type TranscriptSourceProvider } from '../modules/transcripts/sources/TranscriptSourceProvider';
import { TaskRestoreService } from '../modules/tasks/TaskRestoreService';
import type { GitIdentity } from '../modules/git/ensureGitIdentity';
import { SessionStrategyFactory } from '../modules/agents/SessionStrategyFactory';
import { localAgentHomesFromEnv } from '../modules/agents/agentHomes';
import { UsageService } from '../modules/usage/UsageService';
import { UpdateChannelResolver } from '../modules/system/UpdateChannelResolver';
import { UpdateStateManager } from '../modules/system/UpdateStateManager';
import { ConfirmationGate } from '../modules/system/generation/ConfirmationGate';
import { inspectCliWrapper, type CliWrapperState } from '../modules/system/generation/cliWrapper';
import { guardMuxClient } from '../modules/system/generation/guardMuxClient';
import { createUpdateEvidence } from '../modules/system/generation/updateEvidence';
import { isRollbackInProgress, isRollbackStoppingHub } from '../modules/system/generation/rollbackState';
import { DeployModeDetector } from '../modules/system/DeployModeDetector';
import { findRunningWork } from '../modules/system/generation/activeWork';
import { SystemUpdateService, resolveGithubApiBase, type WindowsUpdateHost } from '../modules/system/SystemUpdateService';
import { runCommandSpec, runHostOf } from '../shared/exec/runCommandSpec';
import { SchtasksClient, rawRunnerOf } from '../shared/os/taskScheduler/schtasks';

// ─── Module return types ───

export interface SharedInfra {
  sshClient: SshClient;
  agentInstaller: AgentInstaller;
  /** Puts the bundled misao on an agent server (through its agent). With no bundled copy (source checkout) it refuses to. */
  misaoAgentInstaller: MisaoAgentInstaller;
  harnessInstaller: HarnessInstaller;
  tmuxInstaller: TmuxInstaller;
  transportFactory: TransportFactory;
  /** Resolves where a task's signal / pipe / output / rules files live (the hub's own server: HostEnv.tmpDir). */
  taskTempFiles: TaskTempFiles;
  tmuxClient: TmuxClient;
  muxDriverRegistry: MuxDriverRegistry;
  /** Created but not started: main.ts starts it. The daemon may be absent; the driver then reports `daemon_unreachable`. */
  misao: MisaoHandle;
  llmClient: ILlmClient;
  agentRegistry: AgentRegistry;
  paneClassifier: PaneClassifier;
  contentExtractor: IContentExtractor;
  paneStreamFactory: PaneStreamFactory;
  gitProvider: GitProviderService;
  worktreeServiceFactory: WorktreeServiceFactory;
  storageClient: MinioStorageClient;
  notificationBus: NotificationBus;
  sidekickPackageLoader: SidekickPackageLoader;
  sidekickPackageService: SidekickPackageService;
  sidekickSyncService: SidekickSyncService;
  unitTypeLoader: UnitTypeLoader;
  /** Workflow definitions (TOML) of the builtin, global and project layers. */
  workflowLoader: WorkflowLoader;
  chatCommandLoader: ChatCommandLoader;
  turnSignalHub: TurnSignalHub;
  supervisorRegistry: SupervisorRegistry;
  browserSessionManager: BrowserSessionManager;
  // Issue #29 review (7th pass), Important finding 1: ONE instance, shared
  // by servers/routes.ts's PUT handler, tmux/routes/sessions.ts's manual
  // session/window/pane routes, AND (via ApplicationServices below)
  // WindowRespawnService/TaskRestoreService/ExecuteTaskUseCase — every code
  // path that can (re)create a task-owned tmux window now serializes on the
  // same per-server-name mutex the isolation false->true transition itself
  // holds while it checks+commits, so no window-creation path can ever build
  // its env from a `ServerConfig` a concurrent transition has already
  // superseded. Constructed here (not in buildServer.ts, where it used to
  // live as a route-registration-only concern) because the application
  // services below are built first and need it too.
  serverIsolationMutex: KeyedMutex;
  /** One conversation at a time: sending, handing over, and every launch that resumes one. */
  sessionMutex: KeyedMutex;
}

export interface Repositories {
  serverRepo: SqliteServerRepository;
  serverAliasRepo: SqliteServerAliasRepository;
  windowRepo: SqliteWindowRepository;
  projectRepo: SqliteProjectRepository;
  providerRepo: SqliteProviderRepository;
  unitRepo: SqliteUnitRepository;
  executionProfileRepo: SqliteExecutionProfileRepository;
  taskRepo: SqliteTaskRepository;
  threadRepo: SqliteThreadRepository;
  threadConversations: ThreadConversations;
  threadNoteRepo: SqliteThreadNoteRepository;
  threadActivityRepo: SqliteThreadActivityRepository;
  threadMarkRepo: SqliteThreadMarkRepository;
  runRepo: SqliteRunRepository;
  threadReferenceRepo: SqliteThreadReferenceRepository;
  taskTokenRepo: SqliteTaskTokenRepository;
  logRepo: SqliteExecutionLogRepository;
  projectServerRepo: SqliteProjectServerRepository;
  projectSecretRepo: SqliteProjectSecretRepository;
  storageSettingsRepo: SqliteStorageSettingsRepository;
  uploadSettingsRepo: SqliteFileUploadSettingsRepository;
  uploadStagingRepo: SqliteUploadStagingRepository;
  pushSubRepo: SqlitePushSubscriptionRepository;
  agentTurnRepo: SqliteAgentTurnRepository;
  agentWatchRepo: SqliteAgentWatchRepository;
  resourceGuardSettingsRepo: SqliteResourceGuardSettingsRepository;
  auditLogRepo: SqliteAuditLogRepository;
  auditLogService: AuditLogService;
  browserGroupRepo: SqliteBrowserGroupRepository;
  clientRepo: SqliteClientRepository;
  /** Which conversation files belong to headless chats (window resolution leaves them alone). */
  headlessConversations: SqliteSessionRepository;
  pairingCodeRepo: SqlitePairingCodeRepository;
}

export interface PushNotificationModule {
  vapidKeys: VapidKeys;
  pushService: PushNotificationService;
}

export interface ApplicationServices {
  sessionStrategyFactory: SessionStrategyFactory;
  sessionCaptureService: SessionCaptureService;
  /** Issue #639: whether the Claude Code daemon holds a conversation — shared by respawn and follow-up restarts. */
  daemonSessionChecker: DaemonSessionChecker;
  transcriptSourceProvider: TranscriptSourceProvider;
  windowSessionResolver: WindowSessionResolver;
  windowActivityStatusService: WindowActivityStatusService;
  windowRespawnService: WindowRespawnService;
  windowSleepService: WindowSleepService;
  taskRestoreService: TaskRestoreService;
  usageService: UsageService;
  agentSignalService: AgentSignalService;
  // Shared task-events EventEmitter (Issue #328 fifteenth-round review) —
  // constructed once here (before ExecuteTaskUseCase, which WindowRespawnService/
  // TaskRestoreService are themselves built ahead of) and injected into all
  // three, so every execution-gate call site emits on the SAME instance
  // buildServer.ts's NotificationBus/push bridges subscribe to via
  // `executeTaskUseCase.events.on('log', ...)`. See AppendLog.ts's
  // appendLogAndEmit() doc comment for why a per-class private EventEmitter
  // (the previous shape) silently dropped notifications from every entry
  // point except ExecuteTaskUseCase's own.
  taskEvents: EventEmitter;
  /** Issue #28 Phase A後半: the sole task-creation funnel — see TaskOriginationService's own doc comment. */
  originationService: TaskOriginationService;
  /** Registered clients and their tokens; revocation also cuts the sockets `clientConnections` holds. */
  clientService: ClientService;
  clientConnections: ClientConnections;
  pairingService: PairingService;
  wsTickets: WsTicketStore;
  /** Issue #28 Phase A後半: the sole task-pane env builder — see TaskPaneEnvironmentService's own doc comment. */
  taskPaneEnvironmentService: TaskPaneEnvironmentService;
  /** The one thread lock shared by every operation that starts work or changes a thread's archive state. */
  threadGate: ThreadGate;
  /** Input suggestions of a conversation or window: harness catalog with an overlay of the command definitions. */
  inputCandidateService: InputCandidateService;
  /** Turns a conversation or a window into the server, folder and harness the input candidates are asked from. */
  inputCandidateResolver: InputCandidateTargetResolver;
  /** How the folder a window works in is decided: the input candidates and the window's file search ask the same way. */
  windowFolderDeps: WindowFolderDeps;
}

export interface MessagesModule {
  service: MessageService;
  dispatcher: MessageDispatcher;
  repo: SqliteMessageRepository;
  conversations: Conversations;
}

export interface SystemUpdateModule {
  deployModeDetector: DeployModeDetector;
  systemUpdateService: SystemUpdateService;
  channelResolver: UpdateChannelResolver;
  /** The AZITO-managed misao service. Separate from the hub's own update: a hub update never touches it. */
  misaoService: MisaoServiceService;
}

export interface Wiring extends SharedInfra, Repositories, PushNotificationModule, ApplicationServices, SystemUpdateModule {
  /** Holds startup recovery and new runs back until an upgrade to a new database generation is confirmed. */
  confirmationGate: ConfirmationGate;
  /** How the installed `azito` script stands ('absent' for a source checkout). */
  cliWrapperState: () => CliWrapperState;
  storageStatusService: StorageStatusService;
  uiToken: string;
  mediaSigningKey: Buffer;
  webhookToken: string;
  agentBundler: AgentBundler;
  agentUpdater: AgentUpdater;
  agentRecoveryWatchdog: AgentRecoveryWatchdog;
  /** Whether Windows refuses to run misao on a server (an application control setting). */
  appControlBlocksMisao: (server: ServerConfig) => Promise<boolean>;
  /** Brings back the hub's own misao when its daemon died; present only where that misao is a Windows task AZITO installs. */
  localMisaoWatchdog: LocalMisaoWatchdog | undefined;
  harnessUpdater: HarnessUpdater;
  /** Records an agent server's OS / architecture from the agent's own report (after install / update, and when reached with none recorded). */
  agentHostRecorder: AgentHostRecorder;
  executeTaskUseCase: ExecuteTaskUseCase;
  threadArchiveService: ThreadArchiveService;
  taskCleanupService: TaskCleanupService;
  folderGuard: FolderGuard;
  threadViews: ThreadViews;
  /** One for the hub: it holds what was counted a moment ago. */
  threadChanges: ThreadChanges;
  threadArtifacts: ThreadArtifacts;
  agentActivityMonitor: AgentActivityMonitor;
  interactionMonitor: InteractionMonitor;
  paneHandleResolver: PaneHandleResolver;
  resourceGuard: ResourceGuard;
  /** Headless conversations (their runners are separate processes that outlive the hub). */
  sessions: Sessions;
  stepExecution: StepExecution;
  workflowRunStarter: WorkflowRunStarter;
  automationService: AutomationService;
  automationPreview: AutomationPreview;
  automationTrial: AutomationTrial;
  automationFires: AutomationFireRunner;
  automationSchedule: AutomationSchedule;
  automationIssueWatch: AutomationIssueWatch;
  /** Shared with FetchDistributionService (its writer) — also read by projectsRoutes to render each project server's last-distribution record (Issue #87 配信状態の可視化). */
  distributionStateRepo: SqliteDistributionStateRepository;
  /** Also handed to projectsRoutes, which only checks its presence (the `service_not_wired` prerequisite stage). */
  fetchDistributionService: FetchDistributionService;
  /** Issue #28 Phase A: resolved once here (the composition root boundary) via shared/auth/scopedAuthFlag.ts, then threaded through — see that file's doc comment for why buildServer.ts reads this instead of process.env directly. */
  scopedAuthEnabled: boolean;
  harnessPrefix: string;
  /** The wiki's services; the routes and (later) MCP share them. */
  wiki: WikiModule;
  actionService: ActionService;
  actionDelivery: ActionDelivery;
  threadNoteService: ThreadNoteService;
  heldAnswers: HeldAnswerService;
  waitingItems: WaitingItems;
  waitingItemsWatcher: WaitingItemsWatcher;
  /** The number of the wait a notice of a task's status tells of. */
  waitNumberOfTask: (taskId: number, status: string) => number | undefined;
  mcp: McpModule;
  /** Messages between conversations: the routes, MCP tools and the dispatcher share them. */
  messages: MessagesModule;
  composeReferences: ComposeReferences;
  /** GIT_ASKPASS launcher and the empty hooks directory for the git commands that run on the hub's own machine. */
  hubGitSupport: HubGitSupport;
}

// ─── Per-module factories ───

function buildSharedInfra(agentBundler: AgentBundler, publicUrl: string, localUrl: string, dataPaths: DataPaths, uiToken: string, webhookToken: string, scopedAuthEnabled: boolean, harnessPrefix: string, misaoRuntime: MisaoRuntime, hostEnv: HostEnv, secretFileGuard: SecretFileGuard, hubHost: HubHostProfile, windowsAgent: WindowsAgentOptions, findServer: (name: string) => ServerConfig | null, db?: SqliteDatabase, fingerprintStore?: FingerprintStore, auditLogService?: AuditLogService): SharedInfra {
  const isLaunchd = isLaunchdHub(hostEnv.platform, process.pid);
  const sshClient = new SshClient(resolveSshClientEnv(hostEnv, process.env), fingerprintStore, undefined, isLaunchd);
  const misaoAgentInstaller = new MisaoAgentInstaller(readMisaoBundle(getBundleRoot()), { windowsTaskName: windowsAgent.misaoTaskName, ...optionalLocalMisao(localWindowsMisaoRoot(hostEnv), secretFileGuard, hostEnv.systemRoot) });
  // A hub with no bundled misao installs agents without it (instead of reporting a failed misao step on every install).
  const agentInstaller = new AgentInstaller(sshClient, agentBundler, windowsAgent, misaoAgentInstaller.bundledVersion !== undefined ? misaoAgentInstaller : undefined, harnessPrefix);
  const harnessInstaller = new HarnessInstaller(sshClient);
  const tmuxInstaller = new TmuxInstaller();
  const muxDriverRegistry = new MuxDriverRegistry();
  const taskTempFiles = TaskTempFiles.fromHostEnv(hostEnv);
  taskTempFiles.assertHubDirShellSafe();
  const transportFactory = new TransportFactory(publicUrl, hostEnv, taskTempFiles, hubHost, isLaunchd);
  const tmuxClient = new TmuxClient(transportFactory, publicUrl, uiToken, localUrl, webhookToken, harnessPrefix);
  registerTmuxDriver(muxDriverRegistry, tmuxClient);
  const llmClient: ILlmClient = new CodexExecClient();
  const agentRegistry = createDefaultRegistry();
  const paneClassifier = new PaneClassifier(llmClient);
  const contentExtractor = new LlmContentExtractor(llmClient);
  const gitProvider = new GitProviderService();
  const worktreeServiceFactory = new WorktreeServiceFactory();
  const storageClient = new MinioStorageClient();
  const notificationBus = new NotificationBus();
  const misao = registerMisaoDriver(muxDriverRegistry, misaoRuntime, (serverName) => {
    invalidateSessionCache(serverName);
    notificationBus.emit({ type: 'sessions:updated', payload: { serverName } });
  }, console, { publicUrl, localUrl, webhookToken, harnessPrefix }, {
    // The server is read again on every (re)connect, so an edited host / token is used by the next attempt even when
    // the node was built from an older config.
    target: (server) => ({ connect: ({ signal }) => transportFactory.getAgentTransport(findServer(server.name) ?? server).connectMisaoRelay(signal) }),
    status: (server) => transportFactory.getAgentTransport(server).fetchMisaoStatus(),
    hostInfo: (server) => transportFactory.getAgentTransport(server).fetchHostInfo(),
    latest: findServer,
  });
  const paneStreamFactory = new PaneStreamFactory(transportFactory, (server) => misao.servers.nodeFor(server).connection);
  const sidekickPackageLoader = new SidekickPackageLoader(undefined, dataPaths.sidekicks);
  const sidekickPackageService = new SidekickPackageService(sidekickPackageLoader, dataPaths.sidekicks);
  const sidekickSyncService = new SidekickSyncService();
  const unitTypeLoader = new UnitTypeLoader();
  const workflowLoader = new WorkflowLoader({ builtin: resolveBuiltinWorkflowsDir(), global: dataPaths.workflows });
  // ユーザー層は sidekicks と同じ起点（AZITO_DATA_DIR/data ディレクトリ直下）に置く単一 JSON ファイル
  // （Issue #338 フェーズC、設定駆動コマンドパレット）。
  const chatCommandLoader = new ChatCommandLoader(undefined, path.join(dataPaths.dir, 'chat-commands.json'));
  const turnSignalHub = new TurnSignalHub();
  const supervisorLaunchRepo = db ? new SqliteSupervisorLaunchRepository(db) : undefined;
  const supervisorRegistry = new SupervisorRegistry(supervisorLaunchRepo, auditLogService, scopedAuthEnabled);
  const browserSnapshotRepo = db ? new SqliteBrowserSnapshotRepository(db) : undefined;
  // Separate instance from `buildRepositories`'s own `browserGroupRepo`
  // (both are thin, stateless wrappers over prepared statements against the
  // same `db` handle — Repositories.browserGroupRepo backs the route-level
  // ownership check in browser/routes.ts; this one lets BrowserSessionManager
  // clean up ownership rows itself on session stop / idle-TTL group expiry,
  // Issue #28 review fix 4). `undefined` when `db` isn't wired (matches
  // `browserSnapshotRepo` right above) — BrowserSessionManager already
  // treats a missing repo as a no-op (same as the agent process, which never
  // has one at all).
  const browserGroupRepo = db ? new SqliteBrowserGroupRepository(db) : undefined;
  const browserSessionManager = new BrowserSessionManager(
    dataPaths.browserProfile,
    browserSnapshotRepo,
    browserGroupRepo,
  );
  const serverIsolationMutex = new KeyedMutex();
  const sessionMutex = new KeyedMutex();

  return {
    sshClient,
    agentInstaller,
    misaoAgentInstaller,
    harnessInstaller,
    tmuxInstaller,
    transportFactory,
    taskTempFiles,
    tmuxClient,
    muxDriverRegistry,
    misao,
    llmClient,
    agentRegistry,
    paneClassifier,
    contentExtractor,
    paneStreamFactory,
    gitProvider,
    worktreeServiceFactory,
    storageClient,
    notificationBus,
    sidekickPackageLoader,
    sidekickPackageService,
    sidekickSyncService,
    unitTypeLoader,
    workflowLoader,
    chatCommandLoader,
    turnSignalHub,
    supervisorRegistry,
    browserSessionManager,
    serverIsolationMutex,
    sessionMutex,
  };
}

function buildRepositories(db: SqliteDatabase, hubHost: HostProfile | null): Repositories {
  const serverRepo = new SqliteServerRepository(db, hubHost);
  const serverAliasRepo = new SqliteServerAliasRepository(db);
  const windowRepo = new SqliteWindowRepository(db);
  const projectRepo = new SqliteProjectRepository(db, windowRepo);
  const providerRepo = new SqliteProviderRepository(db);
  const unitRepo = new SqliteUnitRepository(db);
  const executionProfileRepo = new SqliteExecutionProfileRepository(db);
  const taskTokenRepo = new SqliteTaskTokenRepository(db);
  const taskRepo = new SqliteTaskRepository(db, taskTokenRepo);
  const threadRepo = new SqliteThreadRepository(db);
  const threadConversations = new ThreadConversations(db);
  const threadNoteRepo = new SqliteThreadNoteRepository(db);
  const threadActivityRepo = new SqliteThreadActivityRepository(db);
  const threadMarkRepo = new SqliteThreadMarkRepository(db);
  const runRepo = new SqliteRunRepository(db);
  const threadReferenceRepo = new SqliteThreadReferenceRepository(db);
  const logRepo = new SqliteExecutionLogRepository(db);
  const projectServerRepo = new SqliteProjectServerRepository(db);
  const projectSecretRepo = new SqliteProjectSecretRepository(db);
  const storageSettingsRepo = new SqliteStorageSettingsRepository(db);
  const uploadSettingsRepo = new SqliteFileUploadSettingsRepository(db);
  const uploadStagingRepo = new SqliteUploadStagingRepository(db);
  const pushSubRepo = new SqlitePushSubscriptionRepository(db);
  const agentTurnRepo = new SqliteAgentTurnRepository(db);
  const agentWatchRepo = new SqliteAgentWatchRepository(db);
  const resourceGuardSettingsRepo = new SqliteResourceGuardSettingsRepository(db);
  const auditLogRepo = new SqliteAuditLogRepository(db);
  const auditLogService = new AuditLogService(auditLogRepo);
  const browserGroupRepo = new SqliteBrowserGroupRepository(db);
  const clientRepo = new SqliteClientRepository(db);
  const pairingCodeRepo = new SqlitePairingCodeRepository(db);

  return {
    serverRepo,
    serverAliasRepo,
    windowRepo,
    projectRepo,
    providerRepo,
    unitRepo,
    executionProfileRepo,
    taskRepo,
    threadRepo,
    threadConversations,
    threadNoteRepo,
    threadActivityRepo,
    threadMarkRepo,
    runRepo,
    threadReferenceRepo,
    taskTokenRepo,
    logRepo,
    projectServerRepo,
    projectSecretRepo,
    storageSettingsRepo,
    uploadSettingsRepo,
    uploadStagingRepo,
    pushSubRepo,
    agentTurnRepo,
    agentWatchRepo,
    resourceGuardSettingsRepo,
    auditLogRepo,
    auditLogService,
    browserGroupRepo,
    clientRepo,
    headlessConversations: new SqliteSessionRepository(db),
    pairingCodeRepo,
  };
}

function buildPushNotificationModule(pushSubRepo: SqlitePushSubscriptionRepository): PushNotificationModule {
  const vapidKeys = getVapidKeys();
  const pushService = new PushNotificationService(vapidKeys, resolveVapidSubject(process.env.AZITO_VAPID_SUBJECT), pushSubRepo);
  return { vapidKeys, pushService };
}

function buildAgentRecoveryWatchdog(infra: SharedInfra, repos: Repositories): AgentRecoveryWatchdog {
  const sshHostOf = (server: ServerConfig): string => {
    if (!server.sshHost) throw new Error('no SSH host is configured for this server');
    return server.sshHost;
  };
  return new AgentRecoveryWatchdog({
    listServers: () => repos.serverRepo.findAll(),
    checkAgent: async (server) => { await infra.transportFactory.getAgentTransport(server).fetchHealth(); },
    onFirewallProblem: (server, diagnosis) => infra.notificationBus.emit({ type: 'server:firewall', payload: { serverName: server.name, diagnosis } }),
    inspectFirewall: async (server) => {
      if (!server.host || !server.agentPort) throw new Error('the server has no agent address or port');
      return infra.agentInstaller.inspectAgentFirewall(sshHostOf(server), server.host, server.agentPort);
    },
    recoverAgent: async (server, force) => {
      if (!server.host || !server.agentToken) throw new Error('the server has no agent address or token');
      return infra.agentInstaller.recoverAgent(sshHostOf(server), server.host, server.agentToken, server.hostProfile, server.muxRuntime, force);
    },
    isMisaoDown: async (server) => {
      return isManagedMisaoDown(await infra.transportFactory.getAgentTransport(server).fetchMisaoStatus());
    },
    reviveMisao: async (server, force) => {
      const outcome = await infra.misaoAgentInstaller.reviveWindowsDaemon(infra.transportFactory.getAgentTransport(server), force);
      // The server's page says what keeps its misao down.
      if (outcome === 'app_control_blocked') infra.misao.servers.agentNode(server.name)?.connection.setBlockedByAppControl(true);
      return outcome;
    },
    lock: infra.serverIsolationMutex,
    now: Date.now,
    logger: { info: (m) => console.log(`[agent-recovery] ${m}`), warn: (m) => console.warn(`[agent-recovery] ${m}`) },
  });
}

/** Asks the server's host whether Windows refuses to run misao there, and has its connection say so from then on. */
function buildAppControlProbe(infra: SharedInfra, misaoService: MisaoServiceService): (server: ServerConfig) => Promise<boolean> {
  return async (server) => {
    // The hub's own service tells its connection by itself.
    if (server.type === 'local') return misaoService.isBlockedByAppControl();
    const blocked = await infra.misaoAgentInstaller.isBlockedByAppControl(infra.transportFactory.getAgentTransport(server));
    infra.misao.servers.agentNode(server.name)?.connection.setBlockedByAppControl(blocked);
    return blocked;
  };
}

function buildLocalMisaoWatchdog(misaoService: MisaoServiceService): LocalMisaoWatchdog | undefined {
  if (!misaoService.managesWindowsDaemon()) return undefined;
  return new LocalMisaoWatchdog({
    isDown: () => misaoService.isWindowsDaemonDown(),
    revive: (force) => misaoService.reviveWindowsDaemon(force),
    now: Date.now,
    logger: { info: (m) => console.log(`[misao-recovery] ${m}`), warn: (m) => console.warn(`[misao-recovery] ${m}`) },
  });
}

function buildAgentUpdater(agentBundler: AgentBundler, infra: SharedInfra, repos: Repositories, agentHostRecorder: AgentHostRecorder): AgentUpdater {
  return new AgentUpdater(agentBundler, infra.agentInstaller, repos.serverRepo, repos.taskRepo, agentHostRecorder, infra.serverIsolationMutex, { warn: (m) => console.warn(`[agent-updater] ${m}`) });
}

// Constructed ONCE and shared between TaskRestoreService and
// ExecuteTaskUseCase (Issue #87 13th-round review, Important finding 1) —
// FetchDistributionService's own per-repo KeyedMutex only actually serializes
// concurrent distributions to the same mirror when both call sites share the
// SAME instance; two separately-constructed instances would each hold their
// own mutex and could race the same mirror.
// `distributionStateRepo` is constructed by the caller and passed in (Issue
// #87 review, forge/87-mirror follow-up, Important finding 3) — it is no
// longer FetchDistributionService's private implementation detail:
// `shouldClearRecordedDistributionRepository` (DistributionHelper.ts) needs
// the SAME instance/table to decide whether a not-required-this-run
// execute()/restore() may clear `task.distributionRepositoryId`, so
// `buildExecuteTaskUseCase`/`buildApplicationServices` (TaskRestoreService)
// must be able to read from it too.
function readHubGitIdentity(): GitIdentity | null {
  try {
    const name = execFileSync('git', ['config', '--global', 'user.name'], { encoding: 'utf-8' }).trim();
    const email = execFileSync('git', ['config', '--global', 'user.email'], { encoding: 'utf-8' }).trim();
    if (!name || !email) return null;
    return { name, email };
  } catch {
    return null;
  }
}

function buildFetchDistributionService(infra: SharedInfra, hubGitSupport: HubGitSupport, dataPaths: DataPaths, distributionStateRepo: SqliteDistributionStateRepository, hubGitIdentity: GitIdentity | null): FetchDistributionService {
  const sftpService = new SftpService(infra.sshClient);
  const hubRepoCache = new HubRepoCache(dataPaths.dir, hubGitSupport);
  const remoteBundleOps = new RemoteBundleOps();
  // sshClient passed to normalize the outer lock key's host identity (Issue
  // #87 review, 6th pass, Important finding 3) — see FetchDistributionService's
  // `sshHostResolver` constructor doc comment.
  return new FetchDistributionService(hubRepoCache, remoteBundleOps, sftpService, distributionStateRepo, infra.sshClient, hubGitIdentity);
}

function buildApplicationServices(infra: SharedInfra, repos: Repositories, uiToken: string, scopedAuthEnabled: boolean, fetchDistributionService: FetchDistributionService, distributionStateRepo: SqliteDistributionStateRepository, hubGitIdentity: GitIdentity | null, harnessPrefix: string, cliTools: CliToolsFor, conversations: Pick<Sessions, 'isRunning' | 'cliCertain'> & { windowRemade(windowId: number): void }, folderGuard: FolderGuard): ApplicationServices {
  const isHeadless = (sessionId: string): boolean => repos.headlessConversations.isHeadlessConversation(sessionId);
  // The provider of the conversation files is made below; this runs only when something is launched.
  const claudeFolder = claudeFolders(infra.transportFactory, localAgentHomesFromEnv(process.env).claudeConfigDir);
  const serverOf = (name: string): ServerConfig => {
    const server = repos.serverRepo.findByName(name);
    if (!server) throw new Error(`Server not found: ${name}`);
    return server;
  };
  const conversationGate = new ConversationGate({
    sessions: repos.headlessConversations, mutex: infra.sessionMutex, claudeCommand: ['claude'],
    folder: (terminal, serverName) => terminal.folderOf({ claudeFolder }, serverOf(serverName)),
    terminalTarget: (serverName) => {
      const server = serverOf(serverName);
      return { platform: infra.transportFactory.hostProfileFor(server)?.platform ?? null, serverType: server.type, ownerType: 'project' };
    },
    cliTools,
    // Made below; asked only when something is launched.
    isRunning: (id) => conversations.isRunning(id),
    windowRemade: (windowId) => conversations.windowRemade(windowId),
    certain: (session) => conversations.cliCertain(serverOf(session.serverName), session),
    conversationExists: (session) => (
      conversationFiles({ transportFactory: infra.transportFactory, transcriptSourceProvider, claudeFolder })(serverOf(session.serverName), session)
    ),
  });
  const sessionStrategyFactory = new SessionStrategyFactory(infra.agentRegistry, infra.transportFactory, localAgentHomesFromEnv(process.env), isHeadless, conversationGate);
  const sessionCaptureService = new SessionCaptureService(repos.windowRepo, repos.taskRepo, repos.serverRepo, sessionStrategyFactory);
  // Constructed here (ahead of ExecuteTaskUseCase, built later in
  // buildWiring) and shared with it below — see ApplicationServices.taskEvents'
  // own doc comment for why this must be ONE instance, not one per class.
  const taskEvents = new EventEmitter();
  const originationService = new TaskOriginationService(repos.taskRepo, repos.auditLogService);
  const clientConnections = new ClientConnections();
  const clientService = new ClientService(repos.clientRepo, clientConnections, repos.auditLogService, repos.pushSubRepo);
  const pairingService = new PairingService(repos.pairingCodeRepo, clientService, new PairingAttemptLimiter(), repos.auditLogService);
  const wsTickets = new WsTicketStore(clientConnections);
  const taskPaneEnvironmentService = new TaskPaneEnvironmentService(repos.taskTokenRepo, repos.projectSecretRepo, uiToken, scopedAuthEnabled, repos.auditLogService);
  const uiTokenEnvFn = (server: ServerConfig) => uiTokenEnvForServer(uiToken, server);
  const transcriptSourceProvider = new HostTranscriptSourceProvider(TRANSCRIPT_SOURCES, infra.transportFactory);
  // Issue #639: whether the Claude Code daemon holds a conversation — shared by the respawn path (WindowRespawnService)
  // and the follow-up restarts (ExecuteTaskUseCase). Task restore does not need it: restore only restarts the worker
  // on a program host (win32), where the check is skipped deliberately.
  const daemonSessionChecker = new DaemonSessionChecker(infra.transportFactory);
  const threadGate = new ThreadGate(repos.threadRepo, new KeyedMutex());
  const windowRespawnService = new WindowRespawnService(repos.windowRepo, infra.muxDriverRegistry, sessionStrategyFactory, repos.taskRepo, repos.unitRepo, infra.supervisorRegistry, repos.projectServerRepo, repos.projectRepo, infra.transportFactory, repos.logRepo, infra.unitTypeLoader, infra.sidekickPackageLoader, repos.serverRepo, repos.projectSecretRepo, taskEvents, taskPaneEnvironmentService, infra.serverIsolationMutex, scopedAuthEnabled, uiTokenEnvFn, harnessPrefix, new TranscriptConversationProbe(transcriptSourceProvider), daemonSessionChecker, threadGate, folderGuard, sessionCaptureService);
  const windowSleepService = new WindowSleepService(repos.windowRepo, infra.muxDriverRegistry, sessionStrategyFactory, repos.serverRepo);
  const taskRestoreService = new TaskRestoreService({
    folders: folderGuard,
    taskRepo: repos.taskRepo,
    serverRepo: repos.serverRepo,
    projectRepo: repos.projectRepo,
    projectServerRepo: repos.projectServerRepo,
    unitRepo: repos.unitRepo,
    windowRepo: repos.windowRepo,
    muxDriverRegistry: infra.muxDriverRegistry,
    sessionStrategyFactory,
    worktreeServiceFactory: infra.worktreeServiceFactory,
    transportFactory: infra.transportFactory,
    contentExtractor: infra.contentExtractor,
    logRepo: repos.logRepo,
    unitTypeLoader: infra.unitTypeLoader,
    sidekickLoader: infra.sidekickPackageLoader,
    projectSecretRepo: repos.projectSecretRepo,
    events: taskEvents,
    paneEnvService: taskPaneEnvironmentService,
    serverIsolationMutex: infra.serverIsolationMutex,
    scopedAuthEnabled,
    fetchDistributionService,
    distributionStateRepo,
    hubGitIdentity,
    threadGate,
  });
  // windowSessionResolver / windowActivityStatusService: shared by transcriptsRoutes
  // (session resolution), windowsRoutes (GET /api/windows/activity-status, diagnostics)
  // and AgentActivityMonitor's Tier 4 probe — a single instance keeps the ps/tmux
  // lookups (and their cache) to one per process.
  const windowSessionResolver = new WindowSessionResolver(repos.taskRepo, infra.muxDriverRegistry, repos.serverRepo, transcriptSourceProvider, sessionCaptureService, infra.transportFactory, isHeadless);
  const windowActivityStatusService = new WindowActivityStatusService(repos.windowRepo, repos.serverRepo, windowSessionResolver);
  const usageService = new UsageService(infra.agentRegistry);
  const agentSignalService = new AgentSignalService(repos.agentTurnRepo, infra.turnSignalHub, repos.logRepo, repos.auditLogService);
  const inputCandidateService = new InputCandidateService({
    registry: infra.agentRegistry,
    transportFactory: infra.transportFactory,
    overlaysFor: (harness) => overlaysFromChatCommands(infra.chatCommandLoader.listForAgentType(harness), infra.chatCommandLoader.userDefinedNames()),
  });
  const windowFolderDeps: WindowFolderDeps = {
    taskRepo: repos.taskRepo,
    projectServerRepo: repos.projectServerRepo,
    locations: new StartLocationPolicy({
      serverRepo: repos.serverRepo,
      projectServerRepo: repos.projectServerRepo,
      transportFactory: infra.transportFactory,
      worktreeServiceFactory: infra.worktreeServiceFactory,
    }),
  };
  const inputCandidateResolver = new InputCandidateTargetResolver({
    ...windowFolderDeps,
    detectWindowHarness: async (win) => (await windowSessionResolver.resolve(win)).agentType ?? null,
    windowRepo: repos.windowRepo,
    sessions: repos.headlessConversations,
  });
  return {
    sessionStrategyFactory, sessionCaptureService, daemonSessionChecker, transcriptSourceProvider, windowSessionResolver, windowActivityStatusService,
    windowRespawnService, windowSleepService, taskRestoreService, usageService, agentSignalService, taskEvents,
    originationService, taskPaneEnvironmentService, clientService, clientConnections, pairingService, wsTickets,
    threadGate,
    inputCandidateService, inputCandidateResolver, windowFolderDeps,
  };
}

function buildExecuteTaskUseCase(
  infra: SharedInfra,
  repos: Repositories,
  appServices: ApplicationServices,
  resourceGuard: ResourceGuard,
  scopedAuthEnabled: boolean,
  fetchDistributionService: FetchDistributionService,
  distributionStateRepo: SqliteDistributionStateRepository,
  dataPaths: DataPaths,
  hubGitSupport: HubGitSupport,
  hubGitIdentity: GitIdentity | null,
  harnessPrefix: string,
  folders: FolderGuard,
): ExecuteTaskUseCase {

  const sftpService = new SftpService(infra.sshClient);
  const remoteBundleOps = new RemoteBundleOps();
  const cleanPusher = new CleanPusher(hubGitSupport);
  const hubRepoCache = new HubRepoCache(dataPaths.dir, hubGitSupport);
  const pushNotaryService = new PushNotaryService(remoteBundleOps, sftpService, cleanPusher, infra.gitProvider, hubRepoCache);

  return new ExecuteTaskUseCase(
    repos.taskRepo,
    repos.unitRepo,
    repos.serverRepo,
    repos.projectRepo,
    repos.projectServerRepo,
    infra.sidekickPackageLoader,
    repos.logRepo,
    infra.worktreeServiceFactory,
    infra.gitProvider,
    infra.transportFactory,
    infra.paneClassifier,
    infra.contentExtractor,
    infra.paneStreamFactory,
    repos.windowRepo,
    appServices.sessionStrategyFactory,
    infra.sidekickSyncService,
    repos.agentTurnRepo,
    infra.turnSignalHub,
    infra.supervisorRegistry,
    infra.unitTypeLoader,
    resourceGuard,
    repos.projectSecretRepo,
    appServices.taskEvents,
    appServices.taskPaneEnvironmentService,
    infra.serverIsolationMutex,
    scopedAuthEnabled,
    (taskId) => appServices.windowSleepService.sleepTaskWindows(taskId),
    pushNotaryService,
    fetchDistributionService,
    distributionStateRepo,
    infra.muxDriverRegistry,
    // Issue #274: adapter from WindowRespawnService to IPrimaryWindowWaker,
    // avoiding a direct WindowRespawnService import in ExecuteTaskUseCase
    // (dependency direction: tasks → windows would be a layer violation).
    {
      wake: (windowId, serverName, opts) =>
        appServices.windowRespawnService.wakeWindow(windowId, serverName, opts),
      findRunningSession: (taskId, agentSessionId, serverName) =>
        appServices.windowRespawnService.findRunningSessionForTask(taskId, agentSessionId, serverName),
    } satisfies IPrimaryWindowWaker,
    infra.taskTempFiles,
    harnessPrefix,
    hubGitIdentity,
    localAgentHomesFromEnv(process.env),
    appServices.daemonSessionChecker,
    appServices.threadGate,
    folders,
  );
}

/** The folder of this hub's own Windows misao, or undefined where it is not one (the reason a prefix is unusable is reported by buildMisaoService). */
function localWindowsMisaoRoot(hostEnv: HostEnv): string | undefined {
  const windowsUser = misaoWindowsUserOf(hostEnv.platform);
  const prefix = resolveInstallPrefix(getBundleRoot());
  if (!windowsUser || !prefix) return undefined;
  try {
    return resolveMisaoPaths(prefix, windowsUser).root;
  } catch {
    return undefined;
  }
}

function optionalLocalMisao(root: string | undefined, guard: SecretFileGuard, systemRoot: string | undefined): { localMisao?: { root: string; lock: ProcessLock } } {
  if (root === undefined) return {};
  if (!systemRoot) throw new Error('%SystemRoot% is not set, so the lock holder check (PowerShell) cannot be located');
  return { localMisao: { root, lock: createMisaoRootLock(root, guard, systemRoot) } };
}

function buildMisaoService(misao: MisaoHandle, hostEnv: HostEnv, secretFileGuard: SecretFileGuard): MisaoServiceService {
  const bundleRoot = getBundleRoot();
  const prefix = resolveInstallPrefix(bundleRoot);
  const windowsUser = misaoWindowsUserOf(hostEnv.platform);
  let paths: MisaoPaths | null = null;
  let pathsError: string | undefined;
  try {
    paths = prefix ? resolveMisaoPaths(prefix, windowsUser) : null;
  } catch (err) {
    // A prefix too long for the daemon's socket must not stop a hub that already runs from it: report it on the misao row.
    pathsError = err instanceof Error ? err.message : String(err);
    console.warn(`[misao] the managed misao service is unavailable: ${pathsError}`);
  }
  const serviceManager = createMisaoServiceManager(hostEnv, runCommand, paths?.prefix ?? null);
  return new MisaoServiceService({
    paths,
    ...(pathsError ? { pathsError } : {}),
    bundle: readMisaoBundle(bundleRoot),
    controller: 'manager' in serviceManager ? serviceManager.manager : null,
    ...('error' in serviceManager ? { controllerError: serviceManager.error.message } : {}),
    env: process.env,
    homeDir: hostEnv.homeDir,
    secretFileGuard,
    ...(windowsUser && paths ? { windows: createLocalMisaoWindows(hostEnv, paths, windowsUser.userName, process.env, secretFileGuard) } : {}),
    hub: { probeDaemon: () => probeMisaoDaemon(misao.connection), socketPath: misao.socketPath },
    onAppControl: (blocked) => misao.connection.setBlockedByAppControl(blocked),
  });
}

function buildConfirmationGate(db: SqliteDatabase, dataPaths: DataPaths, hostEnv: HostEnv, secretFileGuard: SecretFileGuard): ConfirmationGate {
  const appVersion = getReleaseInfo()?.version ?? null;
  return new ConfirmationGate({
    db,
    appVersion,
    evidence: createUpdateEvidence({ dataPaths, hostEnv, secretFileGuard, bundleRoot: getBundleRoot() }),
    rollbackInProgress: () => isRollbackInProgress(dataPaths.dir, appVersion),
    rollbackStoppingHub: () => isRollbackStoppingHub(dataPaths.dir, appVersion),
  });
}

function buildSystemUpdateModule(db: SqliteDatabase, dataPaths: DataPaths, repos: Repositories, misao: MisaoHandle, hostEnv: HostEnv, secretFileGuard: SecretFileGuard, launchedByTaskScheduler: boolean): SystemUpdateModule {
  const channelResolver = new UpdateChannelResolver(dataPaths.updateChannel, secretFileGuard);
  const stateManager = new UpdateStateManager(dataPaths.updateState, dataPaths.updateLog, secretFileGuard);
  const hubService = createServiceManager(hostEnv, HUB_SERVICE, runCommand, resolveInstallPrefix(getBundleRoot()));
  const deployModeDetector = new DeployModeDetector(launchedByTaskScheduler, hostEnv.arch, 'manager' in hubService ? hubService.manager : null);
  // Windows updates through a one-shot task of their own: the means to register and start it, resolved here once.
  const windowsUpdate: WindowsUpdateHost | null = hostEnv.platform === 'win32' && hostEnv.systemRoot
    ? { launcher: { client: new SchtasksClient(rawRunnerOf((spec) => runCommandSpec(spec, { ...runHostOf(hostEnv), rawOutput: true })), hostEnv), guard: secretFileGuard, run: (spec) => runCommandSpec(spec, runHostOf(hostEnv)) }, systemRoot: hostEnv.systemRoot }
    : null;
  const systemUpdateService = new SystemUpdateService(
    channelResolver, stateManager, deployModeDetector, dataPaths, repos.taskRepo, 'manager' in hubService ? hubService.manager : null,
    { platform: hostEnv.platform, arch: hostEnv.arch, bundleRoot: getBundleRoot() },
    { githubApiBase: resolveGithubApiBase(process.env), windowsUpdate, runningWork: () => findRunningWork(db) },
  );
  return { deployModeDetector, systemUpdateService, channelResolver, misaoService: buildMisaoService(misao, hostEnv, secretFileGuard) };
}

function buildAgentActivityMonitor(
  infra: SharedInfra,
  repos: Repositories,
  executeTaskUseCase: ExecuteTaskUseCase,
  sessionCaptureService: SessionCaptureService,
  processProbe: WindowActivityStatusService,
  paneHandleResolver: PaneHandleResolver,
  muxDriverRegistry: MuxDriverRegistry,
  interactionMonitor: InteractionMonitor,
  cliStarts: CliConversationHooks,
): AgentActivityMonitor {
  return new AgentActivityMonitor(
    executeTaskUseCase,
    repos.windowRepo,
    muxDriverRegistry,
    repos.serverRepo,
    infra.notificationBus,
    processProbe,
    (serverName, target) => {
      const wins = repos.windowRepo.findAll().filter(
        (w) => w.serverName === serverName
          && w.tmuxTarget === target
          && !w.agentSessionId
          && w.workerType === 'codex',
      );
      for (const w of wins) {
        void sessionCaptureService.tryScanForWindow(w.id);
      }
    },
    paneHandleResolver,
    (serverName, target, windowId, from, to, event) => {
      console.log(`[session-update] window=${windowId} ${(from ?? 'null').slice(0, 8)}→${to.slice(0, 8)} event=${event} server=${serverName} target=${target}`);
    },
    repos.taskRepo,
    // An agent that dies without a Stop hook leaves its question open; the pane falling back to a shell is what closes it
    // (a question that opened after that look was taken is a newer one and stays).
    (windowId, observedAt) => { interactionMonitor.clearUnlessSignaledSince(windowId, observedAt); },
    cliStarts,
  );
}

// ─── Composition root ───

export async function buildWiring(db: SqliteDatabase, publicUrl: string, localUrl: string, dataPaths: DataPaths, uiToken: string, webhookToken: string, hostEnv: HostEnv, secretFileGuard: SecretFileGuard, launchedByTaskScheduler: boolean, listeningAddress: () => AddressInfo | string | null): Promise<Wiring> {
  // Build agent bundle (no-op if already up to date)
  const agentBundler = new AgentBundler();
  try {
    await agentBundler.ensureBuild();
  } catch (err) {
    console.error('[startup] Agent bundle build failed (non-fatal):', (err as Error).message);
  }

  // The hub's own OS / architecture, resolved once here. A hub on an unsupported host still starts; what needs the host refuses with the reason.
  const hubHost = resolveHubHostProfile(hostEnv);
  const repos = buildRepositories(db, hubHost instanceof HostProfileError ? null : hubHost);
  const misaoRuntime = await resolveMisaoRuntimeForHub(
    { env: process.env, homeDir: hostEnv.homeDir, shell: hostEnv.platform === 'win32' ? process.env.ComSpec ?? null : process.env.SHELL || '/bin/bash', hubHost },
    repos.serverRepo.findAll().some((s) => s.type === 'local' && s.defaultMux === 'misao'),
    console,
  );
  const extractHost = (sshHostStr: string): { host: string; port: number } => {
    const atIdx = sshHostStr.indexOf('@');
    let rest = atIdx !== -1 ? sshHostStr.substring(atIdx + 1) : sshHostStr;
    let port = 22;
    const colonIdx = rest.lastIndexOf(':');
    if (colonIdx !== -1) {
      const p = parseInt(rest.substring(colonIdx + 1), 10);
      if (!isNaN(p) && p > 0 && p <= 65535) { port = p; rest = rest.substring(0, colonIdx); }
    }
    return { host: rest, port };
  };
  const findServerByHostPort = (host: string, port: number) => {
    return repos.serverRepo.findAll().find(s => {
      const raw = s.sshHost || s.host;
      if (!raw) return false;
      const parsed = extractHost(raw);
      return parsed.host === host && parsed.port === port;
    });
  };
  const fingerprintStore: FingerprintStore = {
    getFingerprint(host, port) {
      return findServerByHostPort(host, port)?.sshHostFingerprint ?? null;
    },
    saveFingerprint(host, port, fingerprint) {
      const srv = findServerByHostPort(host, port);
      if (srv) repos.serverRepo.updateFingerprint(srv.name, fingerprint);
    },
  };
  // Resolved once here (Resolve at the Boundary) — see scopedAuthFlag.ts's
  // doc comment for why buildServer.ts must read the SAME resolved value
  // (via wiring.scopedAuthEnabled) instead of independently re-reading
  // process.env. Moved ahead of buildSharedInfra (Issue #28 Phase C) so
  // SupervisorRegistry — constructed inside it — can be given the same
  // resolved flag instead of re-reading process.env itself.
  const scopedAuthEnabled = resolveScopedAuthEnabled();
  // '' = no prefix. Resolved once here and handed to everything that names the harness folder (install, prompt azitoctl path).
  const harnessPrefix = resolveHarnessPrefix(process.env.AZITO_HARNESS_PREFIX);
  // Built first: every start and keystroke of the hub goes through the clients it guards.
  const confirmationGate = buildConfirmationGate(db, dataPaths, hostEnv, secretFileGuard);
  const built = buildSharedInfra(agentBundler, publicUrl, localUrl, dataPaths, uiToken, webhookToken, scopedAuthEnabled, harnessPrefix, misaoRuntime, hostEnv, secretFileGuard, hubHost, resolveWindowsAgentOptions(process.env), (name) => repos.serverRepo.findByName(name), db, fingerprintStore, repos.auditLogService);
  const blocked = () => confirmationGate.blockedReason();
  const folderGuard = new FolderGuard(db, async (windowId) => {
    const window = repos.windowRepo.findById(windowId);
    return !window || await windowPresence({ serverRepo: repos.serverRepo, muxDriverRegistry: built.muxDriverRegistry }, window) === 'gone';
  });
  // What registers a window or opens one goes through these, whichever route or service asks.
  const assertFolderStays = (serverName: string, folder: string): void => folderGuard.assertStays(serverName, folder);
  repos.windowRepo.refuseFoldersBeingRemoved(assertFolderStays);
  built.muxDriverRegistry.wrapDrivers((driver) => guardMuxClient(driver, blocked, assertFolderStays));
  const infra = { ...built, tmuxClient: guardMuxClient(built.tmuxClient, blocked, assertFolderStays) };
  const storageStatusService = new StorageStatusService(repos.storageSettingsRepo, infra.storageClient, resolveStorageOnboarding(getDistributionInfo()));
  const pushNotification = buildPushNotificationModule(repos.pushSubRepo);
  const agentHostRecorder = new AgentHostRecorder(repos.serverRepo, infra.transportFactory, Date.now, console);
  const agentUpdater = buildAgentUpdater(agentBundler, infra, repos, agentHostRecorder);
  const agentRecoveryWatchdog = buildAgentRecoveryWatchdog(infra, repos);
  const harnessUpdater = new HarnessUpdater(
    infra.harnessInstaller, infra.transportFactory, repos.serverRepo,
    { webhookToken, uiToken, harnessPrefix },
    infra.serverIsolationMutex,
    { info: (m) => console.log(`[harness-updater] ${m}`), warn: (m) => console.warn(`[harness-updater] ${m}`) },
  );
  // Constructed here, once, and passed to both `buildFetchDistributionService`
  // (which writes to it on every successful distribution) and
  // `buildApplicationServices`/`buildExecuteTaskUseCase` (which read from it
  // via `shouldClearRecordedDistributionRepository` — Issue #87 review,
  // forge/87-mirror follow-up, Important finding 3) — a single shared
  // instance, not two separately-constructed repositories over the same
  // table.
  const distributionStateRepo = new SqliteDistributionStateRepository(db);
  const hubGitIdentity = readHubGitIdentity();
  const hubGitSupport = new HubGitSupport(hostEnv, secretFileGuard, path.join(dataPaths.dir, 'git-support'));
  const fetchDistributionService = buildFetchDistributionService(infra, hubGitSupport, dataPaths, distributionStateRepo, hubGitIdentity);
  // Made below, with the MCP module; asked only when a CLI is launched.
  let cliToolsFor: CliToolsFor | undefined;
  const cliTools: CliToolsFor = (session) => {
    if (!cliToolsFor) throw new Error('The hub is still starting');
    return cliToolsFor(session);
  };
  const cliStarts = new CliConversationHooks({
    conversations: {
      holds: (windowId) => repos.headlessConversations.isCliWindow(windowId),
      isOpenOn: (serverName) => repos.headlessConversations.hasCliConversation(serverName),
      doubt: (serverName) => repos.headlessConversations.doubtCli(serverName),
    },
    locate: panePlaces(infra.muxDriverRegistry, repos.serverRepo, repos.windowRepo),
    record: (windowId, started) => {
      const window = repos.windowRepo.findById(windowId);
      if (window && !window.sleeping) repos.windowRepo.updateClaudeSessionByPane(window.serverName, window.tmuxTarget, 1, started.sessionId, started.configDir, started.explicit);
    },
    warn: (message) => console.warn(message),
  });
  const appServices = buildApplicationServices(infra, repos, uiToken, scopedAuthEnabled, fetchDistributionService, distributionStateRepo, hubGitIdentity, harnessPrefix, cliTools, {
    windowRemade: (windowId) => cliStarts.remade(windowId),
    isRunning: (id) => sessions.isRunning(id),
    cliCertain: (server, session) => sessions.cliCertain(server, session),
  }, folderGuard);
  const resourceGuard = new ResourceGuard(infra.transportFactory, repos.resourceGuardSettingsRepo);
  const executeTaskUseCase = buildExecuteTaskUseCase(infra, repos, appServices, resourceGuard, scopedAuthEnabled, fetchDistributionService, distributionStateRepo, dataPaths, hubGitSupport, hubGitIdentity, harnessPrefix, folderGuard);
  // Made after what it lists; the wiki, made first, tells it through this.
  let waitingItemsWatcher: WaitingItemsWatcher | null = null;
  const wiki = createWikiModule({
    db,
    files: new WikiFiles(dataPaths.wiki),
    run: wikiGitRunner(hostEnv),
    platform: hostEnv.platform,
    env: process.env,
    projects: repos.projectRepo,
    log: { warn: (m) => console.warn(m) },
    changed: () => waitingItemsWatcher?.touch(),
  });

  const messageRepo = new SqliteMessageRepository(db);
  const messageConversations = new Conversations(db, hostEnv.platform, repos.windowRepo);
  // Made after the conversations are built; the closures are called only once they are.
  let messageDispatcher: MessageDispatcher | null = null;
  const messageService = new MessageService({
    repo: messageRepo,
    conversations: messageConversations,
    nudge: () => { if (messageDispatcher) void messageDispatcher.kick(); },
    listSessions: () => sessions.service.list({ archived: false }),
  });

  // What the `@W-` references of a message name. The closures are called only once what they read is made.
  const composeReferences = createReferenceComposer({
    conversations: messageConversations,
    isWindowSleeping: (windowId) => repos.windowRepo.findById(windowId)?.sleeping === true,
    isWindowWorking: (windowId) => agentActivityMonitor.snapshot().some((entry) => entry.windowId === windowId),
    chatActivity: (sessionId) => sessions.service.summary(sessionId).activity,
  });

  const actionService = new ActionService(new SqliteActionRepository(db), repos.threadRepo, (action) => {
    infra.notificationBus.emit({ type: 'action:updated', payload: { actionId: action.id, threadId: action.threadId } });
  });

  const threadNoteService = new ThreadNoteService(repos.threadNoteRepo, infra.notificationBus);
  const conversationThreadTools = new ConversationThreadTools({
    findSession: (id) => repos.headlessConversations.find(id),
    servers: repos.serverRepo,
    threads: repos.threadRepo,
    // The archive service is made below; asked only when an agent creates a subthread.
    archive: { underParent: (parentId, work) => threadArchiveService.underParent(parentId, work) },
    actions: actionService,
    // The delivery is made below; asked only when an agent reads an answer.
    answers: { handOver: (actionId) => actionDelivery.handOver(actionId) },
    references: repos.threadReferenceRepo,
    notes: threadNoteService,
    notificationBus: infra.notificationBus,
  });

  const mcp = createMcpModule({
    db,
    wiki,
    messages: messageService,
    threads: conversationThreadTools,
    // The conversations are made below; asked only when an agent reports.
    steps: stepToolServices(new StepReports(new SqliteStepSessionRepository(db), new SqliteStepsRunStore(db)), (sessionId) => sessions.service.catchUp(sessionId)),
    serverRepo: repos.serverRepo,
    // Not `localUrl` (the hooks' 127.0.0.1): a hub bound to a Tailscale address is not listening there.
    hubAddress: () => ownHubUrl(listeningAddress(), Object.values(os.networkInterfaces()).flatMap((list) => list ?? []).map((i) => i.address)),
    holdsRunner: (sessionId) => sessions.holdsRunner(sessionId),
    isOpening: (sessionId) => sessions.isOpening(sessionId),
    warn: (message) => console.warn(message),
  });
  cliToolsFor = cliToolsFiles({
    tools: mcp.tools, root: path.join(dataPaths.dir, 'sessions'), dbGeneration: CURRENT_GENERATION, guard: secretFileGuard,
    warn: (message) => console.warn(message),
    remote: async (session) => {
      const server = repos.serverRepo.findByName(session.serverName);
      if (server?.type !== 'agent') return null;
      return remoteCliTarget({
        transportFactory: infra.transportFactory, server, at: remoteHubEndpoint(publicUrl),
        hubId: readHubId(dataPaths.dir), dbGeneration: CURRENT_GENERATION, sessionId: session.id,
      });
    },
    host: (session) => {
      const server = repos.serverRepo.findByName(session.serverName);
      if (!server) throw new Error(`Server not found: ${session.serverName}`);
      return { platform: infra.transportFactory.hostProfileFor(server)?.platform ?? 'linux', env: server.type === 'local' ? process.env : {} };
    },
  });
  // On every start, not in a migration: an older hub may have made conversations since. A failure stops the start.
  repos.threadConversations.adoptLoose();
  const sessions = createSessions({
    folders: folderGuard,
    db,
    windows: repos.windowRepo,
    // Made further below; asked only when a window is moved.
    hasPendingQuestion: (windowId) => interactionMonitor.hasNamedQuestion(windowId),
    cliStarts,
    // Made further below; asked only when a CLI window could not be made.
    appControlBlocksMisao: () => systemUpdateModule.misaoService.isBlockedByAppControl(),
    dataDir: dataPaths.dir,
    hostEnv,
    env: process.env,
    secretFileGuard,
    runnerCommand: runnerCommand(getReleaseInfo() ? getBundleRoot() : null),
    claudeCommand: ['claude'],
    mutex: infra.sessionMutex,
    publicHubEndpoint: remoteHubEndpoint(publicUrl),
    // As a window the user opens (hubPaneEnv and uiTokenEnvForServer), without the webhook token.
    claudeEnv: (server) => ({
      AZITO_URL: hubUrlForServer({ publicUrl, localUrl, webhookToken, harnessPrefix }, server),
      AZITO_PREFIX: harnessPrefix,
      ...uiTokenEnvForServer(uiToken, server),
    }),
    terminal: (gate) => new SessionTerminal({
      windowRepo: repos.windowRepo,
      muxDriverRegistry: infra.muxDriverRegistry,
      serverRepo: repos.serverRepo,
      serverIsolationMutex: infra.serverIsolationMutex,
      transportFactory: infra.transportFactory,
      uiTokenEnv: (server) => uiTokenEnvForServer(uiToken, server),
      claudeCommand: ['claude'],
      claudeFolder: claudeFolders(infra.transportFactory, localAgentHomesFromEnv(process.env).claudeConfigDir),
      trustFolder: (terminal, server, folder, configDir) => terminal.trustFolder(infra.transportFactory.getTransport(server), folder, configDir),
      cliTools,
      warn: (message) => console.warn(message),
      windowsChanged: (serverName) => {
        invalidateSessionCache(serverName);
        infra.notificationBus.emit({ type: 'sessions:updated', payload: { serverName } });
        // A project's window list is read again on this one.
        infra.notificationBus.emit({ type: 'workspace:refresh', payload: {} });
      },
    }, gate),
    cgroup: hostEnv.platform === 'linux' ? systemdProbe(process.getuid!(), process.env) : null,
    timing: DEFAULT_RUNNER_TIMING,
    reconcileIntervalMs: RECONCILE_INTERVAL_MS,
    maxChatsOf: (serverName) => maxChatsOfServer(repos.serverRepo, serverName),
    serverLock: infra.serverIsolationMutex,
    harnessPrefix,
    blocked,
    configDir: localAgentHomesFromEnv(process.env).claudeConfigDir,
    serverRepo: repos.serverRepo,
    projectServerRepo: repos.projectServerRepo,
    transportFactory: infra.transportFactory,
    worktreeServiceFactory: infra.worktreeServiceFactory,
    resourceGuard,
    transcriptSourceProvider: appServices.transcriptSourceProvider,
    threads: conversationsOfOpenProjects(appServices.threadGate, repos.threadConversations),
    assertProjectOpen: (projectId) => appServices.threadGate.assertProjectOpen(projectId),
    threadChanged: (threadId) => infra.notificationBus.emit({ type: 'thread:updated', payload: { threadId } }),
    composeReferences: (text, sessionId) => composeReferences(text, { sessionId }),
    answerContinued: (from, to) => actionService.answerContinued(from, to),
    notify: (sessionId) => infra.notificationBus.emit({ type: 'agent-session:updated', payload: { sessionId } }),
    tools: mcp.tools,
    waiting: (event) => infra.notificationBus.emit({ type: 'agent-session:waiting', payload: event }),
    warn: (message) => console.warn(message),
  });
  const announceRun = runAnnouncer(infra.notificationBus, repos.taskRepo);
  let automationFires: AutomationFireRunner | null = null;
  const stepExecution = createStepExecution({
    folders: folderGuard,
    db,
    sessions,
    taskRepo: repos.taskRepo,
    serverRepo: repos.serverRepo,
    transportFactory: infra.transportFactory,
    worktreeServiceFactory: infra.worktreeServiceFactory,
    contentExtractor: infra.contentExtractor,
    git: new GitDiffService(infra.transportFactory),
    hubGitIdentity,
    localHomes: localAgentHomesFromEnv(process.env),
    dataDir: dataPaths.dir,
    warn: (message) => console.warn(message),
    timing: DEFAULT_STEP_TIMING,
    pullRequests: { projectRepo: repos.projectRepo, gitProvider: infra.gitProvider },
    batch: {
      merge: new BatchMerge({
        db,
        serverRepo: repos.serverRepo,
        transportFactory: infra.transportFactory,
        hooksArgs: hubGitSupport.hooksPathArgs(),
        hubGitIdentity,
        timeoutMs: DEFAULT_MERGE_TIMEOUT_MS,
        warn: (message) => console.warn(message),
      }),
      gate: appServices.threadGate,
      // Made below, from the runner made here.
      starter: () => workflowRunStarter,
      timing: DEFAULT_BATCH_TIMING,
    },
    changed: (run, moved) => {
      waitingItemsWatcher?.touch();
      announceRun(run.taskId, moved);
      // Made below; a run changes only once something has started one.
      automationFires?.runChanged(run);
    },
  });
  const messageDispatcherInstance = new MessageDispatcher({
    repo: messageRepo,
    conversations: messageConversations,
    carrier: new NoticeRouter({
      conversations: messageConversations,
      isMoving: (windowId) => sessions.adoption.isMoving(windowId),
      chat: new ChatNoticeCarrier({
        conversations: messageConversations,
        sessions: () => sessions.service,
        warn: (message) => console.warn(message),
      }),
      terminal: new TerminalCarrier({
        conversations: messageConversations,
        wakers: {
          claude_socket: new ClaudeSocketWaker({
            homeDir: hostEnv.homeDir,
            envConfigDir: localAgentHomesFromEnv(process.env).claudeConfigDir,
            platform: hostEnv.platform,
            uid: typeof process.getuid === 'function' ? process.getuid() : null,
          }),
          codex_queue: new CodexQueueWaker({
            codexHome: localAgentHomesFromEnv(process.env).codexHome,
            env: process.env,
            transcriptSource: new CodexTranscriptSource(path.join(
              localAgentHomesFromEnv(process.env).codexHome ?? path.join(hostEnv.homeDir, '.codex'), 'sessions',
            )),
            inspectWindow: createCodexWindowProbe({
              platform: hostEnv.platform,
              findWindow: (windowId) => repos.windowRepo.findById(windowId),
              findServer: (serverName) => repos.serverRepo.findByName(serverName),
              mux: { resolve: (server) => infra.muxDriverRegistry.resolve(server) },
              listProcesses: (server) => infra.transportFactory.getTransport(server).listProcesses(),
            }),
            run: (spec) => runCommandSpec(spec, { ...runHostOf(hostEnv), isolatedEnv: true }),
            warn: (message) => console.warn(message),
          }),
        },
        chatOutcome: (noticeId) => {
          const turn = sessions.service.turnOfCommand(noticeId);
          return turn === null ? null : chatNoticeOutcome(turn, sessions.service.commandState(noticeId));
        },
        readCommand: (messageId) => azitoMessageReadCommand(process.execPath, localAzitoMessageScript(), messageId),
        warn: (message) => console.warn(message),
      }),
    }),
    warn: (message) => console.warn(message),
    isBlocked: () => confirmationGate.blockedReason() !== null,
  });
  messageDispatcher = messageDispatcherInstance;
  sessions.events.subscribe((sessionId) => messageDispatcherInstance.conversationChanged(sessionId));

  const actionDelivery = new ActionDelivery({
    actions: actionService,
    sessions: sessions.service,
    isWaitingForUser: (sessionId) => sessions.requests.isWaitingForUser(sessionId),
    isBlocked: () => confirmationGate.blockedReason() !== null,
    warn: (message) => console.warn(message),
  });
  sessions.events.subscribe((sessionId) => actionDelivery.conversationChanged(sessionId));
  infra.notificationBus.on(({ type }) => {
    if (type === 'action:updated') void actionDelivery.kick();
  });

  const paneHandleResolver = new PaneHandleResolver(infra.muxDriverRegistry, repos.windowRepo, repos.serverRepo);
  const interactionMonitor = new InteractionMonitor(repos.windowRepo, paneHandleResolver);
  const agentActivityMonitor = buildAgentActivityMonitor(infra, repos, executeTaskUseCase, appServices.sessionCaptureService, appServices.windowActivityStatusService, paneHandleResolver, infra.muxDriverRegistry, interactionMonitor, cliStarts);
  executeTaskUseCase.setActivitySource(agentActivityMonitor);
  const taskCleanupService = new TaskCleanupService({
    taskRepo: repos.taskRepo,
    serverRepo: repos.serverRepo,
    worktreeServiceFactory: infra.worktreeServiceFactory,
    transportFactory: infra.transportFactory,
    projectServerRepo: repos.projectServerRepo,
    projectRepo: repos.projectRepo,
    muxDriverRegistry: infra.muxDriverRegistry,
    windowRepo: repos.windowRepo,
    logRepo: repos.logRepo,
    taskTempFiles: infra.taskTempFiles,
    folders: folderGuard,
  });
  const taskThreadRunCloser = new TaskThreadRunCloser({
    taskRepo: repos.taskRepo,
    taskCleanupService,
    executeTaskUseCase,
    windowRepo: repos.windowRepo,
    projectRepo: repos.projectRepo,
    logRepo: repos.logRepo,
    auditLog: repos.auditLogService,
    log: { warn: (message) => console.warn(message) },
    stopStepRuns: (taskId) => stepExecution.runner.stopTask(taskId),
  });
  /** What a run of a workflow is made from: a start and an automation's preview read the same. */
  const runSources = {
    runs: repos.runRepo,
    projectRepo: repos.projectRepo,
    projectServerRepo: repos.projectServerRepo,
    serverRepo: repos.serverRepo,
    projectSecretRepo: repos.projectSecretRepo,
    folderRefusal: projectFolderRefusal(new StartLocationPolicy({
      serverRepo: repos.serverRepo, projectServerRepo: repos.projectServerRepo,
      transportFactory: infra.transportFactory, worktreeServiceFactory: infra.worktreeServiceFactory,
    }), repos.headlessConversations),
    transportFactory: infra.transportFactory,
    worktreeServiceFactory: infra.worktreeServiceFactory,
    workflowLoader: infra.workflowLoader,
    profiles: repos.executionProfileRepo,
    sidekickLoader: infra.sidekickPackageLoader,
  };
  const workflowRunStarter = new WorkflowRunStarter({
    gitProvider: infra.gitProvider,
    folders: folderGuard,
    db,
    ...runSources,
    items: new SqliteRunItemRepository(db),
    threads: repos.threadRepo,
    tasks: repos.taskRepo,
    store: new SqliteStepsRunStore(db),
    rows: new SqliteRunStepRepository(db),
    runner: stepExecution.runner,
    gate: appServices.threadGate,
    resourceGuard,
    isExecuting: (taskId) => executeTaskUseCase.isExecuting(taskId),
    announce: announceRun,
  });
  const automationRepo = new SqliteAutomationRepository(db);
  const automationFireRepo = new SqliteAutomationFireRepository(db);
  const threadArchiveService = new ThreadArchiveService(repos.threadRepo, taskThreadRunCloser, sessions.putAway, appServices.threadGate);
  const automationIssueRepo = new SqliteAutomationIssueRepository(db);
  const issueBaseline = new IssueBaseline({
    reader: infra.gitProvider, projectRepo: repos.projectRepo, issues: automationIssueRepo, warn: (message) => console.warn(message),
  });
  const automationPreview = new AutomationPreview({
    baseline: issueBaseline,
    ...runSources,
    repo: automationRepo,
    threads: repos.threadRepo,
    gitProvider: infra.gitProvider,
    auditLog: repos.auditLogService,
  });
  const worktreeCleanup: AutomationWorktreeCleanup = new AutomationWorktreeCleanup({
    fires: automationFireRepo,
    automations: automationRepo,
    worktrees: taskCleanupService,
    runs: repos.runRepo,
    store: new SqliteStepsRunStore(db),
    rows: new SqliteRunStepRepository(db),
    steps: stepExecution.runner,
    gate: appServices.threadGate,
    // The runner is made below, from this.
    isHeld: (automationId) => fireRunner.isHeld(automationId),
    serverRepo: repos.serverRepo,
    transportFactory: infra.transportFactory,
    worktreeServiceFactory: infra.worktreeServiceFactory,
    notificationBus: infra.notificationBus,
    now: Date.now,
    warn: (message) => console.warn(message),
  });
  const fireRunner: AutomationFireRunner = new AutomationFireRunner({
    fires: automationFireRepo,
    automations: automationRepo,
    threads: repos.threadRepo,
    fireThreads: new AutomationFireThreads({
      fires: automationFireRepo,
      threads: repos.threadRepo,
      threadArchive: threadArchiveService,
      notificationBus: infra.notificationBus,
      warn: (message) => console.warn(message),
    }),
    outcomes: new AutomationOutcomes({ automations: automationRepo, auditLog: repos.auditLogService, notificationBus: infra.notificationBus }),
    check: {
      automations: automationRepo,
      threads: repos.threadRepo,
      threadArchive: threadArchiveService,
      preview: automationPreview,
      fires: automationFireRepo,
      store: new SqliteStepsRunStore(db),
      recheck: { reader: infra.gitProvider, projectRepo: repos.projectRepo, warn: (message) => console.warn(message) },
      issues: automationIssueRepo,
      isBlocked: () => confirmationGate.blockedReason() !== null,
      now: Date.now,
    },
    cleanup: worktreeCleanup,
    starter: workflowRunStarter,
    runs: repos.runRepo,
    store: new SqliteStepsRunStore(db),
    rows: new SqliteRunStepRepository(db),
    announce: announceRun,
    auditLog: repos.auditLogService,
    notificationBus: infra.notificationBus,
    now: Date.now,
    warn: (message) => console.warn(message),
  });
  automationFires = fireRunner;
  const automationService = new AutomationService({
    repo: automationRepo,
    fires: automationFireRepo,
    runner: fireRunner,
    threads: repos.threadRepo,
    gate: appServices.threadGate,
    projectRepo: repos.projectRepo,
    workflowLoader: infra.workflowLoader,
    gitProvider: infra.gitProvider,
    auditLog: repos.auditLogService,
    notificationBus: infra.notificationBus,
    preview: automationPreview,
    cleanup: worktreeCleanup,
    issues: automationIssueRepo,
    baseline: issueBaseline,
    now: Date.now,
  });
  const automationIssueWatch = new AutomationIssueWatch({
    automations: automationRepo,
    issues: automationIssueRepo,
    fires: automationFireRepo,
    reader: infra.gitProvider,
    projectRepo: repos.projectRepo,
    threads: repos.threadRepo,
    threadArchive: threadArchiveService,
    runner: fireRunner,
    check: { fires: automationFireRepo, store: new SqliteStepsRunStore(db) },
    isBlocked: () => confirmationGate.blockedReason() !== null,
    notificationBus: infra.notificationBus,
    clock: systemClock,
    warn: (message) => console.warn(message),
  });
  const automationSchedule = new AutomationSchedule({
    automations: automationRepo,
    fires: automationFireRepo,
    runner: fireRunner,
    isBlocked: () => confirmationGate.blockedReason() !== null,
    notificationBus: infra.notificationBus,
    clock: systemClock,
    warn: (message) => console.warn(message),
  });
  const automationTrial = new AutomationTrial({
    ...runSources,
    reader: infra.gitProvider,
    repo: automationRepo,
    fires: automationFireRepo,
    runner: fireRunner,
    threads: repos.threadRepo,
    gitProvider: infra.gitProvider,
    gate: appServices.threadGate,
    auditLog: repos.auditLogService,
    now: Date.now,
  });
  const answerSources = {
    action: actionSource({ actions: actionService, threads: repos.threadRepo, warn: (message) => console.warn(message) }),
    session_request: sessionRequestSource({
      requests: sessions.requests, service: sessions.service, sessions: repos.headlessConversations, warn: (message) => console.warn(message),
    }),
    wiki_proposal: wikiProposalSource({ wiki, sessions: repos.headlessConversations, warn: (message) => console.warn(message) }),
    run_decision: runDecisionSource({
      db, taskRepo: repos.taskRepo, unitRepo: repos.unitRepo, projectRepo: repos.projectRepo,
      projectServerRepo: repos.projectServerRepo, serverRepo: repos.serverRepo, logRepo: repos.logRepo,
      executeTaskUseCase, warn: (message) => console.warn(message),
    }),
    execution_approval: executionApprovalSource({
      db, taskRepo: repos.taskRepo, logRepo: repos.logRepo, unitRepo: repos.unitRepo, projectRepo: repos.projectRepo,
      projectServerRepo: repos.projectServerRepo, serverRepo: repos.serverRepo, projectSecretRepo: repos.projectSecretRepo,
      unitTypeLoader: infra.unitTypeLoader, sidekickLoader: infra.sidekickPackageLoader, windowRepo: repos.windowRepo,
      respawnService: appServices.windowRespawnService, executeTaskUseCase, taskRestoreService: appServices.taskRestoreService,
      threadArchiveService, auditLog: repos.auditLogService, transportFactory: infra.transportFactory, scopedAuthEnabled,
      warn: (message) => console.warn(message),
    }),
    run_step: runStepSource({ waiting: new WaitingSteps(db, (message) => console.warn(message)), runner: stepExecution.runner }),
    run_item: runItemSource({ waiting: new WaitingBatchItems(db), batch: stepExecution.batch }),
    automation_fire: automationFireSource({
      fires: automationFireRepo,
      automations: automationRepo,
      approval: new AutomationFireApproval({
        fires: automationFireRepo, automations: automationRepo, threads: repos.threadRepo, threadArchive: threadArchiveService,
        runner: fireRunner, auditLog: repos.auditLogService, notificationBus: infra.notificationBus,
      }),
      preview: automationPreview,
      warn: (message) => console.warn(message),
    }),
  };
  const heldAnswers = new HeldAnswerService({
    repo: new SqliteHeldAnswerRepository(db),
    sources: answerSources,
    blocked,
    clock: systemClock,
    delayMs: SEND_DELAY_MS,
    changed: ({ id, source, itemId, state }) => {
      infra.notificationBus.emit({ type: 'held-answer:updated', payload: { id, source, itemId, state } });
    },
    warn: (message) => console.warn(message),
  });
  const waitingItems = new WaitingItems({
    sources: answerSources,
    names: new SqliteWaitingNamesRepository(db),
    held: () => heldAnswers.list(),
    warn: (message) => console.warn(message),
  });
  const watcher = new WaitingItemsWatcher({
    items: waitingItems,
    changed: () => infra.notificationBus.emit({ type: 'waiting-items:updated', payload: {} }),
    clock: systemClock,
    warn: (message) => console.warn(message),
  });
  watcher.start();
  waitingItemsWatcher = watcher;
  infra.notificationBus.on(({ type }) => {
    if (type === 'action:updated' || type === 'agent-session:updated' || type === 'thread:updated' || type === 'task:status') watcher.touch();
  });
  const threadViews = new ThreadViews(new SqliteThreadViewRepository(db), (sessionIds) => sessions.service.activitiesOf(sessionIds));
  const threadChanges = new ThreadChanges({
    places: new SqliteThreadPlaceRepository(db),
    servers: repos.serverRepo,
    git: new GitDiffService(infra.transportFactory),
  });
  const threadArtifacts = new ThreadArtifacts(
    new SqliteThreadArtifactRepository(db),
    (sessionIds) => wiki.queries.sessionProposals({ role: 'operator' }, sessionIds),
  );
  const systemUpdateModule = buildSystemUpdateModule(db, dataPaths, repos, infra.misao, hostEnv, secretFileGuard, launchedByTaskScheduler);

  return {
    wiki,
    actionService,
    actionDelivery,
    threadNoteService,
    heldAnswers,
    waitingItems,
    waitingItemsWatcher,
    waitNumberOfTask: (taskId, status) => waitNumberOfTask(db, taskId, status),
    mcp,
    composeReferences,
    messages: { service: messageService, dispatcher: messageDispatcherInstance, repo: messageRepo, conversations: messageConversations },
    uiToken,
    confirmationGate,
    cliWrapperState: () => {
      const bundleRoot = getBundleRoot();
      return bundleRoot === null ? 'absent' : inspectCliWrapper({ platform: hostEnv.platform, homeDir: hostEnv.homeDir, bundleRoot });
    },
    mediaSigningKey: Buffer.from(hkdfSync('sha256', uiToken, 'azito', 'media-url', 32)),
    webhookToken,
    storageStatusService,
    agentBundler,
    ...infra,
    ...repos,
    ...pushNotification,
    agentUpdater,
    agentRecoveryWatchdog,
    localMisaoWatchdog: buildLocalMisaoWatchdog(systemUpdateModule.misaoService),
    appControlBlocksMisao: buildAppControlProbe(infra, systemUpdateModule.misaoService),
    harnessUpdater,
    agentHostRecorder,
    ...appServices,
    executeTaskUseCase,
    threadArchiveService,
    taskCleanupService,
    folderGuard,
    threadViews,
    threadChanges,
    threadArtifacts,
    agentActivityMonitor,
    interactionMonitor,
    paneHandleResolver,
    resourceGuard,
    sessions,
    stepExecution,
    workflowRunStarter,
    automationService,
    automationPreview,
    automationTrial,
    automationFires: fireRunner,
    automationSchedule,
    automationIssueWatch,
    scopedAuthEnabled,
    harnessPrefix,
    hubGitSupport,
    distributionStateRepo,
    fetchDistributionService,
    ...systemUpdateModule,
  };
}
