// Reads workflow definitions from the three layers (builtin, global, and one project's folder under global) and merges
// them by name: project > global > builtin. A broken definition is reported in `problems` and never takes the name down
// to a lower layer. A layer that cannot be read also blocks every lower layer for all names (it may override them).
// Paths are resolved by the caller (dataDir.ts) and passed in; nothing is read from the environment here.
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { childWorkflowProblem, unconfirmedWritesProblem } from './batchRules';
import type { Workflow, WorkflowLayer } from './Workflow';
import { parseWorkflowToml } from './workflowSchema';

/** A definition larger than this is not read. */
export const MAX_WORKFLOW_FILE_BYTES = 256 * 1024;

const TOML_EXTENSION = /\.toml$/i;
const LAYER_ORDER: readonly WorkflowLayer[] = ['project', 'global', 'builtin'];

export interface LoadedWorkflow {
  workflow: Workflow;
  layer: WorkflowLayer;
  overrides: ('builtin' | 'global')[];
  version: string;
  source: string;
}

export interface WorkflowProblem {
  /** The workflow name, or null for a problem of the layer folder itself. */
  name: string | null;
  layer: WorkflowLayer;
  reason: string;
}

export interface WorkflowList {
  workflows: LoadedWorkflow[];
  problems: WorkflowProblem[];
}

export type WorkflowLookup =
  | { kind: 'found'; loaded: LoadedWorkflow; raw: string }
  | { kind: 'broken'; problem: WorkflowProblem }
  | { kind: 'not_found' };

export interface WorkflowDirs {
  /** The definitions shipped with AZITO (harness/workflows). */
  builtin: string;
  /** The global layer (<data dir>/workflows); the project layers live under its `projects/<id>/`. */
  global: string;
}

type LayerFile =
  | { ok: true; workflow: Workflow; version: string; source: string; raw: string }
  | { ok: false; reason: string };

type ScannedLayer =
  | { layer: WorkflowLayer; readable: true; files: Map<string, LayerFile>; problems: WorkflowProblem[] }
  | { layer: WorkflowLayer; readable: false; reason: string; problems: WorkflowProblem[] };

type DirCheck = { kind: 'ok' } | { kind: 'missing' } | { kind: 'unreadable'; reason: string };

function isMissingDir(err: unknown): boolean {
  return (err as NodeJS.ErrnoException).code === 'ENOENT';
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function sha256Hex(buffer: Buffer): string {
  return crypto.createHash('sha256').update(buffer).digest('hex');
}

function emptyLayer(layer: WorkflowLayer): ScannedLayer {
  return { layer, readable: true, files: new Map(), problems: [] };
}

function unreadableLayer(layer: WorkflowLayer, reason: string): ScannedLayer {
  return { layer, readable: false, reason, problems: [{ name: null, layer, reason }] };
}

/** A missing folder (lstat ENOENT only) is empty; a link, a non-folder or an error is unreadable. */
function checkDirectory(dir: string, label: string): DirCheck {
  let stat: fs.Stats;
  try {
    stat = fs.lstatSync(dir);
  } catch (err) {
    if (isMissingDir(err)) return { kind: 'missing' };
    return { kind: 'unreadable', reason: `cannot read the folder: ${errorMessage(err)}` };
  }
  if (stat.isSymbolicLink()) return { kind: 'unreadable', reason: `${label} is a symbolic link` };
  if (!stat.isDirectory()) return { kind: 'unreadable', reason: `${label} is not a directory` };
  return { kind: 'ok' };
}

/** Reads the `*.toml` files directly inside one folder. A missing folder is an empty layer. */
function scanLayer(dir: string, layer: WorkflowLayer, label: string): ScannedLayer {
  const checked = checkDirectory(dir, label);
  if (checked.kind === 'missing') return emptyLayer(layer);
  if (checked.kind === 'unreadable') return unreadableLayer(layer, checked.reason);

  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch (err) {
    return unreadableLayer(layer, `cannot read the folder: ${errorMessage(err)}`);
  }

  const files = new Map<string, LayerFile>();
  const problems: WorkflowProblem[] = [];
  const dirents = new Map(entries.map((e) => [e.name, e]));
  const groups = new Map<string, string[]>();
  for (const entry of entries) {
    if (!TOML_EXTENSION.test(entry.name)) continue;
    const key = entry.name.slice(0, -'.toml'.length).toLowerCase();
    const group = groups.get(key);
    if (group) group.push(entry.name);
    else groups.set(key, [entry.name]);
  }

  for (const [key, fileNames] of groups) {
    if (fileNames.length > 1) {
      const names = fileNames.sort().map((n) => `"${n}"`).join(' and ');
      const reason = `files ${names} differ only in letter case; neither is used`;
      files.set(key, { ok: false, reason });
      problems.push({ name: key, layer, reason });
      continue;
    }

    const fileName = fileNames[0];
    const filePath = path.join(dir, fileName);
    const dirent = dirents.get(fileName)!;
    const fail = (reason: string): void => {
      const message = `${fileName}: ${reason}`;
      files.set(key, { ok: false, reason: message });
      problems.push({ name: key, layer, reason: message });
    };

    const canonicalName = `${key}.toml`;
    if (fileName !== canonicalName) {
      fail(`file name must be "${canonicalName}"`);
      continue;
    }
    if (dirent.isSymbolicLink()) {
      fail('symbolic links are not followed');
      continue;
    }
    if (!dirent.isFile()) {
      fail('not a regular file');
      continue;
    }

    let stat: fs.Stats;
    try {
      stat = fs.lstatSync(filePath);
    } catch (err) {
      fail(errorMessage(err));
      continue;
    }
    if (stat.isSymbolicLink() || !stat.isFile()) {
      fail('not a regular file');
      continue;
    }
    if (stat.size > MAX_WORKFLOW_FILE_BYTES) {
      fail(`file is ${stat.size} bytes, over the ${MAX_WORKFLOW_FILE_BYTES} byte limit`);
      continue;
    }

    let buffer: Buffer;
    try {
      buffer = fs.readFileSync(filePath);
    } catch (err) {
      fail(errorMessage(err));
      continue;
    }
    if (buffer.length > MAX_WORKFLOW_FILE_BYTES) {
      fail(`file is ${buffer.length} bytes, over the ${MAX_WORKFLOW_FILE_BYTES} byte limit`);
      continue;
    }

    let raw: string;
    try {
      raw = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(buffer);
    } catch {
      fail('file is not valid UTF-8');
      continue;
    }

    let workflow: Workflow;
    try {
      workflow = parseWorkflowToml(raw);
    } catch (err) {
      fail(errorMessage(err));
      continue;
    }
    if (workflow.name !== key) {
      fail(`name "${workflow.name}" does not match the file name "${fileName}"`);
      continue;
    }

    files.set(key, { ok: true, workflow, version: sha256Hex(buffer), source: filePath, raw });
  }

  return { layer, readable: true, files, problems };
}

/** The project layer's path goes through `workflows`, `projects` and `projects/<id>`: any link or non-folder blocks it. */
function scanProjectLayer(globalDir: string, projectId: number): ScannedLayer {
  const projectDir = path.join(globalDir, 'projects', String(projectId));
  const segments: [string, string][] = [
    [globalDir, 'workflows'],
    [path.join(globalDir, 'projects'), 'projects'],
    [projectDir, `projects/${projectId}`],
  ];
  for (const [dir, label] of segments) {
    const checked = checkDirectory(dir, label);
    if (checked.kind === 'missing') return emptyLayer('project');
    if (checked.kind === 'unreadable') return unreadableLayer('project', checked.reason);
  }
  return scanLayer(projectDir, 'project', `projects/${projectId}`);
}

function loadedOf(layer: ScannedLayer, name: string, file: Extract<LayerFile, { ok: true }>, scans: ScannedLayer[], index: number): LoadedWorkflow {
  const overrides: ('builtin' | 'global')[] = [];
  for (const lower of scans.slice(index + 1)) {
    if (lower.readable && lower.files.has(name) && (lower.layer === 'global' || lower.layer === 'builtin')) {
      overrides.push(lower.layer);
    }
  }
  return { workflow: file.workflow, layer: layer.layer, overrides, version: file.version, source: file.source };
}

function compareProblems(a: WorkflowProblem, b: WorkflowProblem): number {
  if (a.name !== b.name) {
    if (a.name === null) return -1;
    if (b.name === null) return 1;
    return a.name.localeCompare(b.name);
  }
  return LAYER_ORDER.indexOf(a.layer) - LAYER_ORDER.indexOf(b.layer);
}

/**
 * The definition that decides the name, as its own file reads: the first layer that either cannot be read (it may
 * override the name) or has the name.
 */
function lookupIn(scans: ScannedLayer[], name: string): WorkflowLookup {
  for (let index = 0; index < scans.length; index++) {
    const scan = scans[index];
    if (!scan.readable) {
      return { kind: 'broken', problem: { name, layer: scan.layer, reason: scan.reason } };
    }
    const file = scan.files.get(name);
    if (file === undefined) continue;
    if (!file.ok) {
      return { kind: 'broken', problem: { name, layer: scan.layer, reason: file.reason } };
    }
    return { kind: 'found', loaded: loadedOf(scan, name, file, scans, index), raw: file.raw };
  }
  return { kind: 'not_found' };
}

/** Why the workflow a `threads` step names cannot be used, as a problem of the one that names it; or null. */
function childProblem(scans: ScannedLayer[], { workflow, layer }: LoadedWorkflow): WorkflowProblem | null {
  const step = workflow.steps.find((candidate) => candidate.kind === 'threads');
  if (step === undefined) return null;
  const child = lookupIn(scans, step.workflow);
  let why: string | null;
  if (child.kind === 'not_found') why = 'was not found';
  else if (child.kind === 'broken') why = `is broken: ${child.problem.reason}`;
  else why = childWorkflowProblem(child.loaded.workflow) ?? unconfirmedWritesProblem(workflow, child.loaded.workflow);
  return why === null ? null : {
    name: workflow.name, layer, reason: `${workflow.name}.toml: step "${step.id}" uses workflow "${step.workflow}", which ${why}`,
  };
}

export class WorkflowLoader {
  constructor(private readonly dirs: WorkflowDirs) {}

  private scanAll(projectId?: number): ScannedLayer[] {
    const scans: ScannedLayer[] = [];
    if (projectId !== undefined) scans.push(scanProjectLayer(this.dirs.global, projectId));
    scans.push(scanLayer(this.dirs.global, 'global', 'workflows'));
    scans.push(scanLayer(this.dirs.builtin, 'builtin', 'harness/workflows'));
    return scans;
  }

  list(projectId?: number): WorkflowList {
    const scans = this.scanAll(projectId);
    const names = new Set<string>();
    for (const scan of scans) if (scan.readable) for (const name of scan.files.keys()) names.add(name);

    const workflows: LoadedWorkflow[] = [];
    const unusable: WorkflowProblem[] = [];
    for (const name of [...names].sort((a, b) => a.localeCompare(b))) {
      // A broken file of the winning layer is already in `problems`; the name stays out (no fallback to a lower layer).
      const found = lookupIn(scans, name);
      if (found.kind !== 'found') continue;
      const problem = childProblem(scans, found.loaded);
      if (problem) unusable.push(problem);
      else workflows.push(found.loaded);
    }

    const problems = [...scans.flatMap((scan) => scan.problems), ...unusable].sort(compareProblems);
    return { workflows, problems };
  }

  get(name: string, projectId?: number): WorkflowLookup {
    const scans = this.scanAll(projectId);
    const found = lookupIn(scans, name);
    if (found.kind !== 'found') return found;
    const problem = childProblem(scans, found.loaded);
    return problem ? { kind: 'broken', problem } : found;
  }
}
