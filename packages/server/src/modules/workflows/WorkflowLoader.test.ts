import * as crypto from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { resolveRoot } from '../../shared/releaseInfo';
import { childWorkflowProblem } from './batchRules';
import { MAX_WORKFLOW_FILE_BYTES, WorkflowLoader } from './WorkflowLoader';

function validToml(name: string, label = name, extraSteps = ''): string {
  return `name = "${name}"\nlabel = "${label}"\n\n[[steps]]\nid = "plan"\nskill = "s"\n${extraSteps}`;
}

describe('WorkflowLoader', () => {
  let tmp: string;
  let builtinDir: string;
  let globalDir: string;

  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'azito-workflows-test-'));
    builtinDir = path.join(tmp, 'builtin');
    globalDir = path.join(tmp, 'global');
  });

  afterEach(() => {
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  function write(dir: string, fileName: string, content: string): string {
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, fileName);
    fs.writeFileSync(file, content);
    return file;
  }

  function projectDir(id: number): string {
    return path.join(globalDir, 'projects', String(id));
  }

  function makeLoader(): WorkflowLoader {
    return new WorkflowLoader({ builtin: builtinDir, global: globalDir });
  }

  it('lists the three layers with project > global > builtin, and says what each overrides', () => {
    write(builtinDir, 'a.toml', validToml('a', 'builtin-a'));
    write(builtinDir, 'b.toml', validToml('b', 'builtin-b'));
    write(globalDir, 'a.toml', validToml('a', 'global-a'));
    write(globalDir, 'c.toml', validToml('c', 'global-c'));
    write(projectDir(1), 'a.toml', validToml('a', 'project-a'));
    write(projectDir(1), 'c.toml', validToml('c', 'project-c'));
    write(projectDir(1), 'd.toml', validToml('d', 'project-d'));

    const loader = makeLoader();
    const withProject = loader.list(1);
    expect(withProject.problems).toEqual([]);
    expect(withProject.workflows.map((w) => [w.workflow.name, w.workflow.label, w.layer, w.overrides])).toEqual([
      ['a', 'project-a', 'project', ['global', 'builtin']],
      ['b', 'builtin-b', 'builtin', []],
      ['c', 'project-c', 'project', ['global']],
      ['d', 'project-d', 'project', []],
    ]);

    const withoutProject = loader.list();
    expect(withoutProject.workflows.map((w) => [w.workflow.name, w.workflow.label, w.layer, w.overrides])).toEqual([
      ['a', 'global-a', 'global', ['builtin']],
      ['b', 'builtin-b', 'builtin', []],
      ['c', 'global-c', 'global', []],
    ]);

    const otherProject = loader.list(2);
    expect(otherProject.workflows.map((w) => w.workflow.name)).toEqual(['a', 'b', 'c']);
  });

  it('reports the source file and a content SHA-256 version, the same for equal bytes and different for changed ones', () => {
    const content = validToml('a', 'label');
    const source = write(globalDir, 'a.toml', content);
    const loader = makeLoader();
    const loaded = loader.list().workflows[0];
    expect(loaded.source).toBe(source);
    expect(loaded.version).toBe(crypto.createHash('sha256').update(content).digest('hex'));
    expect(loaded.version).toMatch(/^[0-9a-f]{64}$/);

    write(builtinDir, 'b.toml', validToml('b', 'label'));
    write(globalDir, 'b.toml', validToml('b', 'label'));
    const b = loader.list().workflows.find((w) => w.workflow.name === 'b')!;
    const other = write(projectDir(1), 'b.toml', validToml('b', 'label'));
    expect(b.version).toBe(loader.list(1).workflows.find((w) => w.workflow.name === 'b')!.version);

    fs.writeFileSync(other, `${validToml('b', 'label')}\n# a changed byte`);
    expect(loader.list(1).workflows.find((w) => w.workflow.name === 'b')!.version).not.toBe(b.version);
  });

  it('keeps broken files in problems with their reason and leaves the other definitions usable', () => {
    write(globalDir, 'good.toml', validToml('good'));
    write(globalDir, 'bad.toml', 'name = "bad"\nlabel = "x"\nnot = closed\n');
    write(globalDir, 'invalid.toml', `name = "invalid"\nlabel = "x"\n\n[[steps]]\nid = "plan"\nskill = "s"\nmax_retries = 2\n`);

    const list = makeLoader().list();
    expect(list.workflows.map((w) => w.workflow.name)).toEqual(['good']);
    expect(list.problems).toHaveLength(2);
    const bad = list.problems.find((p) => p.name === 'bad')!;
    expect(bad.layer).toBe('global');
    expect(bad.reason).toContain('bad.toml');
    const invalid = list.problems.find((p) => p.name === 'invalid')!;
    expect(invalid.layer).toBe('global');
    expect(invalid.reason).toContain('invalid.toml');
    expect(invalid.reason).toContain('steps[0] (plan).max_retries');
  });

  it('does not fall back to a lower layer when the overriding file is broken', () => {
    write(builtinDir, 'a.toml', validToml('a', 'builtin-a'));
    write(globalDir, 'a.toml', 'this is not toml =');
    const loader = makeLoader();

    const list = loader.list();
    expect(list.workflows).toEqual([]);
    expect(list.problems).toHaveLength(1);
    expect(list.problems[0]).toMatchObject({ name: 'a', layer: 'global' });
    expect(list.problems[0].reason).toContain('a.toml');

    const lookup = loader.get('a');
    expect(lookup.kind).toBe('broken');
    if (lookup.kind === 'broken') expect(lookup.problem).toMatchObject({ name: 'a', layer: 'global' });
  });

  it('does not fall back when the broken file is the project layer over a valid global one', () => {
    write(globalDir, 'a.toml', validToml('a', 'global-a'));
    write(projectDir(1), 'a.toml', `name = "a"\nlabel = "project-a"\n\n[[steps]]\nid = "plan"\nskill = "s"\nwrites = true\n`);
    const loader = makeLoader();

    const list = loader.list(1);
    expect(list.workflows).toEqual([]);
    expect(list.problems).toEqual([expect.objectContaining({ name: 'a', layer: 'project' })]);
    expect(list.problems[0].reason).toContain('steps[0] (plan).writes');

    expect(loader.get('a', 1)).toMatchObject({ kind: 'broken', problem: { name: 'a', layer: 'project' } });
    expect(loader.get('a').kind).toBe('found');
  });

  it('still reports a broken lower file that a valid higher definition hides', () => {
    write(builtinDir, 'a.toml', 'name = "a"\nlabel = 1\n');
    write(projectDir(1), 'a.toml', validToml('a', 'project-a'));
    const list = makeLoader().list(1);
    expect(list.workflows.map((w) => [w.workflow.name, w.layer])).toEqual([['a', 'project']]);
    expect(list.problems).toEqual([expect.objectContaining({ name: 'a', layer: 'builtin' })]);
  });

  it('treats a missing folder as an empty layer', () => {
    const loader = new WorkflowLoader({ builtin: path.join(tmp, 'no-builtin'), global: path.join(tmp, 'no-global') });
    expect(loader.list()).toEqual({ workflows: [], problems: [] });
    expect(loader.list(9)).toEqual({ workflows: [], problems: [] });
    expect(loader.get('nothing')).toEqual({ kind: 'not_found' });
  });

  it('reports a layer path that is not a directory as a problem and blocks the layers below it', () => {
    write(builtinDir, 'a.toml', validToml('a', 'builtin-a'));
    const notADir = path.join(tmp, 'global');
    fs.writeFileSync(notADir, 'x');
    const loader = new WorkflowLoader({ builtin: builtinDir, global: notADir });
    const list = loader.list();
    expect(list.workflows).toEqual([]);
    expect(list.problems).toHaveLength(1);
    expect(list.problems[0]).toMatchObject({ name: null, layer: 'global' });
    expect(list.problems[0].reason).toContain('not a directory');
    expect(loader.get('a')).toMatchObject({ kind: 'broken', problem: { name: 'a', layer: 'global' } });
  });

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('does not fall back below a folder that cannot be read (list and get)', () => {
    write(builtinDir, 'a.toml', validToml('a', 'builtin-a'));
    fs.mkdirSync(globalDir, { recursive: true });
    fs.chmodSync(globalDir, 0o000);
    try {
      const loader = makeLoader();
      const list = loader.list();
      expect(list.workflows).toEqual([]);
      expect(list.problems).toEqual([expect.objectContaining({ name: null, layer: 'global' })]);
      expect(list.problems[0].reason).toContain('cannot read');
      const lookup = loader.get('a');
      expect(lookup.kind).toBe('broken');
      if (lookup.kind === 'broken') {
        expect(lookup.problem).toMatchObject({ name: 'a', layer: 'global' });
        expect(lookup.problem.reason).toContain('cannot read');
      }
    } finally {
      fs.chmodSync(globalDir, 0o755);
    }
  });

  it('reports an unreadable builtin layer and still serves the layers above it', () => {
    write(globalDir, 'a.toml', validToml('a', 'global-a'));
    fs.writeFileSync(path.join(tmp, 'builtin'), 'x');
    const loader = makeLoader();
    const list = loader.list();
    expect(list.workflows.map((w) => w.workflow.name)).toEqual(['a']);
    expect(list.problems).toEqual([expect.objectContaining({ name: null, layer: 'builtin', reason: expect.stringContaining('not a directory') })]);
    expect(loader.get('a').kind).toBe('found');
  });

  it.skipIf(process.platform === 'win32')('treats a symbolic-link workflows folder as unreadable and does not follow it', () => {
    write(builtinDir, 'a.toml', validToml('a', 'builtin-a'));
    const real = path.join(tmp, 'real-workflows');
    write(real, 'a.toml', validToml('a', 'global-a'));
    fs.symlinkSync(real, globalDir);
    const loader = makeLoader();
    const list = loader.list();
    expect(list.workflows).toEqual([]);
    expect(list.problems).toEqual([expect.objectContaining({ name: null, layer: 'global' })]);
    expect(list.problems[0].reason).toContain('symbolic link');
    expect(loader.get('a')).toMatchObject({ kind: 'broken', problem: { name: 'a', layer: 'global' } });
  });

  it.skipIf(process.platform === 'win32')('treats a symbolic-link projects folder as an unreadable project layer', () => {
    write(globalDir, 'a.toml', validToml('a', 'global-a'));
    const realProjects = path.join(tmp, 'real-projects');
    write(path.join(realProjects, '1'), 'a.toml', validToml('a', 'project-a'));
    fs.symlinkSync(realProjects, path.join(globalDir, 'projects'));
    const loader = makeLoader();
    const list = loader.list(1);
    expect(list.workflows).toEqual([]);
    expect(list.problems).toEqual([expect.objectContaining({ name: null, layer: 'project' })]);
    expect(list.problems[0].reason).toContain('projects is a symbolic link');
    expect(loader.get('a', 1)).toMatchObject({ kind: 'broken', problem: { name: 'a', layer: 'project' } });
    expect(loader.get('a').kind).toBe('found');
  });

  it.skipIf(process.platform === 'win32')('treats a symbolic-link project folder as an unreadable project layer', () => {
    write(globalDir, 'a.toml', validToml('a', 'global-a'));
    const target = path.join(tmp, 'outside-project');
    write(target, 'a.toml', validToml('a', 'project-a'));
    fs.mkdirSync(path.join(globalDir, 'projects'), { recursive: true });
    fs.symlinkSync(target, projectDir(1));
    const loader = makeLoader();
    const list = loader.list(1);
    expect(list.workflows).toEqual([]);
    expect(list.problems).toEqual([expect.objectContaining({ name: null, layer: 'project' })]);
    expect(list.problems[0].reason).toContain('projects/1 is a symbolic link');
    expect(loader.get('a', 1)).toMatchObject({ kind: 'broken', problem: { name: 'a', layer: 'project' } });
    expect(loader.get('a').kind).toBe('found');
  });

  it('treats a non-folder projects path as an unreadable project layer', () => {
    write(globalDir, 'a.toml', validToml('a', 'global-a'));
    fs.writeFileSync(path.join(globalDir, 'projects'), 'x');
    const loader = makeLoader();
    const list = loader.list(1);
    expect(list.workflows).toEqual([]);
    expect(list.problems).toEqual([expect.objectContaining({ name: null, layer: 'project' })]);
    expect(list.problems[0].reason).toContain('projects is not a directory');
    expect(loader.get('a', 1)).toMatchObject({ kind: 'broken', problem: { name: 'a', layer: 'project' } });
  });

  it('treats an upper-case extension as a broken override of the lower-case name and does not fall back', () => {
    write(builtinDir, 'dev-standard.toml', validToml('dev-standard', 'builtin'));
    write(globalDir, 'dev-standard.TOML', validToml('dev-standard', 'global'));
    const loader = makeLoader();
    const list = loader.list();
    expect(list.workflows).toEqual([]);
    expect(list.problems).toEqual([expect.objectContaining({ name: 'dev-standard', layer: 'global' })]);
    expect(list.problems[0].reason).toContain('dev-standard.toml');
    expect(loader.get('dev-standard')).toMatchObject({ kind: 'broken', problem: { name: 'dev-standard', layer: 'global' } });
  });

  it('treats an upper-case name as a broken override of the lower-case name and does not fall back', () => {
    write(builtinDir, 'dev-standard.toml', validToml('dev-standard', 'builtin'));
    write(globalDir, 'Dev-Standard.toml', validToml('dev-standard', 'global'));
    const loader = makeLoader();
    const list = loader.list();
    expect(list.workflows).toEqual([]);
    expect(list.problems).toEqual([expect.objectContaining({ name: 'dev-standard', layer: 'global' })]);
    expect(list.problems[0].reason).toContain('Dev-Standard.toml');
    expect(list.problems[0].reason).toContain('dev-standard.toml');
    expect(loader.get('dev-standard')).toMatchObject({ kind: 'broken', problem: { name: 'dev-standard', layer: 'global' } });
  });

  it.skipIf(process.platform === 'win32' || process.platform === 'darwin')('rejects two files in one layer whose names differ only by letter case', () => {
    write(builtinDir, 'plan.toml', validToml('plan', 'builtin'));
    write(globalDir, 'plan.toml', validToml('plan', 'lower'));
    write(globalDir, 'Plan.toml', validToml('plan', 'upper'));
    const loader = makeLoader();
    const list = loader.list();
    expect(list.workflows).toEqual([]);
    expect(list.problems).toHaveLength(1);
    expect(list.problems[0]).toMatchObject({ name: 'plan', layer: 'global' });
    expect(list.problems[0].reason).toContain('plan.toml');
    expect(list.problems[0].reason).toContain('Plan.toml');
    expect(loader.get('plan')).toMatchObject({ kind: 'broken', problem: { name: 'plan', layer: 'global' } });
  });

  it('rejects a file that is not valid UTF-8', () => {
    fs.mkdirSync(globalDir, { recursive: true });
    const bytes = Buffer.concat([
      Buffer.from('name = "bad"\nlabel = "x"\n\n[[steps]]\nid = "plan"\nskill = "s"\n# '),
      Buffer.from([0xff, 0xfe]),
    ]);
    fs.writeFileSync(path.join(globalDir, 'bad.toml'), bytes);
    const loader = makeLoader();
    const list = loader.list();
    expect(list.workflows).toEqual([]);
    expect(list.problems).toEqual([expect.objectContaining({ name: 'bad', layer: 'global' })]);
    expect(list.problems[0].reason).toContain('UTF-8');
    expect(loader.get('bad').kind).toBe('broken');
  });

  it('keeps a UTF-8 BOM in the raw text and still reads the definition', () => {
    const raw = `\uFEFF${validToml('bom', 'bom-label')}`;
    fs.mkdirSync(globalDir, { recursive: true });
    fs.writeFileSync(path.join(globalDir, 'bom.toml'), Buffer.from(raw, 'utf8'));
    const loader = makeLoader();
    const list = loader.list();
    expect(list.problems).toEqual([]);
    expect(list.workflows.map((w) => w.workflow.name)).toEqual(['bom']);
    const lookup = loader.get('bom');
    expect(lookup.kind).toBe('found');
    if (lookup.kind === 'found') {
      expect(lookup.raw.charCodeAt(0)).toBe(0xfeff);
      expect(lookup.raw).toBe(raw);
    }
  });

  it('sorts layer problems (name null) before named problems', () => {
    write(builtinDir, 'bad.toml', 'bad =');
    fs.mkdirSync(globalDir, { recursive: true });
    fs.writeFileSync(path.join(globalDir, 'projects'), 'x');
    const problems = makeLoader().list(1).problems;
    expect(problems.map((p) => [p.name, p.layer])).toEqual([
      [null, 'project'],
      ['bad', 'builtin'],
    ]);
  });

  it.skipIf(process.platform === 'win32')('reports a symbolic link as a problem and does not follow it', () => {
    const target = write(path.join(tmp, 'outside'), 'real.toml', validToml('link'));
    fs.mkdirSync(globalDir, { recursive: true });
    fs.symlinkSync(target, path.join(globalDir, 'link.toml'));
    const list = makeLoader().list();
    expect(list.workflows).toEqual([]);
    expect(list.problems).toEqual([expect.objectContaining({ name: 'link', layer: 'global' })]);
    expect(list.problems[0].reason).toContain('symbolic link');
  });

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('reports an unreadable file as a problem', () => {
    const file = write(globalDir, 'locked.toml', validToml('locked'));
    fs.chmodSync(file, 0o000);
    try {
      const list = makeLoader().list();
      expect(list.workflows).toEqual([]);
      expect(list.problems).toHaveLength(1);
      expect(list.problems[0]).toMatchObject({ name: 'locked', layer: 'global' });
      expect(list.problems[0].reason).toContain('locked.toml');
    } finally {
      fs.chmodSync(file, 0o644);
    }
  });

  it('reports a file whose name differs from the TOML name', () => {
    write(globalDir, 'actual.toml', validToml('other'));
    const list = makeLoader().list();
    expect(list.workflows).toEqual([]);
    expect(list.problems).toHaveLength(1);
    expect(list.problems[0]).toMatchObject({ name: 'actual', layer: 'global' });
    expect(list.problems[0].reason).toContain('"other"');
    expect(list.problems[0].reason).toContain('actual.toml');
  });

  it('reports a file over 256 KB without using it', () => {
    const header = validToml('big');
    const padding = `\n# ${'x'.repeat(1024)}\n`.repeat(Math.ceil(MAX_WORKFLOW_FILE_BYTES / 1030) + 1);
    const content = `${header}${padding}`;
    expect(Buffer.byteLength(content)).toBeGreaterThan(MAX_WORKFLOW_FILE_BYTES);
    write(globalDir, 'big.toml', content);
    const list = makeLoader().list();
    expect(list.workflows).toEqual([]);
    expect(list.problems).toHaveLength(1);
    expect(list.problems[0]).toMatchObject({ name: 'big', layer: 'global' });
    expect(list.problems[0].reason).toContain(String(MAX_WORKFLOW_FILE_BYTES));
  });

  it('lists a file again once it is fixed (no stale cache)', () => {
    const file = write(globalDir, 'late.toml', 'name = "late"\nlabel = 1\n');
    const loader = makeLoader();
    expect(loader.list().problems).toEqual([expect.objectContaining({ name: 'late' })]);
    expect(loader.get('late').kind).toBe('broken');

    fs.writeFileSync(file, validToml('late', 'fixed'));
    expect(loader.list()).toMatchObject({ workflows: [expect.objectContaining({ layer: 'global' })] });
    expect(loader.list().problems).toEqual([]);
    const lookup = loader.get('late');
    expect(lookup.kind).toBe('found');
    if (lookup.kind === 'found') {
      expect(lookup.loaded.workflow.label).toBe('fixed');
      expect(lookup.raw).toBe(validToml('late', 'fixed'));
    }
  });

  it('finds one workflow with its raw text, or reports it is not found', () => {
    const raw = validToml('one', 'one-label');
    write(builtinDir, 'one.toml', validToml('one', 'builtin-one'));
    write(globalDir, 'one.toml', raw);
    const loader = makeLoader();
    const lookup = loader.get('one');
    expect(lookup.kind).toBe('found');
    if (lookup.kind === 'found') {
      expect(lookup.raw).toBe(raw);
      expect(lookup.loaded).toMatchObject({ layer: 'global', overrides: ['builtin'], workflow: { name: 'one', label: 'one-label' } });
    }
    expect(loader.get('missing')).toEqual({ kind: 'not_found' });
  });

  it('reads only *.toml files directly in a layer, so projects/ is not a global workflow', () => {
    write(globalDir, 'notes.txt', 'not a workflow');
    write(projectDir(1), 'only1.toml', validToml('only1'));
    fs.mkdirSync(path.join(globalDir, 'folder.toml'), { recursive: true });
    const loader = makeLoader();
    expect(loader.list().workflows).toEqual([]);
    expect(loader.list().problems).toEqual([expect.objectContaining({ name: 'folder', layer: 'global' })]);
    expect(loader.list(1).workflows.map((w) => w.workflow.name)).toEqual(['only1']);
    expect(loader.list(2).workflows).toEqual([]);
  });

  it('sorts problems by name and then by layer (project, global, builtin)', () => {
    write(builtinDir, 'z.toml', 'bad =');
    write(globalDir, 'z.toml', 'bad =');
    write(projectDir(1), 'z.toml', 'bad =');
    write(globalDir, 'a.toml', 'bad =');
    const problems = makeLoader().list(1).problems;
    expect(problems.map((p) => [p.name, p.layer])).toEqual([
      ['a', 'global'],
      ['z', 'project'],
      ['z', 'global'],
      ['z', 'builtin'],
    ]);
  });

  it('loads the builtin workflows from the repository harness folder', () => {
    const list = new WorkflowLoader({ builtin: path.join(resolveRoot(), 'harness', 'workflows'), global: path.join(tmp, 'none') }).list();
    expect(list.problems).toEqual([]);
    expect(list.workflows.map((w) => [w.workflow.name, w.layer]).sort()).toEqual([['batch-standard', 'builtin'], ['dev-standard', 'builtin'], ['merge-fix', 'builtin']]);
  });

  describe('a workflow with a threads step', () => {
    const batch = `name = "batch"\nlabel = "b"\n\n[target]\nmany = true\n\n[[steps]]\nid = "items"\nkind = "threads"\nworkflow = "one"\n`;
    const child = (extra = '', inputKind = 'request') => (
      `name = "one"\nlabel = "o"\n\n[input]\nkind = "${inputKind}"\n\n[[steps]]\nid = "plan"\nskill = "s"\n${extra}`
    );

    it('is usable with a workflow that takes a request, resolved through the layers', () => {
      write(globalDir, 'batch.toml', batch);
      write(builtinDir, 'one.toml', child());
      const loader = makeLoader();
      expect(loader.list().problems).toEqual([]);
      expect(loader.get('batch').kind).toBe('found');
      write(projectDir(1), 'one.toml', child('', 'none'));
      expect(loader.get('batch', 1)).toMatchObject({ kind: 'broken', problem: { reason: expect.stringContaining('input.kind = "none"') } });
      expect(loader.get('batch').kind).toBe('found');
    });

    it.each([
      ['is not there', null, 'which was not found'],
      ['is broken', 'name = "one"', 'which is broken'],
      ['takes no request', child('', 'pr'), 'it must be "request"'],
      ['has a threads step', batch.replace('name = "batch"', 'name = "one"').replace('workflow = "one"', 'workflow = "other"')
        .replace('[target]', '[input]\nkind = "request"\n\n[target]'), 'there is one level only'],
      ['writes without a confirmation', child('writes = true\n'), 'which is broken'],
    ])('is broken, with the reason, when the workflow it runs %s', (_name, content, reason) => {
      write(globalDir, 'batch.toml', batch);
      if (content !== null) write(globalDir, 'one.toml', content);
      write(globalDir, 'other.toml', child().replace('name = "one"', 'name = "other"'));
      const loader = makeLoader();
      const { workflows, problems } = loader.list();
      expect(workflows.map((w) => w.workflow.name)).not.toContain('batch');
      expect(problems.find((p) => p.name === 'batch')?.reason).toContain(reason);
      expect(loader.get('batch')).toMatchObject({ kind: 'broken', problem: { reason: expect.stringContaining(reason) } });
    });

    /** A `threads` step, then a step that writes with no confirmation of its own. */
    const writing = `${batch}\n[[steps]]\nid = "after"\nskill = "s"\nwrites = true\n`;
    const withConfirm = (extra = '') => child(`confirm = true\n${extra}`);
    const branched = `name = "one"\nlabel = "o"\n\n[input]\nkind = "request"\n\n[[steps]]\nid = "size"\nkind = "evaluate"\nquestion = "?"\nchoices = ["small", "large"]\n`
      + '\n[[steps]]\nid = "ask"\nskill = "s"\nconfirm = true\nwhen = { size = "large" }\n';

    // What a step after a batch may write on: a person's confirmation in every route of the workflow each sub-thread is run with.
    it.each([
      ['confirms before it writes', withConfirm('\n[[steps]]\nid = "work"\nskill = "s"\nwrites = true\n'), true],
      ['only reads, and confirms', withConfirm(), true],
      ['only reads, and asks nobody', child(), false],
      ['confirms on one route only', branched, false],
      ['is not there', null, false],
      ['is broken', 'name = "one"', false],
    ])('lets a step after it write only where the workflow of its sub-threads %s', (_name, content, usable) => {
      write(globalDir, 'batch.toml', writing);
      if (content !== null) write(globalDir, 'one.toml', content);
      expect(makeLoader().get('batch').kind).toBe(usable ? 'found' : 'broken');
    });

    it('says why, and takes a workflow nobody is asked in where nothing after it writes or a step of its own confirms', () => {
      write(globalDir, 'one.toml', child());
      write(globalDir, 'batch.toml', writing);
      expect(makeLoader().get('batch')).toMatchObject({ problem: { reason: expect.stringContaining('asks a person to confirm nothing') } });
      write(globalDir, 'batch.toml', batch);
      expect(makeLoader().get('batch').kind).toBe('found');
      write(globalDir, 'batch.toml', `${batch}\n[[steps]]\nid = "look"\nskill = "s"\nconfirm = true\n\n[[steps]]\nid = "after"\nskill = "s"\nwrites = true\n`);
      expect(makeLoader().get('batch').kind).toBe('found');
    });

    it('ships merge-fix, which is run by other workflows only and can be run for a sub-thread', () => {
      const loaded = new WorkflowLoader({ builtin: path.join(resolveRoot(), 'harness', 'workflows'), global: globalDir }).get('merge-fix');
      expect(loaded.kind).toBe('found');
      if (loaded.kind !== 'found') return;
      expect(loaded.loaded.workflow.standalone).toBe(false);
      expect(childWorkflowProblem(loaded.loaded.workflow)).toBeNull();
      expect(loaded.loaded.workflow.steps.map((s) => [s.id, s.confirm])).toEqual([['plan', true], ['implement', false], ['review', false]]);
    });
  });
});
