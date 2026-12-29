import { createHash } from 'crypto';
import { z } from 'zod';
import { EFFORTS, EXECUTION_HARNESSES, PERMISSION_MODES } from '@azito/contract';
import { sanitizeDiscoveredRemoteUrl } from '../../../shared/sanitizeDiscoveredRemoteUrl';
import { checkStepRules } from '../stepRules';
import { stepKindRule } from '../stepKindRules';
import type { WorkflowLayer } from '../Workflow';
import { RUN_SNAPSHOT_FORMAT, moduleNamesIn, type SnapshotStep, type WorkflowRunSnapshot } from './RunSnapshotContent';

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

function stepContent(step: SnapshotStep): Record<string, unknown> {
  const content: Record<string, unknown> = {
    id: step.id,
    label: step.label,
    after: [...step.after],
    confirm: step.confirm,
  };
  const rule = stepKindRule(step.kind);
  const fields = Object.keys((rule ?? stepKindRule(undefined)!).snapshotFields);
  for (const field of fields) {
    const value = (step as unknown as Record<string, unknown>)[field];
    if (value !== undefined) content[field] = Array.isArray(value) ? [...value] : value;
  }
  if (step.kind !== undefined && !(rule?.omitKindWhenDefault && step.kind === 'agent')) content.kind = step.kind;
  return content;
}

export function hashRunSnapshot(snapshot: WorkflowRunSnapshot): string {
  const content = {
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
  };
  return createHash('sha256').update(canonicalJson(content)).digest('hex');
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
  }).strict(),
  task: z.object({
    title: z.string(),
    description: z.string(),
    workingDirectory: z.string().nullable(),
    skipPr: z.boolean(),
    selfReviewMaxAttempts: z.number().nullable(),
  }).strict(),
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

const runSnapshotSchema = z.object({
  format: z.literal(RUN_SNAPSHOT_FORMAT),
  workflow: workflowSchema,
  steps: z.array(z.unknown()).min(1),
  profiles: z.record(z.string(), profileSchema),
  skills: z.record(z.string(), skillSchema),
  modules: z.record(z.string(), z.string()),
  target: targetSchema,
}).strict();

type ParsedRunSnapshot = Omit<z.infer<typeof runSnapshotSchema>, 'steps'> & { steps: SnapshotStep[] };

const STEP_COMMON_SHAPE = {
  id: z.string().min(1),
  kind: z.string().min(1).optional(),
  label: z.string(),
  after: z.array(z.string()),
  confirm: z.boolean(),
} satisfies z.ZodRawShape;

function parseSnapshotSteps(rawSteps: readonly unknown[]): SnapshotStep[] {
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
      issues.push(...parsed.error.issues.map((issue) => ({ path: ['steps', index, ...issue.path], message: issue.message })));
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

function validateUnusedEntries(snapshot: ParsedRunSnapshot): void {
  const usedProfiles = new Set(snapshot.steps.flatMap((step) => {
    const field = (stepKindRule(step.kind) ?? stepKindRule(undefined)!).profileField;
    const value = field ? (step as unknown as Record<string, unknown>)[field] : undefined;
    return Array.isArray(value) ? value.filter((name): name is string => typeof name === 'string') : [];
  }));
  for (const name of Object.keys(snapshot.profiles)) {
    if (!usedProfiles.has(name)) throw new Error(`Invalid run snapshot: profile "${name}" is not used by any step`);
  }
  const usedSkills = new Set(snapshot.steps.flatMap((step) => {
    const field = (stepKindRule(step.kind) ?? stepKindRule(undefined)!).skillField;
    const value = field ? (step as unknown as Record<string, unknown>)[field] : undefined;
    return typeof value === 'string' ? [value] : [];
  }));
  for (const name of Object.keys(snapshot.skills)) {
    if (!usedSkills.has(name)) throw new Error(`Invalid run snapshot: skill "${name}" is not used by any step`);
  }
  const usedModules = new Set<string>();
  for (const name of usedSkills) {
    const skill = snapshot.skills[name];
    if (!skill) continue;
    for (const moduleName of moduleNamesIn(skill.body)) usedModules.add(moduleName);
  }
  for (const name of Object.keys(snapshot.modules)) {
    if (!usedModules.has(name)) throw new Error(`Invalid run snapshot: module "${name}" is not used by any skill`);
  }
}

function validateReferences(snapshot: ParsedRunSnapshot): void {
  const ruleIssues = checkStepRules(snapshot.steps.map((step) => (stepKindRule(step.kind) ?? stepKindRule(undefined)!).ruleInput(step, 'snapshot')), 'snapshot');
  if (ruleIssues.length > 0) throw new Error(`Invalid run snapshot: ${formatIssues(ruleIssues)}`);

  for (const step of snapshot.steps) {
    const rule = stepKindRule(step.kind) ?? stepKindRule(undefined)!;
    const raw = step as unknown as Record<string, unknown>;
    const profiles = rule.profileField ? raw[rule.profileField] : undefined;
    for (const profile of Array.isArray(profiles) ? profiles.filter((name): name is string => typeof name === 'string') : []) {
      if (!hasOwn(snapshot.profiles, profile)) {
        throw new Error(`Invalid run snapshot: step "${step.id}" uses profile "${profile}" which is not in the snapshot`);
      }
    }
    const skillName = rule.skillField ? raw[rule.skillField] : undefined;
    if (typeof skillName === 'string' && !hasOwn(snapshot.skills, skillName)) {
      throw new Error(`Invalid run snapshot: step "${step.id}" uses skill "${skillName}" which is not in the snapshot`);
    }
  }
  // Steps that continue the run's one conversation cannot change harness (`checkStepRules` limits each to one partner).
  const runProfiles = snapshot.steps.flatMap((step) => {
    const rule = stepKindRule(step.kind) ?? stepKindRule(undefined)!;
    if (rule.conversation(step) !== 'run' || rule.profileField === null) return [];
    const profiles = (step as unknown as Record<string, unknown>)[rule.profileField];
    return Array.isArray(profiles) ? profiles.filter((name): name is string => typeof name === 'string') : [];
  });
  const runHarnesses = new Set(runProfiles.map((name) => snapshot.profiles[name].harness));
  if (runHarnesses.size > 1) {
    throw new Error(`Invalid run snapshot: the steps of the run conversation use different harnesses (${[...runHarnesses].sort().join(', ')})`);
  }
  for (const [name, skill] of Object.entries(snapshot.skills)) {
    const seenPaths = new Set<string>();
    for (const file of skill.files) {
      validateSkillFilePath(name, file.path, seenPaths);
      const digest = createHash('sha256').update(Buffer.from(file.content, 'utf8')).digest('hex');
      if (digest !== file.sha256) {
        throw new Error(`Invalid run snapshot: skill "${name}" file "${file.path}" sha256 does not match its content`);
      }
    }
    for (const moduleName of moduleNamesIn(skill.body)) {
      if (!hasOwn(snapshot.modules, moduleName)) {
        throw new Error(`Invalid run snapshot: skill "${name}" uses module "${moduleName}" which is not in the snapshot`);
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
  const snapshot: ParsedRunSnapshot = { ...parsed.data, steps: parseSnapshotSteps(parsed.data.steps) };
  validateReferences(snapshot);
  return snapshot as WorkflowRunSnapshot;
}
