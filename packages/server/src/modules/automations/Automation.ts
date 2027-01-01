import type { AutomationFireView, AutomationPreviewView, AutomationTarget, AutomationTrialPreview, AutomationTrigger, AutomationView } from '@azito/contract';
import type { Principal } from '../../shared/auth/Principal';
import type { AuditLogService } from '../../shared/audit/AuditLogService';
import { nextRunAt } from './nextRunAt';

/** What a person decides about an automation. */
export interface AutomationSettings {
  name: string;
  workflow: string;
  defaultProfile: string;
  serverName: string | null;
  baseBranch: string | null;
  trigger: AutomationTrigger;
  target: AutomationTarget;
  maxParallel: number;
}

export interface Automation extends AutomationSettings {
  id: number;
  threadId: number;
  projectId: number;
  enabled: boolean;
  pausedReason: string | null;
  rev: number;
  createdAt: string;
  updatedAt: string;
}

/** Why the hub turned an automation off. */
export type PausedReason = 'changed' | 'failures';

export interface FieldProblem {
  field: string;
  code: string;
  message: string;
  /** Which of several entries of the field it is of. */
  value?: string;
}

export class AutomationError extends Error {
  constructor(
    readonly status: number, readonly code: string, message: string,
    readonly details: {
      fields?: FieldProblem[]; automation?: AutomationView; preview?: AutomationTrialPreview; current?: AutomationPreviewView;
      fires?: AutomationFireView[]; fire?: AutomationFireView;
    } = {},
  ) {
    super(message);
    this.name = 'AutomationError';
  }
}

export const automationNotFound = (id: number): AutomationError => new AutomationError(404, 'automation_not_found', `Automation ${id} does not exist`);

export function automationView(automation: Automation, now: Date): AutomationView {
  const { trigger } = automation;
  return { ...automation, nextRunAt: trigger.kind === 'schedule' ? nextRunAt(trigger, now).toISOString() : null };
}

export type AutomationAudit = Pick<AuditLogService, 'record'>;

/** The request text is never in the record. A failed write does not undo what was done. */
export function auditAutomation(
  audit: AutomationAudit, actor: Principal, event: string, automation: Automation, more?: Record<string, unknown>,
): void {
  const { id, name, workflow, target } = automation;
  try {
    audit.record({ actorClass: actor.class, actorId: actor.id ?? null, event, detail: { automationId: id, name, workflow, targetKind: target.kind, ...more } });
  } catch (err) {
    console.warn(`[automations] ${event} of automation ${id} was not recorded: ${err instanceof Error ? err.message : String(err)}`);
  }
}
