import { createHash } from 'crypto';
import { z } from 'zod';
import { EFFORTS, EXECUTION_HARNESSES, PERMISSION_MODES } from '@azito/contract';
import { WORKFLOW_CONVERSATIONS, WORKFLOW_VERIFY_KINDS, type WorkflowLayer } from '../Workflow';
import { RUN_SNAPSHOT_FORMAT, type SnapshotStep, type WorkflowRunSnapshot } from './RunSnapshotContent';

function canonicalize(value: unknown): string {
  if (value === null) return 'null';
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => (item === undefined ? 'null' : canonicalize(item))).join(',')}]`;
  }
  if (typeof value === 'object') {
    const record = value as Record<string, unknown>;
    const keys = Object.keys(record).filter((key) => record[key] !== undefined).sort();
    return `{${keys.map((key) => `${JSON.stringify(key)}:${canonicalize(record[key])}`).join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

/** JSON with object keys sorted at every depth; array order is kept. */
export function canonicalJson(value: unknown): string {
  return canonicalize(value);
}

function stepContent(step: SnapshotStep): Record<string, unknown> {
  const content: Record<string, unknown> = {
    id: step.id,
    label: step.label,
    skill: step.skill,
    after: [...step.after],
    confirm: step.confirm,
    writes: step.writes,
    conversation: step.conversation,
    profiles: [...step.profiles],
  };
  if (step.onFail !== undefined) content.onFail = step.onFail;
  if (step.maxRetries !== undefined) content.maxRetries = step.maxRetries;
  if (step.verify !== undefined) content.verify = step.verify;
  return content;
}

export function hashRunSnapshot(snapshot: WorkflowRunSnapshot): string {
  const content = {
    format: snapshot.format,
    workflow: {
      name: snapshot.workflow.name,
      version: snapshot.workflow.version,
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

const stepSchema = z.object({
  id: z.string().min(1),
  label: z.string(),
  skill: z.string().min(1),
  after: z.array(z.string()),
  confirm: z.boolean(),
  writes: z.boolean(),
  conversation: z.enum(WORKFLOW_CONVERSATIONS),
  profiles: z.array(z.string().min(1)).min(1),
  onFail: z.string().optional(),
  maxRetries: z.number().int().optional(),
  verify: z.enum(WORKFLOW_VERIFY_KINDS).optional(),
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
  steps: z.array(stepSchema).min(1),
  profiles: z.record(z.string(), profileSchema),
  skills: z.record(z.string(), skillSchema),
  modules: z.record(z.string(), z.string()),
  target: targetSchema,
}).strict();

type ParsedRunSnapshot = z.infer<typeof runSnapshotSchema>;

const MODULE_REFERENCE = /\{\{module\.(\w+)\}\}/g;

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

function validateReferences(snapshot: ParsedRunSnapshot): void {
  const stepIds = new Set<string>();
  for (const step of snapshot.steps) {
    if (stepIds.has(step.id)) throw new Error(`Invalid run snapshot: duplicate step id "${step.id}"`);
    stepIds.add(step.id);
  }
  for (const step of snapshot.steps) {
    for (const profile of step.profiles) {
      if (!hasOwn(snapshot.profiles, profile)) {
        throw new Error(`Invalid run snapshot: step "${step.id}" uses profile "${profile}" which is not in the snapshot`);
      }
    }
    if (!hasOwn(snapshot.skills, step.skill)) {
      throw new Error(`Invalid run snapshot: step "${step.id}" uses skill "${step.skill}" which is not in the snapshot`);
    }
    for (const dep of step.after) {
      if (!stepIds.has(dep)) {
        throw new Error(`Invalid run snapshot: step "${step.id}" waits for "${dep}" which is not in the snapshot`);
      }
    }
    if (step.onFail !== undefined && !stepIds.has(step.onFail)) {
      throw new Error(`Invalid run snapshot: step "${step.id}" fails back to "${step.onFail}" which is not in the snapshot`);
    }
  }
  for (const [name, skill] of Object.entries(snapshot.skills)) {
    for (const match of skill.body.matchAll(MODULE_REFERENCE)) {
      const moduleName = match[1];
      if (!hasOwn(snapshot.modules, moduleName)) {
        throw new Error(`Invalid run snapshot: skill "${name}" uses module "${moduleName}" which is not in the snapshot`);
      }
    }
    for (const file of skill.files) {
      const digest = createHash('sha256').update(Buffer.from(file.content, 'utf8')).digest('hex');
      if (digest !== file.sha256) {
        throw new Error(`Invalid run snapshot: skill "${name}" file "${file.path}" sha256 does not match its content`);
      }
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
  validateReferences(parsed.data);
  return parsed.data as WorkflowRunSnapshot;
}
