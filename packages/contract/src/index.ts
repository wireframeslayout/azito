import type { RouteDefinition, WebSocketDefinition } from './route';
import { inputCandidateRouteContract } from './routes/inputCandidates';
import { agentRouteContract } from './routes/agents';
import { auditRouteContract } from './routes/audit';
import { operationRouteContract } from './routes/operations';
import { runRouteContract } from './routes/runs';
import { threadReferenceRouteContract } from './routes/threadReferences';
import { threadChangeRouteContract } from './routes/threadChanges';
import { threadActivityRouteContract } from './routes/threadActivity';
import { threadMarkRouteContract } from './routes/threadMarks';
import { threadArtifactRouteContract } from './routes/threadArtifacts';
import { sidekickRouteContract } from './routes/sidekicks';
import { supervisorRouteContract } from './routes/supervisors';
import { systemRouteContract } from './routes/system';
import { taskRouteContract } from './routes/tasks';
export { taskStatusSchema, type TaskStatus } from './routes/tasks';
export { issueReferenceSchema } from './routes/threads';
import { transcriptRouteContract } from './routes/transcripts';
import { unitRouteContract } from './routes/units';
import { workflowRouteContract } from './routes/workflows';
import { threadRouteContract } from './routes/threads';
import { automationRouteContract } from './routes/automations';
import { workflowRunRouteContract } from './routes/workflowRuns';
import { profileRouteContract } from './routes/profiles';
import { usageRouteContract } from './routes/usage';
import { webhookRouteContract } from './routes/webhooks';
import { fileRouteContract } from './routes/files';
import { fileUploadRouteContract } from './routes/fileUpload';
import { gitRouteContract } from './routes/git';
import { projectRemoteRouteContract } from './routes/projectRemote';
import { projectRouteContract } from './routes/projects';
import { storageRouteContract } from './routes/storage';
import { eventsWebSocket } from './events';
import { hubWebSockets } from './sockets';
import { clientRouteContract } from './routes/clients';
import { databaseGenerationRouteContract } from './routes/databaseGeneration';
import { healthRouteContract } from './routes/health';
import { mediaRouteContract } from './routes/media';
import { notificationRouteContract } from './routes/notifications';
import { phasePromptRouteContract } from './routes/phasePrompts';
import { agentSessionRouteContract } from './routes/agentSessions';
import { sessionBrowseRouteContract } from './routes/sessionBrowse';
import { browserRouteContract } from './routes/browser';
import { serverOpsRouteContract } from './routes/serverOps';
import { serverRouteContract } from './routes/servers';
import { sessionRouteContract } from './routes/sessions';
import { wikiRouteContract } from './routes/wiki';
import { actionRouteContract } from './routes/actions';
import { heldAnswerRouteContract } from './routes/heldAnswers';
import { waitingItemRouteContract } from './routes/waitingItems';
export { wikiProposalAnswerSchema, runDecisionAnswerSchema, runStepAnswerSchema, runItemAnswerSchema, automationFireAnswerSchema, titleKeySchema, choiceLabelKeySchema, STEP_TEXT_MAX } from './routes/heldAnswers';
export { actionAnswerSchema, actionContentSchema, actionWithdrawReasonSchema } from './routes/actions';
import { mcpRouteContract } from './routes/mcp';
import { messageRouteContract } from './routes/messages';
export { WIKI_CONFLICTS, WIKI_PAGE_KINDS, WIKI_PROPOSAL_STATUSES } from './routes/wiki';
export { EFFORTS, EXECUTION_HARNESSES, MODEL_PATTERN, modelSchema, PERMISSION_MODES, type Effort, type ExecutionHarness, type PermissionMode } from './executionSettings';
import { windowAttachmentRouteContract } from './routes/windowAttachments';
import { windowFileRouteContract } from './routes/windowFiles';
import { windowRouteContract } from './routes/windows';
import { threadNoteRouteContract } from './routes/threadNotes';
export { threadNoteBodySchema, threadNoteWriteSchema } from './routes/threadNotes';

export type { KeptWorktreeCode, KeptWorktreeView } from './keptWorktree';
export type { UnclosedWindowView, UnendedConversationView, UnitPlaceView, ProjectLeftBehindView } from './projectDeletion';
export { apiErrorSchema, fileField, invalidRequestSchema, type ApiError, type InvalidRequest } from './common';
export { buildOpenApi, renderOpenApi } from './openapi';
export { notificationEventSchema, type NotificationEventMessage } from './events';
export {
  browserClientMessageSchema, browserServerMessageSchema, taskLogMessageSchema, terminalControlSchema, terminalErrorSchema,
  type BrowserClientMessage, type BrowserServerMessage, type TaskLogMessage, type TerminalControlMessage, type TerminalErrorMessage,
} from './sockets';
export {
  parseRouteKey, successStatuses,
  type HttpMethod, type RouteDefinition, type RouteKey, type SuccessStatus, type WebSocketDefinition,
} from './route';
export { routeAccess, type AccessKey, type RouteAccess, type TaskAccess } from './access';
export type * from './types';
export type { ContractTranscriptBlock } from './routes/transcripts';
export type { AddReferenceBody, ThreadReference, UpdateReferenceBody } from './routes/threadReferences';
export type { ThreadActivityEvent } from './routes/threadActivity';
export type { ThreadMarks } from './routes/threadMarks';
export type { ThreadArtifact } from './routes/threadArtifacts';
export type { ChangePlace } from './routes/threadChanges';
export type { BatchCandidate, FileList, StepFiles, WorkflowRunPreview, WorkflowRunProgress, WorkflowRunRequest, WorkflowRunStart } from './routes/workflowRuns';
export type {
  AutomationCreate, AutomationFireView, AutomationPreviewView, AutomationTarget, AutomationTrialPreview, AutomationTrialStart, AutomationTrigger,
  AutomationUpdate, AutomationView,
} from './routes/automations';

/** Raised when a change breaks an existing client (adding routes or fields does not). */
export const API_VERSION = 1;

/** Names of optional capabilities a client may look for in `GET /api/health`. A feature adds its name here when it ships. */
export const API_FEATURES: readonly string[] = [];

/** Written out, so that the declaration names each part: inferred, it is longer than the compiler writes out (TS7056). */
type Contract =
  & typeof healthRouteContract
  & typeof inputCandidateRouteContract
  & typeof fileRouteContract
  & typeof fileUploadRouteContract
  & typeof gitRouteContract
  & typeof projectRemoteRouteContract
  & typeof projectRouteContract
  & typeof storageRouteContract
  & typeof agentRouteContract
  & typeof auditRouteContract
  & typeof operationRouteContract
  & typeof runRouteContract
  & typeof threadReferenceRouteContract
  & typeof threadActivityRouteContract
  & typeof threadMarkRouteContract
  & typeof threadArtifactRouteContract
  & typeof sidekickRouteContract
  & typeof supervisorRouteContract
  & typeof systemRouteContract
  & typeof taskRouteContract
  & typeof transcriptRouteContract
  & typeof unitRouteContract
  & typeof usageRouteContract
  & typeof webhookRouteContract
  & typeof clientRouteContract
  & typeof databaseGenerationRouteContract
  & typeof mediaRouteContract
  & typeof notificationRouteContract
  & typeof phasePromptRouteContract
  & typeof agentSessionRouteContract
  & typeof sessionBrowseRouteContract
  & typeof browserRouteContract
  & typeof serverOpsRouteContract
  & typeof serverRouteContract
  & typeof sessionRouteContract
  & typeof wikiRouteContract
  & typeof actionRouteContract
  & typeof heldAnswerRouteContract
  & typeof waitingItemRouteContract
  & typeof mcpRouteContract
  & typeof messageRouteContract
  & typeof windowAttachmentRouteContract
  & typeof windowFileRouteContract
  & typeof windowRouteContract
  & typeof workflowRouteContract
  & typeof automationRouteContract
  & typeof profileRouteContract
  & typeof threadRouteContract
  & typeof workflowRunRouteContract
  & typeof threadNoteRouteContract
  & typeof threadChangeRouteContract;

export const contract: Contract = {
  ...healthRouteContract,
  ...inputCandidateRouteContract,
  ...fileRouteContract,
  ...fileUploadRouteContract,
  ...gitRouteContract,
  ...projectRemoteRouteContract,
  ...projectRouteContract,
  ...storageRouteContract,
  ...agentRouteContract,
  ...auditRouteContract,
  ...operationRouteContract,
  ...runRouteContract,
  ...threadReferenceRouteContract,
  ...threadActivityRouteContract,
  ...threadMarkRouteContract,
  ...threadArtifactRouteContract,
  ...sidekickRouteContract,
  ...supervisorRouteContract,
  ...systemRouteContract,
  ...taskRouteContract,
  ...transcriptRouteContract,
  ...unitRouteContract,
  ...usageRouteContract,
  ...webhookRouteContract,
  ...clientRouteContract,
  ...databaseGenerationRouteContract,
  ...mediaRouteContract,
  ...notificationRouteContract,
  ...phasePromptRouteContract,
  ...agentSessionRouteContract,
  ...sessionBrowseRouteContract,
  ...browserRouteContract,
  ...serverOpsRouteContract,
  ...serverRouteContract,
  ...agentSessionRouteContract,
  ...sessionRouteContract,
  ...wikiRouteContract,
  ...actionRouteContract,
  ...heldAnswerRouteContract,
  ...waitingItemRouteContract,
  ...mcpRouteContract,
  ...messageRouteContract,
  ...windowAttachmentRouteContract,
  ...windowFileRouteContract,
  ...windowRouteContract,
  ...workflowRouteContract,
  ...automationRouteContract,
  ...profileRouteContract,
  ...threadRouteContract,
  ...workflowRunRouteContract,
  ...threadNoteRouteContract,
  ...threadChangeRouteContract,
} satisfies Record<string, RouteDefinition>;

/** Every `/ws` mode a client uses (`/ws/supervisor` and the agent's misao relay are not written). */
export const webSockets = { events: eventsWebSocket, ...hubWebSockets } satisfies Record<string, WebSocketDefinition>;
