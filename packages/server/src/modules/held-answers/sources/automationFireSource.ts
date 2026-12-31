import type { z } from 'zod';
import type { automationFireAnswerSchema } from '@azito/contract';
import { readEach, unreadableWarner } from '../../../shared/readEach';
import { sanitizeDiscoveredRemoteUrl } from '../../../shared/sanitizeDiscoveredRemoteUrl';
import { AutomationError, type Automation } from '../../automations/Automation';
import type { AutomationFire } from '../../automations/AutomationFire';
import { fireRevision, type AutomationFireApproval } from '../../automations/AutomationFireApproval';
import type { AutomationPreview } from '../../automations/AutomationPreview';
import type { SqliteAutomationFireRepository } from '../../automations/SqliteAutomationFireRepository';
import type { SqliteAutomationRepository } from '../../automations/SqliteAutomationRepository';
import { itemNumber, SourceRefusal, type AnswerChoice, type AnswerSource, type SourceItem } from '../AnswerSource';

export type AutomationFireAnswer = z.infer<typeof automationFireAnswerSchema>;

export interface AutomationFireSourceDeps {
  fires: Pick<SqliteAutomationFireRepository, 'find' | 'waitingApproval'>;
  automations: Pick<SqliteAutomationRepository, 'find' | 'list' | 'approvedFingerprint'>;
  approval: Pick<AutomationFireApproval, 'decide'>;
  preview: Pick<AutomationPreview, 'look'>;
  warn: (message: string) => void;
}

const CHOICES: AnswerChoice[] = [
  { id: 'start', label: '始める', labelKey: 'start', recommended: false, answer: { action: 'start' } },
  { id: 'decline', label: '見送る', labelKey: 'decline', recommended: false, answer: { action: 'decline' } },
];

const CODES: Record<string, string> = { fire_not_found: 'not_found' };

const itemOf = (fire: AutomationFire, automation: Automation): SourceItem => ({
  source: 'automation_fire',
  itemId: String(fire.id),
  threadId: automation.threadId,
  projectId: automation.projectId,
  title: `${automation.name}: ${fire.input.title}`,
  open: fire.state === 'waiting_approval',
  rev: fireRevision(fire),
  irreversible: false,
  createdAt: fire.createdAt,
  kind: 'confirm',
  // The issue's whole text is read before it is answered.
  openFirst: true,
  choices: CHOICES,
  commentable: null,
  sessionId: null,
});

/** The issues that wait for a person before an automation starts on them. */
export function automationFireSource(deps: AutomationFireSourceDeps): AnswerSource<AutomationFireAnswer> {
  const unreadable = unreadableWarner('[waiting-items] automation fire', deps.warn);
  const find = (itemId: string): { fire: AutomationFire; automation: Automation } | null => {
    const id = itemNumber(itemId);
    const fire = id === null ? null : deps.fires.find(id);
    if (!fire?.input.issue) return null;
    const automation = deps.automations.find(fire.automationId);
    return automation && { fire, automation };
  };
  const require = (itemId: string): { fire: AutomationFire; automation: Automation } => {
    const found = find(itemId);
    if (!found) throw new SourceRefusal('not_found', 'No such issue waits');
    return found;
  };

  /** Read as of now: what would run and whether it is what was approved. */
  const settingsOf = async (fire: AutomationFire, automation: Automation) => {
    const { title, request, issue } = fire.input;
    try {
      const look = await deps.preview.look(automation, { title, request, description: issue!.body });
      const approved = deps.automations.approvedFingerprint(automation.id);
      const settings = look.fingerprint === null ? 'unknown' as const : look.fingerprint === approved ? 'same' as const : 'changed' as const;
      return { settings, label: look.described.workflow?.label ?? null };
    } catch (err) {
      deps.warn(`[waiting-items] the settings of automation ${automation.id} could not be looked at (${err instanceof Error ? err.name : typeof err})`);
      return { settings: 'unknown' as const, label: null };
    }
  };

  return {
    list: () => {
      const automations = new Map(deps.automations.list().map((automation) => [automation.id, automation]));
      return readEach(deps.fires.waitingApproval(), (fire) => itemOf(fire, automations.get(fire.automationId)!), unreadable);
    },
    read: (itemId) => {
      const found = find(itemId);
      return found && itemOf(found.fire, found.automation);
    },
    detail: async (itemId) => {
      const found = find(itemId);
      if (!found) return null;
      const { fire, automation } = found;
      const { repository, number, title, url } = fire.input.issue!;
      const { settings, label } = await settingsOf(fire, automation);
      return {
        automationId: automation.id,
        automationName: automation.name,
        workflow: { name: automation.workflow, label },
        issue: { repository, number, title, author: fire.input.author, url: sanitizeDiscoveredRemoteUrl(url) },
        text: fire.input.request,
        bodyChanged: fire.reason === 'body_changed',
        settings,
      };
    },
    check: (itemId) => {
      const { fire } = require(itemId);
      if (fire.state !== 'waiting_approval') throw new SourceRefusal('already_answered', 'It does not wait for an answer any more');
    },
    answer: async (itemId, { rev, answer, answerId, actor }) => {
      const { fire } = require(itemId);
      try {
        deps.approval.decide(fire.id, { rev, decision: answer.action, answerId, actor });
      } catch (err) {
        if (!(err instanceof AutomationError)) throw err;
        throw new SourceRefusal(CODES[err.code] ?? err.code, err.message);
      }
    },
  };
}
