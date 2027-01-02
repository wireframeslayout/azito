// The contract writes each shape a second time (it may not import the server). These fail to compile when the two drift
// apart: a field added to a domain type that the contract forgot, or the other way round (`npx -w packages/server tsc --noEmit`).
import { describe, it, expectTypeOf } from 'vitest';
import type { NotificationEventMessage, RouteResponse } from '@azito/contract';
import type { MisaoServiceStatus } from '@azito/shared';
import type { NotificationEvent } from '../modules/notifications/NotificationEvent';
import type { PushSendResult } from '../modules/notifications/push/PushNotificationService';
import type { ActivityDiagnosticRow } from '../modules/operations/activityDiagnostics';
import type { AgentActivityEntry } from '../modules/operations/AgentActivityMonitor';
import type { RunningOperation } from '../modules/operations/routes';
import type { SidekickMeta, SidekickPackage } from '../modules/sidekicks/SidekickPackage';
import type { UnitType } from '../modules/sidekicks/UnitType';
import type { SupervisorEntry } from '../modules/supervisors/SupervisorRegistry';
import type { UpdateCheckError, UpdateProgressResponse, UpdateStatusResponse, VersionEntry } from '../modules/system/SystemUpdateService';
import type { ExecutionLog } from '../modules/tasks/ExecutionLog';
import type { Unit } from '../modules/units/Unit';
import type { WorkflowList } from '../modules/workflows/WorkflowLoader';
import type { Task } from '../modules/tasks/Task';
import type { Window } from '../modules/windows/Window';
import type { SessionSummary, SubagentSummary, TranscriptEntry } from '../modules/transcripts/sources/TranscriptSource';
import type { PaneCandidatesResult } from '../modules/transcripts/TranscriptPaneService';
import type { PendingQuestionView } from '../modules/transcripts/pendingQuestionView';
import type { WindowActivityStatusEntry } from '../modules/windows/WindowActivityStatusService';
import type { LlmProvider } from '../modules/llm/Provider';
import type { AgentDefinition } from '../modules/agents/AgentProvider';
import type { AuditLogRow } from '../shared/audit/AuditLogRepository';
import type { BrowserClientMessage, BrowserServerMessage } from '@azito/contract';
import type {
  BrowserCursorMessage, BrowserEditableMessage, BrowserFrame, BrowserInput, BrowserLoadingMessage, BrowserPeerCursorMessage, BrowserPeerLeftMessage,
  BrowserTabInput, BrowserTabsMessage, BrowserUrlMessage,
} from '../modules/browser/BrowserInput';
import type { ServerConfig } from '../modules/servers/Server';
import type { WindowsUninstallResult } from '../modules/servers/agent-deploy/windowsAgentUninstall';
import type { TmuxPane, TmuxSession } from '../modules/tmux/types';
import type { FileEntry } from '../modules/files/FileBrowseService';
import type { SearchResult } from '../modules/files/FileSearchService';
import type { StoredFile } from '../modules/files/storage/MinioStorageClient';
import type { UploadedFile } from '../modules/files/upload/receiveUpload';
import type { GitCommit, GitDiffResult } from '../modules/git/GitDiffService';
import type { RemoteIssue, RemotePullRequest } from '../modules/git/providers/types';
import type { RepositoryCandidatesResult } from '../modules/git/RepositoryCandidateService';
import type { ProjectDetail } from '../modules/projects/Project';
import type { ProjectServer } from '../modules/projects/ProjectServer';
import type { ProjectServerDistributionInfo } from '../modules/projects/routes';
import type { ProjectSecret } from '../modules/projects/SqliteProjectSecretRepository';
import type { ExecutionProfile } from '../modules/profiles/ExecutionProfile';

/** Every key of every object, at any depth, as dotted paths: a missing optional field shows too. */
type Keys<T> = T extends readonly (infer I)[] ? Keys<I>
  : T extends object ? { [K in keyof T & string]-?: K | `${K}.${Keys<NonNullable<T[K]>>}` }[keyof T & string]
    : never;

type KeysByType<T extends { type: string }> = { [K in T['type']]: Keys<Extract<T, { type: K }>> };

describe('contract types against the domain types (WebSockets)', () => {
  it('have the same browser messages', () => {
    type FromServer = BrowserFrame | BrowserUrlMessage | BrowserLoadingMessage | BrowserTabsMessage | BrowserCursorMessage
      | BrowserPeerCursorMessage | BrowserPeerLeftMessage | BrowserEditableMessage;
    expectTypeOf<FromServer>().toExtend<BrowserServerMessage>();
    expectTypeOf<BrowserInput | BrowserTabInput>().toExtend<BrowserClientMessage>();
    expectTypeOf<Extract<BrowserClientMessage, { type: BrowserInput['type'] | BrowserTabInput['type'] }>['type']>().toEqualTypeOf<(BrowserInput | BrowserTabInput)['type']>();
  });
});

describe('contract types against the domain types (servers, mux)', () => {
  it('have the same fields', () => {
    type Listed = Omit<ServerConfig, 'agentToken'> & { hasAgentToken: boolean; hubVersion: string | null };
    expectTypeOf<Keys<Omit<RouteResponse<'GET /api/servers/:name'>, 'mux'>>>().toEqualTypeOf<Keys<Listed>>();
    expectTypeOf<Keys<RouteResponse<'GET /api/servers'>>>().toEqualTypeOf<Keys<(Omit<Listed, 'isolationReport' | 'isolationCleanupReport'> & { aliases: string[] })[]>>();
    type Sessions = Extract<RouteResponse<'GET /api/servers/:name/sessions'>, unknown[]>;
    expectTypeOf<Keys<Omit<Sessions[number], 'kind' | 'windows'>>>().toEqualTypeOf<Keys<Omit<TmuxSession, 'windows'>>>();
    expectTypeOf<Keys<Sessions[number]['windows'][number]['panes']>>().toEqualTypeOf<Keys<(TmuxPane & { processState?: string })[]>>();
    expectTypeOf<Keys<RouteResponse<'POST /api/servers/:name/agent/uninstall'>>>().toEqualTypeOf<Keys<WindowsUninstallResult>>();
  });
});

describe('contract types against the domain types (projects, files, git)', () => {
  it('have the same fields', () => {
    expectTypeOf<Keys<RouteResponse<'GET /api/projects/:id'>>>().toEqualTypeOf<Keys<ProjectDetail>>();
    expectTypeOf<Keys<RouteResponse<'GET /api/projects/:id/servers'>>>().toEqualTypeOf<Keys<(ProjectServer & ProjectServerDistributionInfo)[]>>();
    expectTypeOf<Keys<RouteResponse<'GET /api/projects/:id/secrets'>>>().toEqualTypeOf<Keys<ProjectSecret[]>>();
    expectTypeOf<Keys<RouteResponse<'GET /api/projects/:id/remote-issues/:number'>>>().toEqualTypeOf<Keys<RemoteIssue>>();
    expectTypeOf<Keys<RouteResponse<'GET /api/projects/:id/remote-pulls/:number'>>>().toEqualTypeOf<Keys<RemotePullRequest>>();
    expectTypeOf<Keys<RouteResponse<'GET /api/servers/:name/git/diff'>>>().toEqualTypeOf<Keys<GitDiffResult>>();
    expectTypeOf<Keys<RouteResponse<'GET /api/servers/:name/git/commits'>>>().toEqualTypeOf<Keys<GitCommit[]>>();
    expectTypeOf<Keys<RouteResponse<'GET /api/repository-candidates'>>>().toEqualTypeOf<Keys<RepositoryCandidatesResult>>();
    expectTypeOf<Keys<RouteResponse<'GET /api/servers/:name/files'>>>().toEqualTypeOf<Keys<FileEntry[]>>();
    expectTypeOf<Keys<RouteResponse<'GET /api/servers/:name/files/search'>>>().toEqualTypeOf<Keys<SearchResult>>();
    expectTypeOf<Keys<RouteResponse<'POST /api/servers/:name/files/upload'>['file']>>().toEqualTypeOf<Keys<UploadedFile>>();
    expectTypeOf<Keys<RouteResponse<'GET /api/projects/:id/storage'>['files']>>().toEqualTypeOf<Keys<StoredFile[]>>();
  });
});

describe('contract types against the domain types', () => {
  it('have the same fields and values', () => {
    expectTypeOf<RouteResponse<'GET /api/units/:id'>>().toEqualTypeOf<Unit>();
    expectTypeOf<Keys<RouteResponse<'GET /api/units/:id/logs'>>>().toEqualTypeOf<Keys<ExecutionLog[]>>();
    expectTypeOf<Keys<RouteResponse<'GET /api/audit-log'>>>().toEqualTypeOf<Keys<AuditLogRow[]>>();
    expectTypeOf<Keys<RouteResponse<'GET /api/supervisors'>>>().toEqualTypeOf<Keys<SupervisorEntry[]>>();
    expectTypeOf<RouteResponse<'GET /api/workflows'>>().toEqualTypeOf<WorkflowList>();
    expectTypeOf<RouteResponse<'GET /api/execution-profiles'>>().toEqualTypeOf<ExecutionProfile[]>();
    expectTypeOf<Keys<RouteResponse<'GET /api/operations'>>>().toEqualTypeOf<Keys<RunningOperation[]>>();
    expectTypeOf<Keys<RouteResponse<'GET /api/agent-activity'>>>().toEqualTypeOf<Keys<AgentActivityEntry[]>>();
    expectTypeOf<Keys<RouteResponse<'GET /api/debug/activity'>>>().toEqualTypeOf<Keys<ActivityDiagnosticRow[]>>();
    expectTypeOf<Keys<RouteResponse<'GET /api/sidekicks'>>>().toEqualTypeOf<Keys<SidekickMeta[]>>();
    expectTypeOf<Keys<Extract<RouteResponse<'GET /api/sidekicks/:name'>, { body: string }>>>().toEqualTypeOf<Keys<SidekickPackage>>();
    expectTypeOf<Keys<RouteResponse<'GET /api/unit-types'>>>().toEqualTypeOf<Keys<UnitType[]>>();
    expectTypeOf<Keys<RouteResponse<'GET /api/system/update/status'>>>().toEqualTypeOf<Keys<UpdateStatusResponse>>();
    expectTypeOf<Keys<RouteResponse<'GET /api/system/update/progress'>>>().toEqualTypeOf<Keys<UpdateProgressResponse>>();
    expectTypeOf<Keys<RouteResponse<'GET /api/system/update/versions'>>>().toEqualTypeOf<Keys<{ versions: VersionEntry[]; checkError?: UpdateCheckError }>>();
    expectTypeOf<Keys<RouteResponse<'GET /api/system/misao'>>>().toEqualTypeOf<Keys<MisaoServiceStatus>>();
    expectTypeOf<Keys<RouteResponse<'POST /api/notifications/test'>>>().toEqualTypeOf<Keys<PushSendResult & { ok: boolean }>>();
  });

  // Event by event: over the whole union, a field another event already has would hide one this event lacks.
  it('have the same events on the events WebSocket, each with the same fields', () => {
    expectTypeOf<NotificationEventMessage['type']>().toEqualTypeOf<NotificationEvent['type']>();
    expectTypeOf<KeysByType<NotificationEventMessage>>().toEqualTypeOf<KeysByType<NotificationEvent>>();
    expectTypeOf<NotificationEvent>().toExtend<NotificationEventMessage>();
  });
});

describe('contract types against the domain types (tasks, agents)', () => {
  it('have the same fields', () => {
    type TaskDetailFields = Omit<Task, 'runEngine' | 'runStarted'>;
    type Detail = TaskDetailFields & { windows: Window[]; paneAlive: boolean | null; unitType: { name: string; phases: { name: string; label: string }[] } | null };
    expectTypeOf<Keys<RouteResponse<'GET /api/tasks/:id'>>>().toEqualTypeOf<Keys<Detail>>();
    expectTypeOf<RouteResponse<'GET /api/tasks/:id'>['status']>().toEqualTypeOf<Task['status']>();
    expectTypeOf<RouteResponse<'GET /api/tasks/:id'>['pendingOperation']>().toEqualTypeOf<Task['pendingOperation']>();
    expectTypeOf<Keys<RouteResponse<'GET /api/tasks'>>>().toEqualTypeOf<Keys<(Omit<Task, 'planMarkdown' | 'description' | 'summaryJson' | 'changedFiles' | 'runEngine' | 'runStarted'> & { windows: Window[] })[]>>();
    expectTypeOf<Keys<RouteResponse<'GET /api/tasks/:id/logs'>>>().toEqualTypeOf<Keys<ExecutionLog[]>>();
    expectTypeOf<Keys<RouteResponse<'GET /api/providers'>>>().toEqualTypeOf<Keys<LlmProvider[]>>();
    expectTypeOf<Keys<RouteResponse<'GET /api/agents'>>>().toEqualTypeOf<Keys<(AgentDefinition & { launchCommand: string | null })[]>>();
    expectTypeOf<Keys<RouteResponse<'GET /api/projects/:id/windows'>>>().toEqualTypeOf<Keys<Window[]>>();
    expectTypeOf<Keys<RouteResponse<'GET /api/windows/activity-status'>>>().toEqualTypeOf<Keys<WindowActivityStatusEntry[]>>();
    type Read = Extract<RouteResponse<'GET /api/transcripts/:agent/:id'>, { nextOffset: number }>;
    expectTypeOf<Keys<Read['entries']>>().toEqualTypeOf<Keys<TranscriptEntry[]>>();
    expectTypeOf<Keys<NonNullable<Read['pendingQuestion']>>>().toEqualTypeOf<Keys<PendingQuestionView>>();
    expectTypeOf<Keys<RouteResponse<'GET /api/transcripts'>['sessions']>>().toEqualTypeOf<Keys<SessionSummary[]>>();
    expectTypeOf<Keys<RouteResponse<'GET /api/transcripts/windows/:windowId/subagents'>['subagents']>>().toEqualTypeOf<Keys<SubagentSummary[]>>();
    expectTypeOf<Keys<RouteResponse<'GET /api/transcripts/:agent/:id/panes'>>>().toEqualTypeOf<Keys<PaneCandidatesResult>>();
  });
});
