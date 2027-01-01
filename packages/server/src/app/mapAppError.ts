import { LocalNetworkPermissionError } from '../modules/servers/localNetworkDiagnosis';
import { MuxDriverUnavailableError, MuxOperationUnsupportedError } from '../modules/tmux/MuxCapabilityError';
import { HostProfileError } from '../shared/os/hostProfile';
import { AgentLocalNetworkPermissionError, AgentUnreachableError } from '../modules/servers/transport/AgentUnreachableError';
import { SessionError } from '../modules/sessions/Session';
import { ConversationHeldError } from '../modules/agents/ConversationGate';
import { ConversationCheckError } from '../modules/agents/ConversationCheckError';
import { GitNotFoundError } from '../shared/exec/commandSpec';
import { WorktreeError } from '../modules/git/GitDiffService';
import { ExecutionBlockedError } from '../modules/system/generation/ExecutionBlockedError';
import { OwnedByBatchError, RunEngineUnsupportedError, RunWorktreeKeptError, StepsStillRunningError, RUN_ENGINE_UNSUPPORTED_CODE } from '../modules/runs/runEngine';
import { WikiError } from '../modules/wiki/wikiTypes';
import { ExecutionProfileError } from '../modules/profiles/ExecutionProfile';
import { ThreadError } from '../modules/threads/Thread';
import { StepRequestOutdatedError } from '../modules/workflows/steps/errors';
import { FolderBeingRemovedError } from '../shared/folderBeingRemoved';

export interface AppErrorResponse {
  status: number;
  body: Record<string, unknown>;
}

/** Maps domain errors that have a dedicated HTTP answer; null means "use the default error handler". */
export function mapAppError(err: unknown): AppErrorResponse | null {
  if (err instanceof FolderBeingRemovedError) return { status: 409, body: { error: err.message, code: err.code } };
  if (err instanceof ExecutionBlockedError) return { status: 409, body: { error: err.message, code: err.reason } };
  if (err instanceof RunEngineUnsupportedError) return { status: 409, body: { error: err.message, code: RUN_ENGINE_UNSUPPORTED_CODE } };
  if (err instanceof RunWorktreeKeptError || err instanceof StepsStillRunningError) return { status: 409, body: { error: err.message, code: err.code } };
  if (err instanceof OwnedByBatchError) return { status: 409, body: { error: err.message, code: err.code, parentThreadId: err.parentThreadId } };
  if (err instanceof ThreadError && (err.code === 'project_closing' || err.code === 'thread_closing' || err.code === 'steps_still_running')) return { status: 409, body: { error: err.message, code: err.code } };
  if (err instanceof StepRequestOutdatedError) return { status: 409, body: { error: err.message, code: err.code } };
  if (err instanceof LocalNetworkPermissionError) return { status: 503, body: { error: err.message, code: err.code, detail: err.detail } };
  if (err instanceof MuxDriverUnavailableError) {
    return { status: 503, body: { error: 'mux_driver_unavailable', kind: err.kind, reason: err.reason } };
  }
  if (err instanceof AgentUnreachableError) {
    return { status: 503, body: { error: 'agent_unreachable', server: err.serverName, reason: err.reason, ...(err instanceof AgentLocalNetworkPermissionError ? { code: err.code, detail: err.detail } : {}) } };
  }
  if (err instanceof MuxOperationUnsupportedError) {
    return { status: 501, body: { error: 'mux_operation_unsupported', kind: err.kind, operation: err.operation } };
  }
  if (err instanceof HostProfileError) {
    // `error` is the reason in words, like the other install routes answer: the UI shows it as it is. `code` is `unsupported_os` / `unsupported_host`.
    return { status: 501, body: { error: err.message, code: err.code } };
  }
  if (err instanceof SessionError) return { status: err.status, body: { error: err.message, code: err.code, ...err.details } };
  if (err instanceof ConversationHeldError) {
    return { status: 409, body: { error: err.message, code: 'conversation_held', holder: err.holder, sessionId: err.conversationId } };
  }
  if (err instanceof ConversationCheckError) {
    // A respawn stopped before the window was touched because the conversation it would resume could not be looked up: the reason is `error`, like the other reasons here (the UI shows `error`).
    return { status: 409, body: { error: err.message, code: 'conversation_unverifiable', sessionId: err.sessionId } };
  }
  if (err instanceof GitNotFoundError) {
    // Same shape as the host-OS reasons above: the reason (with how to install Git for Windows) in `error`, `git_not_found` in `code`.
    return { status: 501, body: { error: err.message, code: 'git_not_found' } };
  }
  if (err instanceof WorktreeError) return { status: 409, body: { error: err.message, code: err.code } };
  if (err instanceof WikiError) return { status: err.status, body: { error: err.message, code: err.code } };
  if (err instanceof ExecutionProfileError) return { status: err.status, body: { error: err.message, code: err.code, ...err.details } };
  return null;
}
