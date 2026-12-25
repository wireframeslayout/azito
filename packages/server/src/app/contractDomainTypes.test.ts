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
import type { UpdateProgressResponse, UpdateStatusResponse, VersionEntry } from '../modules/system/SystemUpdateService';
import type { ExecutionLog } from '../modules/tasks/ExecutionLog';
import type { Unit } from '../modules/units/Unit';
import type { AuditLogRow } from '../shared/audit/AuditLogRepository';

/** Every key of every object, at any depth, as dotted paths: a missing optional field shows too. */
type Keys<T> = T extends readonly (infer I)[] ? Keys<I>
  : T extends object ? { [K in keyof T & string]-?: K | `${K}.${Keys<NonNullable<T[K]>>}` }[keyof T & string]
    : never;

type KeysByType<T extends { type: string }> = { [K in T['type']]: Keys<Extract<T, { type: K }>> };

describe('contract types against the domain types', () => {
  it('have the same fields and values', () => {
    expectTypeOf<RouteResponse<'GET /api/units/:id'>>().toEqualTypeOf<Unit>();
    expectTypeOf<Keys<RouteResponse<'GET /api/units/:id/logs'>>>().toEqualTypeOf<Keys<ExecutionLog[]>>();
    expectTypeOf<Keys<RouteResponse<'GET /api/audit-log'>>>().toEqualTypeOf<Keys<AuditLogRow[]>>();
    expectTypeOf<Keys<RouteResponse<'GET /api/supervisors'>>>().toEqualTypeOf<Keys<SupervisorEntry[]>>();
    expectTypeOf<Keys<RouteResponse<'GET /api/operations'>>>().toEqualTypeOf<Keys<RunningOperation[]>>();
    expectTypeOf<Keys<RouteResponse<'GET /api/agent-activity'>>>().toEqualTypeOf<Keys<AgentActivityEntry[]>>();
    expectTypeOf<Keys<RouteResponse<'GET /api/debug/activity'>>>().toEqualTypeOf<Keys<ActivityDiagnosticRow[]>>();
    expectTypeOf<Keys<RouteResponse<'GET /api/sidekicks'>>>().toEqualTypeOf<Keys<SidekickMeta[]>>();
    expectTypeOf<Keys<Extract<RouteResponse<'GET /api/sidekicks/:name'>, { body: string }>>>().toEqualTypeOf<Keys<SidekickPackage>>();
    expectTypeOf<Keys<RouteResponse<'GET /api/unit-types'>>>().toEqualTypeOf<Keys<UnitType[]>>();
    expectTypeOf<Keys<RouteResponse<'GET /api/system/update/status'>>>().toEqualTypeOf<Keys<UpdateStatusResponse>>();
    expectTypeOf<Keys<RouteResponse<'GET /api/system/update/progress'>>>().toEqualTypeOf<Keys<UpdateProgressResponse>>();
    expectTypeOf<Keys<RouteResponse<'GET /api/system/update/versions'>>>().toEqualTypeOf<Keys<{ versions: VersionEntry[] }>>();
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
