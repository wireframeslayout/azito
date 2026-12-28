// Reads workflow definitions from the three layers (builtin, global, and one project's folder under global) and merges
// them by name: project > global > builtin. A broken definition is reported in `problems` and never takes the name down
// to a lower layer. Paths are resolved by the caller (dataDir.ts) and passed in; nothing is read from the environment here.
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import type { Workflow, WorkflowLayer } from './Workflow';
import { parseWorkflowToml } from './workflowSchema';

/** A definition larger than this is not read. */
export const MAX_WORKFLOW_FILE_BYTES = 256 * 1024;

export interface LoadedWorkflow {
  workflow: Workflow;
  layer: WorkflowLayer;
  overrides: ('builtin' | 'global')[];
  version: string;
  source: string;
}

export interface WorkflowProblem {
  name: string;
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

interface ScannedLayer {
  layer: WorkflowLayer;
  files: Map<string, LayerFile>;
  problems: WorkflowProblem[];
}

const LAYER_ORDER: readonly WorkflowLayer[] = ['project', 'global', 'builtin'];

function isMissingDir(err: unknown): boolean {
  return (err as NodeJS.ErrnoException).code === 'ENOENT';
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function sha256Hex(buffer: Buffer): string {
  return crypto.createHash('sha256').update(buffer).digest('hex');
}

/** Reads the `*.toml` files directly inside one folder. A missing folder is an empty layer. */
function scanLayer(dir: string, layer: WorkflowLayer): ScannedLayer {
  const files = new Map<string, LayerFile>();
  const problems: WorkflowProblem[] = [];

  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch (err) {
    if (!isMissingDir(err)) {
      problems.push({ name: path.basename(dir), layer, reason: `cannot read the folder: ${errorMessage(err)}` });
    }
    return { layer, files, problems };
  }

  const tomlNames = entries.map((e) => e.name).filter((name) => name.endsWith('.toml')).sort();
  const dirents = new Map(entries.map((e) => [e.name, e]));

  for (const fileName of tomlNames) {
    const stem = fileName.slice(0, -'.toml'.length);
    const filePath = path.join(dir, fileName);
    const dirent = dirents.get(fileName)!;
    const fail = (reason: string): void => {
      const message = `${fileName}: ${reason}`;
      files.set(stem, { ok: false, reason: message });
      problems.push({ name: stem, layer, reason: message });
    };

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

    let workflow: Workflow;
    try {
      workflow = parseWorkflowToml(buffer.toString('utf8'));
    } catch (err) {
      fail(errorMessage(err));
      continue;
    }
    if (workflow.name !== stem) {
      fail(`name "${workflow.name}" does not match the file name "${fileName}"`);
      continue;
    }

    files.set(stem, { ok: true, workflow, version: sha256Hex(buffer), source: filePath, raw: buffer.toString('utf8') });
  }

  return { layer, files, problems };
}

function loadedOf(layer: ScannedLayer, name: string, file: Extract<LayerFile, { ok: true }>, scans: ScannedLayer[], index: number): LoadedWorkflow {
  const overrides: ('builtin' | 'global')[] = [];
  for (const lower of scans.slice(index + 1)) {
    if (lower.files.has(name) && (lower.layer === 'global' || lower.layer === 'builtin')) {
      overrides.push(lower.layer);
    }
  }
  return { workflow: file.workflow, layer: layer.layer, overrides, version: file.version, source: file.source };
}

export class WorkflowLoader {
  constructor(private readonly dirs: WorkflowDirs) {}

  private scanAll(projectId?: number): ScannedLayer[] {
    const scans: ScannedLayer[] = [];
    if (projectId !== undefined) {
      scans.push(scanLayer(path.join(this.dirs.global, 'projects', String(projectId)), 'project'));
    }
    scans.push(scanLayer(this.dirs.global, 'global'));
    scans.push(scanLayer(this.dirs.builtin, 'builtin'));
    return scans;
  }

  list(projectId?: number): WorkflowList {
    const scans = this.scanAll(projectId);
    const names = new Set<string>();
    for (const scan of scans) for (const name of scan.files.keys()) names.add(name);

    const workflows: LoadedWorkflow[] = [];
    for (const name of [...names].sort((a, b) => a.localeCompare(b))) {
      const index = scans.findIndex((scan) => scan.files.has(name));
      const file = scans[index].files.get(name)!;
      // A broken file of the winning layer is already in `problems`; the name stays out (no fallback to a lower layer).
      if (file.ok) workflows.push(loadedOf(scans[index], name, file, scans, index));
    }

    const problems = scans.flatMap((scan) => scan.problems).sort((a, b) =>
      a.name.localeCompare(b.name) || LAYER_ORDER.indexOf(a.layer) - LAYER_ORDER.indexOf(b.layer));
    return { workflows, problems };
  }

  get(name: string, projectId?: number): WorkflowLookup {
    const scans = this.scanAll(projectId);
    const index = scans.findIndex((scan) => scan.files.has(name));
    if (index === -1) return { kind: 'not_found' };
    const scan = scans[index];
    const file = scan.files.get(name)!;
    if (!file.ok) {
      return { kind: 'broken', problem: { name, layer: scan.layer, reason: file.reason } };
    }
    return { kind: 'found', loaded: loadedOf(scan, name, file, scans, index), raw: file.raw };
  }
}
