import type { AutomationFireView, AutomationTrialPreview, AutomationTrialStart } from '@azito/contract';
import { createHash } from 'crypto';
import type { Principal } from '../../shared/auth/Principal';
import { sanitizeDiscoveredRemoteUrl } from '../../shared/sanitizeDiscoveredRemoteUrl';
import type { SqliteRunRepository } from '../runs/SqliteRunRepository';
import type { ThreadGate } from '../threads/ThreadGate';
import { canonicalJson, hashRunSnapshot } from '../workflows/snapshot/fingerprint';
import type { WorkflowRunSnapshot } from '../workflows/snapshot/RunSnapshotContent';
import { targetView } from '../workflows/start/previewView';
import { problem } from '../workflows/start/problems';
import { auditAutomation, AutomationError, automationNotFound, automationView, type Automation, type AutomationAudit } from './Automation';
import { issueRepositoryOf } from './AutomationPreview';
import { fireView, type AutomationFire, type FireInput, type FireIssue } from './AutomationFire';
import type { AutomationFireRunner } from './AutomationFireRunner';
import { describeAutomationRun, type DescribeAutomationRunDeps } from './describeAutomationRun';
import type { IssueReader } from './issues/readOpenIssues';
import { readTrialIssue, type TrialIssue } from './issues/trialIssue';
import { previewContents, repositoryView } from './previewContents';
import type { SqliteAutomationFireRepository } from './SqliteAutomationFireRepository';
import type { SqliteAutomationRepository } from './SqliteAutomationRepository';

export interface AutomationTrialDeps extends DescribeAutomationRunDeps {
  repo: Pick<SqliteAutomationRepository, 'find'>;
  fires: SqliteAutomationFireRepository;
  runner: Pick<AutomationFireRunner, 'locked' | 'atWork' | 'runOf' | 'advance'>;
  reader: Pick<IssueReader, 'getIssue'>;
  runs: Pick<SqliteRunRepository, 'lastWorktree' | 'findByStartRequest'>;
  gate: Pick<ThreadGate, 'assertProjectOpen'>;
  auditLog: AutomationAudit;
  now(): number;
}

interface Built {
  preview: AutomationTrialPreview;
  /** Null when it cannot be started. */
  startable: { snapshot: WorkflowRunSnapshot; input: FireInput } | null;
  /** The issue that is tried, where one is. */
  tried: TrialIssue | null;
}

/** What is tried: at most one is said. */
type Subject = Pick<AutomationTrialStart, 'request' | 'issue' | 'rerunOf'>;

const idReused = (): AutomationError => new AutomationError(409, 'id_reused', 'This request ID already started something else');

/**
 * What a person is shown of a tried issue is bound to where it was read from too, which the run's own fingerprint does not
 * hold: the same words of the same number on another host are another issue.
 */
function trialFingerprint(run: string, issue: FireIssue | undefined): string {
  if (!issue) return run;
  const { source, repository } = issue;
  return createHash('sha256').update(canonicalJson({ format: 'automation-trial/1', run, source, repository })).digest('hex');
}

/**
 * "Try it once": a person is shown what a run would be and starts exactly that. Whether the automation is on and what was
 * approved of its settings have no say in it.
 */
export class AutomationTrial {
  constructor(private readonly deps: AutomationTrialDeps) {}

  async preview(id: number, subject: Subject): Promise<AutomationTrialPreview> {
    return (await this.build(this.require(id), subject)).preview;
  }

  async start(id: number, body: AutomationTrialStart, actor: Principal): Promise<AutomationFireView> {
    return this.deps.runner.locked(id, async () => {
      const automation = this.require(id);
      const before = this.deps.fires.findByRequest(body.requestId);
      if (before) return fireView(this.sameAsked(before, id, body));
      if (this.deps.runs.findByStartRequest(body.requestId)) throw idReused();
      // One that waits for room without a person's approval does not stand before what a person asks for.
      const atWork = this.deps.runner.atWork(id).filter((fire) => fire.kind === 'trial' || this.deps.runner.runOf(fire) !== null).length;
      if (atWork >= automation.maxParallel) {
        throw new AutomationError(409, 'automation_busy', `${atWork} runs of the automation are at work and it takes ${automation.maxParallel} at once`);
      }

      const { preview, startable, tried } = await this.build(automation, body);
      const archived = preview.problems.find((found) => found.code === 'thread_archived');
      if (archived) throw new AutomationError(409, archived.code, archived.message);
      if (!startable || preview.fingerprint !== body.fingerprint) {
        throw new AutomationError(409, 'workflow_changed', 'What would run is not what was shown', { preview });
      }

      const fire = this.deps.fires.transaction(() => {
        this.deps.gate.assertProjectOpen(automation.projectId);
        // Looked at again where it is written: another automation's lock does not keep the same ID out meanwhile.
        if (this.deps.fires.findByRequest(body.requestId)) throw idReused();
        // One run again is taken from the watch; it is given back if no run is made of it (a trigger of 140).
        const tookKey = tried !== null && body.rerunOf !== undefined && this.deps.fires.markSeen(id, tried.sourceKey);
        return this.deps.fires.insertTrial({
          automationId: id,
          number: preview.number,
          automationRev: automation.rev,
          input: startable.input,
          fingerprint: hashRunSnapshot(startable.snapshot),
          startRequestId: body.requestId,
          snapshot: JSON.stringify(startable.snapshot),
          sourceKey: tried?.sourceKey ?? null,
          rerunOf: body.rerunOf ?? null,
          tookKey,
        });
      });
      // Which issue was approved, never its words.
      auditAutomation(this.deps.auditLog, actor, 'automation.trial_started', automation, {
        fireId: fire.id, issue: fire.input.issue?.number ?? null, rerunOf: fire.rerunOf,
      });
      await this.deps.runner.advance(fire.id);
      return fireView(this.deps.fires.find(fire.id)!);
    });
  }

  /** The fire a request made before, if it asked for the same. */
  private sameAsked(before: AutomationFire & { approvedHash: string }, automationId: number, body: AutomationTrialStart): AutomationFire {
    const same = before.automationId === automationId && trialFingerprint(before.approvedHash, before.input.issue) === body.fingerprint
      && before.rerunOf === (body.rerunOf ?? null) && sameSubject(before.input, body);
    if (!same) throw idReused();
    return before;
  }

  private require(id: number): Automation {
    const automation = this.deps.repo.find(id);
    if (!automation) throw automationNotFound(id);
    return automation;
  }

  private async build(automation: Automation, subject: Subject): Promise<Built> {
    const tried = await this.triedIssue(automation, subject);
    const { target } = automation;
    const request = tried?.input.request ?? subject.request?.trim() ?? (target.kind === 'fixed' ? target.request : null);
    const issueRepository = issueRepositoryOf(automation, this.deps.projectRepo);
    const number = this.deps.fires.nextNumber(automation.id);
    const input: FireInput = tried?.input ?? {
      title: `${automation.name} #${number}`, request: request ?? '', author: null, fetchedAt: new Date(this.deps.now()).toISOString(),
    };
    // What an operator wrote is not someone else's text: an issue's is.
    const { described, problems } = await describeAutomationRun(
      automation, { title: input.title, request: input.request, inputTrust: tried ? 'untrusted' : 'trusted' }, this.deps,
    );
    if (request === null) problems.push(problem('request_required', 'Write what the run is to do, or name an issue'));
    const startable = request !== null && problems.length === 0 && described.snapshot
      ? { snapshot: described.snapshot, input }
      : null;
    return {
      startable,
      tried,
      preview: {
        // The settings this was built from: what a person reads and what the fingerprint is of come in one answer.
        automation: automationView(automation, new Date(this.deps.now())),
        number,
        fingerprint: startable && trialFingerprint(hashRunSnapshot(startable.snapshot), startable.input.issue),
        workflow: described.workflow,
        steps: described.steps,
        target: targetView(described.target, described.uncommittedFiles),
        issueRepository: issueRepository && repositoryView(issueRepository),
        contents: described.snapshot && previewContents(described.snapshot, described.secretNames),
        problems,
        issue: tried && issueView(tried),
      },
    };
  }

  private async triedIssue(automation: Automation, { request, issue, rerunOf }: Subject): Promise<TrialIssue | null> {
    if ([request, issue, rerunOf].filter((said) => said !== undefined).length > 1) {
      throw new AutomationError(400, 'one_subject_only', 'Say one of a request, an issue and a fire to run again');
    }
    if (issue === undefined && rerunOf === undefined) return null;
    const { target } = automation;
    if (target.kind !== 'issues') throw new AutomationError(400, 'target_not_issues', 'The automation does not work on issues');
    const which = issue !== undefined ? { issue } : { rerunOf: rerunOf! };
    return readTrialIssue({ ...automation, target }, which, new Date(this.deps.now()).toISOString(), this.deps);
  }
}

/** Whether a request names what the fire was made of; with `rerunOf` the caller has compared that already. */
function sameSubject({ issue, request }: FireInput, body: AutomationTrialStart): boolean {
  if (body.rerunOf !== undefined) return true;
  if (body.issue !== undefined) return issue?.number === body.issue;
  return !issue && (body.request === undefined || body.request.trim() === request);
}

function issueView({ input, notes }: TrialIssue): NonNullable<AutomationTrialPreview['issue']> {
  const { number, title, url } = input.issue!;
  return { number, title, author: input.author, url: sanitizeDiscoveredRemoteUrl(url), text: input.request, notes };
}
