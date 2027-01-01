import { createHash } from 'crypto';
import { z } from 'zod';
import { EFFORTS, EXECUTION_HARNESSES, PERMISSION_MODES } from '@azito/contract';
import { sanitizeDiscoveredRemoteUrl } from '../../../shared/sanitizeDiscoveredRemoteUrl';
import { batchProblems, childConfirms, childStepsProblem, MAX_BATCH_ITEMS, MAX_BATCH_PARALLEL, stepRuleIssues } from '../batchRules';
import { stepKindRule } from '../stepKindRules';
import type { WorkflowLayer } from '../Workflow';
import {
  RUN_SNAPSHOT_FORMAT,
  moduleNamesIn,
  type SnapshotBatch,
  type SnapshotStep,
  type SnapshotWorkflowCopy,
  type WorkflowRunSnapshot,
} from './RunSnapshotContent';

/** JSON with object keys sorted at every depth; array order is kept. */
export function canonicalJson(value: unknown): string {
  if (value === null) return 'null';
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => (item === undefined ? 'null' : canonicalJson(item))).join(',')}]`;
  }
  if (typeof value === 'object') {
    const record = value as Record<string, unknown>;
    const keys = Object.keys(record).filter((key) => record[key] !== undefined).sort();
    return `{${keys.map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key])}`).join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

/** A parsed step holds only its kind's fields. The default kind is left out, whether it was written or not. */
function stepContent({ kind, ...content }: SnapshotStep): Record<string, unknown> {
  return kind === undefined || kind === 'agent' ? content : { ...content, kind };
}

/** As for the snapshot itself: what a copy would run, not where it was read from. */
function copyContent({ workflow, steps }: SnapshotWorkflowCopy): Record<string, unknown> {
  return { workflow: { name: workflow.name, label: workflow.label }, steps: steps.map(stepContent) };
}

function batchContent({ child, fix, ...batch }: SnapshotBatch): Record<string, unknown> {
  return { ...batch, child: copyContent(child), fix: copyContent(fix) };
}

/** What the fingerprint of a run is made of. */
export function runFingerprintContent(snapshot: WorkflowRunSnapshot): Record<string, unknown> {
  return {
    format: snapshot.format,
    workflow: {
      name: snapshot.workflow.name,
      label: snapshot.workflow.label,
    },
    steps: snapshot.steps.map(stepContent),
    profiles: Object.fromEntries(
      Object.entries(snapshot.profiles).map(([name, profile]) => [name, {
        harness: profile.harness,
        model: profile.model,
        effort: profile.effort,
        permissionMode: profile.permissionMode,
        extraArgs: [...profile.extraArgs],
      }]),
    ),
    skills: Object.fromEntries(
      Object.entries(snapshot.skills).map(([name, skill]) => [name, {
        body: skill.body,
        files: skill.files.map((file) => ({
          path: file.path,
          content: file.content,
          executable: file.executable,
          sha256: file.sha256,
        })),
      }]),
    ),
    modules: snapshot.modules,
    target: snapshot.target,
    // No key for a snapshot without one: its fingerprint, and an automation's, stay as they were.
    ...(snapshot.batch && { batch: batchContent(snapshot.batch) }),
  };
}

export function hashRunSnapshot(snapshot: WorkflowRunSnapshot): string {
  return createHash('sha256').update(canonicalJson(runFingerprintContent(snapshot))).digest('hex');
}

const workflowLayerSchema = z.enum(['builtin', 'global', 'project'] satisfies readonly WorkflowLayer[]);

const workflowSchema = z.object({
  name: z.string().min(1),
  layer: workflowLayerSchema,
  version: z.string(),
  label: z.string(),
}).strict();

const profileSchema = z.object({
  harness: z.enum(EXECUTION_HARNESSES),
  model: z.string().nullable(),
  effort: z.enum(EFFORTS).nullable(),
  permissionMode: z.enum(PERMISSION_MODES),
  extraArgs: z.array(z.string()),
  id: z.number().int(),
  rev: z.number().int(),
}).strict();

const skillFileSchema = z.object({
  path: z.string().min(1),
  content: z.string(),
  executable: z.boolean(),
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
}).strict();

const skillSchema = z.object({
  layer: z.string(),
  body: z.string(),
  files: z.array(skillFileSchema),
}).strict();

const targetSchema = z.object({
  server: z.object({
    name: z.string().nullable(),
    workingDirectory: z.string().nullable(),
    branch: z.string().nullable(),
    type: z.string().nullable(),
    host: z.string().nullable(),
    agentPort: z.number().nullable(),
    sshHost: z.string().nullable(),
    isolationIntent: z.boolean(),
    distributeCode: z.boolean(),
    distributionRepositoryId: z.number().nullable(),
  }).strict(),
  branches: z.object({
    base: z.string().nullable(),
    target: z.string(),
    work: z.string(),
    baseCommit: z.string().regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/).optional(),
  }).strict(),
  task: z.object({
    title: z.string(),
    description: z.string(),
    workingDirectory: z.string().nullable(),
    skipPr: z.boolean(),
    selfReviewMaxAttempts: z.number().nullable(),
    external: z.object({ title: z.string(), description: z.string() }).strict().optional(),
  }).strict(),
  continues: z.object({ path: z.string().min(1), branch: z.string().min(1) }).strict().optional(),
  project: z.object({
    sidekickPrompt: z.string().nullable(),
  }).strict(),
  repository: z.object({
    id: z.number(),
    provider: z.string(),
    url: z.string(),
    owner: z.string().nullable(),
    repoName: z.string().nullable(),
    tokenDigest: z.string(),
  }).strict().nullable(),
  secrets: z.object({
    namesDigest: z.string(),
  }).strict(),
}).strict();

const workflowCopySchema = z.object({
  workflow: workflowSchema,
  steps: z.array(z.unknown()).min(1),
}).strict();

const commitSchema = z.string().regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/);
const worktreeShape = { path: z.string().min(1), branch: z.string().min(1), head: commitSchema };

const itemResumeSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('carry'), fromItemId: z.number().int().positive(), fingerprint: z.string().min(1), commit: commitSchema }).strict(),
  z.object({ kind: z.literal('merge'), childRunId: z.number().int().positive(), ...worktreeShape }).strict(),
  z.object({
    kind: z.literal('continue'), lastRunId: z.number().int().positive(), uncommittedFiles: z.number().int().nonnegative(), ...worktreeShape,
  }).strict(),
]);

const batchItemSchema = z.object({
  resume: itemResumeSchema.optional(),
  threadId: z.number().int().positive(),
  title: z.string(),
  request: z.string().min(1),
  after: z.array(z.number().int().positive()),
  inputTrust: z.enum(['trusted', 'untrusted']),
  selfReviewMaxAttempts: z.number().nullable(),
  external: z.object({ title: z.string(), description: z.string() }).strict().optional(),
}).strict();

const batchSchema = z.object({
  maxParallel: z.number().int().min(1).max(MAX_BATCH_PARALLEL),
  skipPr: z.literal(true),
  items: z.array(batchItemSchema).min(1).max(MAX_BATCH_ITEMS),
  child: workflowCopySchema,
  fix: workflowCopySchema,
  resume: z.object({ parentHead: commitSchema, excluded: z.array(z.number().int().positive()) }).strict().optional(),
}).strict();

const runSnapshotSchema = z.object({
  format: z.literal(RUN_SNAPSHOT_FORMAT),
  workflow: workflowSchema,
  steps: z.array(z.unknown()).min(1),
  profiles: z.record(z.string(), profileSchema),
  skills: z.record(z.string(), skillSchema),
  modules: z.record(z.string(), z.string()),
  target: targetSchema,
  batch: batchSchema.optional(),
}).strict();

type ParsedRunSnapshot = Omit<z.infer<typeof runSnapshotSchema>, 'steps' | 'batch'> & { steps: SnapshotStep[]; batch?: SnapshotBatch };

const STEP_COMMON_SHAPE = {
  id: z.string().min(1),
  kind: z.string().min(1).optional(),
  label: z.string(),
  after: z.array(z.string()),
  confirm: z.boolean(),
  when: z.record(z.string(), z.string()).optional(),
} satisfies z.ZodRawShape;

function parseSnapshotSteps(rawSteps: readonly unknown[], at: readonly string[] = []): SnapshotStep[] {
  const issues: Array<{ path: PropertyKey[]; message: string }> = [];
  const steps: SnapshotStep[] = [];
  rawSteps.forEach((rawStep, index) => {
    const kind = rawStep !== null && typeof rawStep === 'object' && !Array.isArray(rawStep)
      && typeof (rawStep as Record<string, unknown>).kind === 'string'
      ? (rawStep as Record<string, unknown>).kind as string
      : undefined;
    const rule = stepKindRule(kind);
    const fields = rule?.snapshotFields ?? Object.fromEntries(
      Object.entries(stepKindRule(undefined)!.snapshotFields).map(([key, schema]) => [key, z.optional(schema)]),
    );
    const parsed = z.object({ ...STEP_COMMON_SHAPE, ...fields }).strict().safeParse(rawStep);
    if (!parsed.success) {
      issues.push(...parsed.error.issues.map((issue) => ({ path: [...at, 'steps', index, ...issue.path], message: issue.message })));
    } else {
      steps.push(parsed.data as SnapshotStep);
    }
  });
  if (issues.length > 0) throw new Error(`Invalid run snapshot: ${formatIssues(issues)}`);
  return steps;
}

function hasOwn(record: object, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(record, key);
}

function formatIssues(issues: readonly { path: readonly PropertyKey[]; message: string }[]): string {
  return issues
    .map((issue) => {
      const location = issue.path.length > 0 ? issue.path.map(String).join('.') : '(root)';
      return `${location}: ${issue.message}`;
    })
    .join('; ');
}

function validateSkillFilePath(skillName: string, filePath: string, seen: Set<string>): void {
  const segments = filePath.split('/');
  const hasAllowedRoot = filePath.startsWith('scripts/') || filePath.startsWith('references/');
  const hasBadSegment = segments.some((segment) => segment === '' || segment === '.' || segment === '..');
  if (filePath.includes('\\') || !hasAllowedRoot || hasBadSegment) {
    throw new Error(`Invalid run snapshot: skill "${skillName}" has an invalid file path "${filePath}"`);
  }
  if (seen.has(filePath)) {
    throw new Error(`Invalid run snapshot: skill "${skillName}" has duplicate file path "${filePath}"`);
  }
  seen.add(filePath);
}

const ruleOf = (step: SnapshotStep) => stepKindRule(step.kind) ?? stepKindRule(undefined)!;

/** The steps of the snapshot and of the workflows it runs: each list is a run of its own. */
function stepLists(snapshot: ParsedRunSnapshot): SnapshotStep[][] {
  return [snapshot.steps, ...(snapshot.batch ? [snapshot.batch.child.steps, snapshot.batch.fix.steps] : [])];
}

/** The texts of a snapshot that may name a module: the skill bodies and the steps' own. */
function expandedTexts(snapshot: ParsedRunSnapshot): { where: string; text: string }[] {
  return [
    ...Object.entries(snapshot.skills).map(([name, skill]) => ({ where: `skill "${name}"`, text: skill.body })),
    ...stepLists(snapshot).flat().flatMap((step) => {
      const text = ruleOf(step).ownText(step);
      return text === null ? [] : [{ where: `step "${step.id}"`, text }];
    }),
  ];
}

function validateUnusedEntries(snapshot: ParsedRunSnapshot): void {
  const steps = stepLists(snapshot).flat();
  const usedProfiles = new Set(steps.flatMap((step) => ruleOf(step).snapshotProfiles(step) ?? []));
  for (const name of Object.keys(snapshot.profiles)) {
    if (!usedProfiles.has(name)) throw new Error(`Invalid run snapshot: profile "${name}" is not used by any step`);
  }
  const usedSkills = new Set(steps.map((step) => ruleOf(step).skillName(step)));
  for (const name of Object.keys(snapshot.skills)) {
    if (!usedSkills.has(name)) throw new Error(`Invalid run snapshot: skill "${name}" is not used by any step`);
  }
  const usedModules = new Set(expandedTexts(snapshot).flatMap(({ text }) => moduleNamesIn(text)));
  for (const name of Object.keys(snapshot.modules)) {
    if (!usedModules.has(name)) throw new Error(`Invalid run snapshot: module "${name}" is not used by any skill or step`);
  }
}

/** The step rules, and that every profile and skill the steps of one run name is there. */
function validateSteps(snapshot: ParsedRunSnapshot, steps: readonly SnapshotStep[]): void {
  // The copies have no `threads` step (`validateBatch`), so this bears on the run's own steps only.
  const ruleIssues = stepRuleIssues(steps, snapshot.batch !== undefined && childConfirms(snapshot.batch.child.steps));
  if (ruleIssues.length > 0) throw new Error(`Invalid run snapshot: ${formatIssues(ruleIssues)}`);

  for (const step of steps) {
    const rule = ruleOf(step);
    for (const profile of rule.snapshotProfiles(step) ?? []) {
      if (!hasOwn(snapshot.profiles, profile)) {
        throw new Error(`Invalid run snapshot: step "${step.id}" uses profile "${profile}" which is not in the snapshot`);
      }
    }
    const skillName = rule.skillName(step);
    if (typeof skillName === 'string' && !hasOwn(snapshot.skills, skillName)) {
      throw new Error(`Invalid run snapshot: step "${step.id}" uses skill "${skillName}" which is not in the snapshot`);
    }
  }
  // Steps that continue the run's one conversation cannot change harness (`checkStepRules` limits each to one partner).
  const runProfiles = steps.flatMap((step) => (ruleOf(step).conversation(step) === 'run' ? ruleOf(step).snapshotProfiles(step) ?? [] : []));
  const runHarnesses = new Set(runProfiles.map((name) => snapshot.profiles[name].harness));
  if (runHarnesses.size > 1) {
    throw new Error(`Invalid run snapshot: the steps of the run conversation use different harnesses (${[...runHarnesses].sort().join(', ')})`);
  }
}

/** The `threads` step and what it runs come together, and hold to what a start holds them to. */
function validateBatch({ steps, batch }: ParsedRunSnapshot): void {
  const threadsSteps = steps.filter((step) => step.kind === 'threads').length;
  if (threadsSteps !== (batch ? 1 : 0)) {
    throw new Error('Invalid run snapshot: a batch comes with exactly one threads step, and only with one');
  }
  if (!batch) return;
  for (const { workflow, steps: copied } of [batch.child, batch.fix]) {
    const why = childStepsProblem(copied);
    if (why) throw new Error(`Invalid run snapshot: workflow "${workflow.name}" ${why}`);
  }
  const problems = batchProblems(batch.items, batch.maxParallel);
  if (problems.length > 0) throw new Error(`Invalid run snapshot: ${problems.map((found) => found.message).join('; ')}`);
  for (const item of batch.items) {
    if ((item.inputTrust === 'untrusted') !== (item.external !== undefined)) {
      throw new Error(`Invalid run snapshot: thread ${item.threadId} carries outside text exactly when it is untrusted`);
    }
  }
}

function validateReferences(snapshot: ParsedRunSnapshot): void {
  validateBatch(snapshot);
  for (const steps of stepLists(snapshot)) validateSteps(snapshot, steps);
  for (const [name, skill] of Object.entries(snapshot.skills)) {
    const seenPaths = new Set<string>();
    for (const file of skill.files) {
      validateSkillFilePath(name, file.path, seenPaths);
      const digest = createHash('sha256').update(Buffer.from(file.content, 'utf8')).digest('hex');
      if (digest !== file.sha256) {
        throw new Error(`Invalid run snapshot: skill "${name}" file "${file.path}" sha256 does not match its content`);
      }
    }
  }
  for (const { where, text } of expandedTexts(snapshot)) {
    for (const moduleName of moduleNamesIn(text)) {
      if (!hasOwn(snapshot.modules, moduleName)) {
        throw new Error(`Invalid run snapshot: ${where} uses module "${moduleName}" which is not in the snapshot`);
      }
    }
  }
  validateUnusedEntries(snapshot);
  if (snapshot.target.repository !== null) {
    const url = snapshot.target.repository.url;
    if (sanitizeDiscoveredRemoteUrl(url) !== url) {
      throw new Error('Invalid run snapshot: repository URL must be sanitized (credentials removed)');
    }
  }
}

export function parseRunSnapshot(content: string): WorkflowRunSnapshot {
  let raw: unknown;
  try {
    raw = JSON.parse(content);
  } catch {
    throw new Error('Invalid run snapshot: content is not valid JSON');
  }
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('Invalid run snapshot: content must be a JSON object');
  }
  const record = raw as Record<string, unknown>;
  if (!('format' in record)) {
    if ('manifest' in record || 'sidekickBodies' in record || 'sourceRef' in record) {
      throw new Error('Invalid run snapshot: legacy execution manifest format is not a workflow run snapshot');
    }
    throw new Error('Invalid run snapshot: format is missing');
  }
  if (record.format !== RUN_SNAPSHOT_FORMAT) {
    throw new Error(`Invalid run snapshot: unsupported format (expected "${RUN_SNAPSHOT_FORMAT}")`);
  }
  const parsed = runSnapshotSchema.safeParse(raw);
  if (!parsed.success) {
    throw new Error(`Invalid run snapshot: ${formatIssues(parsed.error.issues)}`);
  }
  // Each key is written over in its place: what is stored is this object as text.
  const snapshot = { ...parsed.data, steps: parseSnapshotSteps(parsed.data.steps) } as ParsedRunSnapshot;
  const { batch } = parsed.data;
  if (batch) {
    snapshot.batch = {
      ...batch,
      child: { ...batch.child, steps: parseSnapshotSteps(batch.child.steps, ['batch', 'child']) },
      fix: { ...batch.fix, steps: parseSnapshotSteps(batch.fix.steps, ['batch', 'fix']) },
    };
  }
  validateReferences(snapshot);
  return snapshot as WorkflowRunSnapshot;
}
