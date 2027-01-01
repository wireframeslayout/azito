import * as fs from 'fs';
import * as path from 'path';
import { describe, expect, it } from 'vitest';
import { resolveRoot } from '../../shared/releaseInfo';
import type { AgentWorkflowStep, Workflow } from './Workflow';
import { parseWorkflowToml } from './workflowSchema';

function doc(body: string): string {
  return `name = "demo"\nlabel = "デモ"\n${body}`;
}

const TWO_STEPS = `
[[steps]]
id = "plan"
skill = "s"
confirm = true

[[steps]]
id = "implement"
skill = "s"
writes = true
`;

function errorOf(raw: string): string {
  try {
    parseWorkflowToml(raw);
  } catch (err) {
    return (err as Error).message;
  }
  throw new Error('expected parseWorkflowToml to throw');
}

const agentStep = (workflow: Workflow, index: number): AgentWorkflowStep => workflow.steps[index] as AgentWorkflowStep;

describe('parseWorkflowToml: defaults', () => {
  it('fills omitted values and always gives after as an array', () => {
    const w = parseWorkflowToml(doc(TWO_STEPS));
    expect(w.name).toBe('demo');
    expect(w.label).toBe('デモ');
    expect(w.description).toBeUndefined();
    expect(w.input).toEqual({ kind: 'none', label: '', required: false });
    expect(w.trigger).toEqual({ allow: ['now'], default: 'now', events: [] });
    expect(w.target).toEqual({ many: false });
    expect(w.run).toEqual({ each: 'subthread', whenWaiting: 'start_next', maxParallel: 3 });
    expect(w.steps).toEqual([
      { id: 'plan', label: 'plan', kind: 'agent', skill: 's', after: [], confirm: true, writes: false, conversation: 'run' },
      { id: 'implement', label: 'implement', kind: 'agent', skill: 's', after: ['plan'], confirm: false, writes: true, conversation: 'run' },
    ]);
    expect('profiles' in w.steps[0]).toBe(false);
    expect('onFail' in w.steps[0]).toBe(false);
    expect('maxRetries' in w.steps[0]).toBe(false);
    expect('verify' in w.steps[0]).toBe(false);
  });

  it('fills the whole [input] block when kind is given', () => {
    const w = parseWorkflowToml(doc(`
[input]
kind = "request"
${TWO_STEPS}`));
    expect(w.input).toEqual({ kind: 'request', label: '', required: false });
  });

  it('keeps the given values of [input], [trigger], [target] and [run]', () => {
    const w = parseWorkflowToml(doc(`
[input]
kind = "request"
label = "依頼内容"
required = true
example = "一覧を日付で絞り込みたい"

[trigger]
allow = ["now", "event"]
default = "event"
events = ["issue.labeled"]

[target]
many = true

[run]
each = "same_thread"
when_waiting = "skip"
max_parallel = 2

[[steps]]
id = "items"
kind = "threads"
workflow = "dev-standard"
`));
    expect(w.input).toEqual({ kind: 'request', label: '依頼内容', required: true, example: '一覧を日付で絞り込みたい' });
    expect(w.trigger).toEqual({ allow: ['now', 'event'], default: 'event', events: ['issue.labeled'] });
    expect(w.target).toEqual({ many: true });
    expect(w.run).toEqual({ each: 'same_thread', whenWaiting: 'skip', maxParallel: 2 });
  });

  it('rejects [input] without kind', () => {
    const message = errorOf(doc(`
[input]
label = "x"
${TWO_STEPS}`));
    expect(message).toContain('input.kind');
  });

  it('normalizes an explicit agent kind the same as an omitted kind', () => {
    const implicit = parseWorkflowToml(doc('[[steps]]\nid = "a"\nskill = "s"'));
    const explicit = parseWorkflowToml(doc('[[steps]]\nid = "a"\nkind = "agent"\nskill = "s"'));
    expect(implicit.steps[0]).toEqual(explicit.steps[0]);
    expect(explicit.steps[0].kind).toBe('agent');
  });

  it('names an unknown kind and the available kinds', () => {
    const message = errorOf(doc('[[steps]]\nid = "review"\nkind = "choice"\nprofiles = "x"'));
    expect(message).toContain('steps[0] (review).kind');
    expect(message).toContain('unknown kind "choice" (available: agent, evaluate, threads)');
    expect(message).not.toContain('profiles');
  });

  it('requires skill for agent', () => {
    expect(errorOf(doc('[[steps]]\nid = "agent-step"'))).toContain('steps[0] (agent-step).skill');
  });

  it('reports a field that is not allowed for the selected kind', () => {
    const message = errorOf(doc('[[steps]]\nid = "a"\nskill = "s"\nunknown = true'));
    expect(message).toContain('steps[0] (a).unknown');
    expect(message).toContain('not allowed for kind "agent"');
  });
});

describe('parseWorkflowToml: after and the shape of the graph', () => {
  const chain = `
[[steps]]
id = "a"
skill = "s"
confirm = true

[[steps]]
id = "b"
skill = "s"

[[steps]]
id = "c"
skill = "s"
`;

  it('reads steps written in order as a straight line', () => {
    const w = parseWorkflowToml(doc(chain));
    expect(w.steps.map((s) => s.after)).toEqual([[], ['a'], ['b']]);
  });

  it('treats an explicit empty after as the start', () => {
    const w = parseWorkflowToml(doc(`
[[steps]]
id = "a"
skill = "s"

[[steps]]
id = "b"
skill = "s"

[[steps]]
id = "c"
skill = "s"
after = []
conversation = "new"
`));
    expect(w.steps.map((s) => s.after)).toEqual([[], ['a'], []]);
  });

  it('reads parallel steps (same after) and a merge (two after)', () => {
    const w = parseWorkflowToml(doc(`
[[steps]]
id = "a"
skill = "s"

[[steps]]
id = "b"
skill = "s"
after = ["a"]

[[steps]]
id = "c"
skill = "s"
after = ["a"]
conversation = "new"

[[steps]]
id = "d"
skill = "s"
after = ["b", "c"]
`));
    expect(w.steps.map((s) => [s.id, s.after])).toEqual([['a', []], ['b', ['a']], ['c', ['a']], ['d', ['b', 'c']]]);
  });

  it('rejects two parallel steps that both have writes = true', () => {
    const message = errorOf(doc(`
[[steps]]
id = "plan"
skill = "s"
confirm = true

[[steps]]
id = "a"
skill = "s"
after = ["plan"]
conversation = "new"
writes = true

[[steps]]
id = "b"
skill = "s"
after = ["plan"]
conversation = "new"
writes = true
`));
    expect(message).toContain('steps[1] (a).writes');
    expect(message).toContain('parallel with "b": writes = true cannot run in parallel');
  });

  it('rejects a writing step in parallel with a read-only step', () => {
    const message = errorOf(doc(`
[[steps]]
id = "a"
skill = "s"
confirm = true

[[steps]]
id = "write"
skill = "s"
after = ["a"]
conversation = "new"
writes = true

[[steps]]
id = "read"
skill = "s"
after = ["a"]
conversation = "new"
`));
    expect(message).toContain('steps[1] (write).writes');
    expect(message).toContain('parallel with "read": writes = true cannot run in parallel');
  });

  it('points to the writing step when it follows the read-only branch', () => {
    const message = errorOf(doc(`
[[steps]]
id = "a"
skill = "s"
confirm = true

[[steps]]
id = "read"
skill = "s"
after = ["a"]
conversation = "new"

[[steps]]
id = "write"
skill = "s"
after = ["a"]
conversation = "new"
writes = true
`));
    expect(message).toContain('steps[2] (write).writes');
    expect(message).toContain('parallel with "read": writes = true cannot run in parallel');
  });

  it('allows a writing step followed by a read-only step', () => {
    const workflow = parseWorkflowToml(doc(`
[[steps]]
id = "a"
skill = "s"
confirm = true

[[steps]]
id = "write"
skill = "s"
after = ["a"]
conversation = "new"
writes = true

[[steps]]
id = "read"
skill = "s"
after = ["write"]
conversation = "new"
`));
    expect(workflow.steps.map((step) => step.id)).toEqual(['a', 'write', 'read']);
  });

  it('rejects two parallel steps that both use conversation = "run"', () => {
    const message = errorOf(doc(`
[[steps]]
id = "a"
skill = "s"

[[steps]]
id = "b"
skill = "s"
after = []
`));
    expect(message).toContain('steps[1] (b).conversation');
    expect(message).toContain('"a"');
    expect(message).toContain('"new"');
  });

  it('rejects an id that is not lowercase letters, digits and hyphens', () => {
    const message = errorOf(doc(`
[[steps]]
id = "Plan_1"
skill = "s"
`));
    expect(message).toContain('steps[0] (Plan_1).id');
  });

  it('rejects duplicate step ids', () => {
    const message = errorOf(doc(`
[[steps]]
id = "a"
skill = "s"

[[steps]]
id = "a"
skill = "s"
`));
    expect(message).toContain('steps[1] (a).id');
    expect(message).toContain('duplicate');
  });

  it('skips checks that walk connections while two steps share an id', () => {
    const message = errorOf(doc(`
[[steps]]
id = "a"
skill = "s"
writes = true

[[steps]]
id = "a"
skill = "s"
after = ["zzz"]
on_fail = "zzz"
max_retries = 2
`));
    expect(message).toContain('steps[1] (a).id');
    expect(message).not.toContain('writes');
    expect(message).not.toContain('after');
    expect(message).not.toContain('on_fail');
  });

  it('rejects an after that names a step below', () => {
    const message = errorOf(doc(`
[[steps]]
id = "a"
skill = "s"
after = ["b"]

[[steps]]
id = "b"
skill = "s"
`));
    expect(message).toContain('steps[0] (a).after');
    expect(message).toContain('"b"');
  });

  it('rejects an after that names an unknown step', () => {
    const message = errorOf(doc(`
[[steps]]
id = "a"
skill = "s"

[[steps]]
id = "b"
skill = "s"
after = ["zzz"]
`));
    expect(message).toContain('steps[1] (b).after');
    expect(message).toContain('"zzz"');
  });

  it('rejects a repeated name in after', () => {
    const message = errorOf(doc(`
[[steps]]
id = "a"
skill = "s"

[[steps]]
id = "b"
skill = "s"

[[steps]]
id = "c"
skill = "s"
after = ["a", "a"]
`));
    expect(message).toContain('steps[2] (c).after');
    expect(message).toContain('duplicate');
  });
});

describe('parseWorkflowToml: on_fail and max_retries', () => {
  it('accepts an on_fail that is an ancestor reachable through after, and defaults max_retries to 2', () => {
    const w = parseWorkflowToml(doc(`
[[steps]]
id = "a"
skill = "s"
confirm = true

[[steps]]
id = "b"
skill = "s"

[[steps]]
id = "c"
skill = "s"
after = ["b"]
on_fail = "a"
`));
    expect(w.steps[2].onFail).toBe('a');
    expect(w.steps[2].maxRetries).toBe(2);
    expect('maxRetries' in w.steps[1]).toBe(false);
  });

  it('keeps an explicit max_retries of 1..5', () => {
    expect(parseWorkflowToml(doc(`
[[steps]]
id = "a"
skill = "s"

[[steps]]
id = "b"
skill = "s"
on_fail = "a"
max_retries = 1
`)).steps[1].maxRetries).toBe(1);
    expect(parseWorkflowToml(doc(`
[[steps]]
id = "a"
skill = "s"

[[steps]]
id = "b"
skill = "s"
on_fail = "a"
max_retries = 5
`)).steps[1].maxRetries).toBe(5);
  });

  it('rejects max_retries outside 1..5', () => {
    for (const value of [0, 6, 2.5]) {
      const message = errorOf(doc(`
[[steps]]
id = "a"
skill = "s"

[[steps]]
id = "b"
skill = "s"
on_fail = "a"
max_retries = ${value}
`));
      expect(message).toContain('steps[1] (b).max_retries');
    }
  });

  it('rejects max_retries without on_fail', () => {
    const message = errorOf(doc(`
[[steps]]
id = "a"
skill = "s"
max_retries = 2
`));
    expect(message).toContain('steps[0] (a).max_retries');
    expect(message).toContain('on_fail');
  });

  it('rejects an on_fail that is not reachable through after', () => {
    const message = errorOf(doc(`
[[steps]]
id = "a"
skill = "s"

[[steps]]
id = "b"
skill = "s"
after = ["a"]

[[steps]]
id = "c"
skill = "s"
after = ["a"]
conversation = "new"

[[steps]]
id = "d"
skill = "s"
after = ["c"]
on_fail = "b"
`));
    expect(message).toContain('steps[3] (d).on_fail');
    expect(message).toContain('"b"');
  });

  it('rejects an on_fail that names itself or a step below', () => {
    const self = errorOf(doc(`
[[steps]]
id = "a"
skill = "s"
on_fail = "a"
`));
    expect(self).toContain('steps[0] (a).on_fail');
    const below = errorOf(doc(`
[[steps]]
id = "a"
skill = "s"
on_fail = "b"

[[steps]]
id = "b"
skill = "s"
`));
    expect(below).toContain('steps[0] (a).on_fail');
  });

  it('allows on_fail to point to a step without writes (go back to the plan, for example)', () => {
    const w = parseWorkflowToml(doc(`
[[steps]]
id = "plan"
skill = "s"
confirm = true

[[steps]]
id = "implement"
skill = "s"
writes = true

[[steps]]
id = "review"
skill = "s"
on_fail = "plan"
`));
    expect(w.steps[2].onFail).toBe('plan');
  });
});

describe('parseWorkflowToml: writes needs a confirm before it', () => {
  it('rejects writes without any confirm step before it', () => {
    const message = errorOf(doc(`
[[steps]]
id = "plan"
skill = "s"

[[steps]]
id = "implement"
skill = "s"
writes = true
`));
    expect(message).toContain('steps[1] (implement).writes');
    expect(message).toContain('confirm');
  });

  it('does not count confirm on the writing step itself', () => {
    const message = errorOf(doc(`
[[steps]]
id = "implement"
skill = "s"
confirm = true
writes = true
`));
    expect(message).toContain('steps[0] (implement).writes');
  });

  it('does not count a confirm step that is not an ancestor', () => {
    const message = errorOf(doc(`
[[steps]]
id = "a"
skill = "s"

[[steps]]
id = "plan"
skill = "s"
after = ["a"]
confirm = true

[[steps]]
id = "other"
skill = "s"
after = ["a"]
conversation = "new"

[[steps]]
id = "implement"
skill = "s"
after = ["other"]
writes = true
`));
    expect(message).toContain('steps[3] (implement).writes');
  });

  it('accepts a confirm ancestor reached through after', () => {
    const w = parseWorkflowToml(doc(TWO_STEPS));
    expect(agentStep(w, 1).writes).toBe(true);
  });
});

describe('parseWorkflowToml: profiles and conversation', () => {
  const withProfiles = (profileLines: string, extra = '') => doc(`
[[steps]]
id = "plan"
skill = "s"
confirm = true

[[steps]]
id = "implement"
skill = "s"
writes = true

[[steps]]
id = "review"
skill = "s"
${profileLines}
${extra}
`);

  it('accepts two profiles with conversation = "new" and no writes', () => {
    const w = parseWorkflowToml(withProfiles('profiles = ["review-a", "review-b"]', 'conversation = "new"'));
    expect(w.steps[2].profiles).toEqual(['review-a', 'review-b']);
    expect(agentStep(w, 2).conversation).toBe('new');
  });

  it('rejects two profiles without conversation = "new"', () => {
    const message = errorOf(withProfiles('profiles = ["review-a", "review-b"]'));
    expect(message).toContain('steps[2] (review).conversation');
    expect(message).toContain('new');
  });

  it('rejects two profiles with writes = true', () => {
    const message = errorOf(withProfiles('profiles = ["review-a", "review-b"]', 'conversation = "new"\nwrites = true'));
    expect(message).toContain('steps[2] (review).writes');
  });

  it('allows a single profile with conversation = "run" and writes', () => {
    const w = parseWorkflowToml(withProfiles('profiles = ["review-a"]', 'writes = true'));
    expect(w.steps[2].profiles).toEqual(['review-a']);
    expect(agentStep(w, 2).conversation).toBe('run');
  });

  it('rejects an empty profiles list instead of treating it as omitted', () => {
    const message = errorOf(withProfiles('profiles = []'));
    expect(message).toContain('steps[2] (review).profiles');
  });

  it('rejects a profile name with the wrong shape', () => {
    const message = errorOf(withProfiles('profiles = ["Review_A"]'));
    expect(message).toContain('steps[2] (review).profiles');
  });

  it('rejects duplicate profile names', () => {
    const message = errorOf(withProfiles('profiles = ["review-a", "review-a"]', 'conversation = "new"'));
    expect(message).toContain('steps[2] (review).profiles');
    expect(message).toContain('duplicate profile');
  });

  it('keeps a count from 1 to 5, and none that is not written', () => {
    for (const count of [1, 5]) {
      const w = parseWorkflowToml(withProfiles(`count = ${count}`, 'conversation = "new"'));
      expect(agentStep(w, 2).count).toBe(count);
    }
    expect('count' in parseWorkflowToml(withProfiles('')).steps[2]).toBe(false);
    for (const count of [0, 6, 1.5]) {
      expect(errorOf(withProfiles(`count = ${count}`, 'conversation = "new"'))).toContain('steps[2] (review).count');
    }
  });

  it('accepts a count with one profile, and refuses it with two', () => {
    const one = parseWorkflowToml(withProfiles('count = 2\nprofiles = ["review-a"]', 'conversation = "new"'));
    expect(one.steps[2]).toMatchObject({ count: 2, profiles: ['review-a'] });
    const message = errorOf(withProfiles('count = 2\nprofiles = ["review-a", "review-b"]', 'conversation = "new"'));
    expect(message).toContain('steps[2] (review).count');
  });

  it('asks of a count of 2 or more what it asks of two profiles', () => {
    expect(errorOf(withProfiles('count = 2'))).toContain('steps[2] (review).conversation: count of 2 or more needs');
    expect(errorOf(withProfiles('count = 2', 'conversation = "new"\nwrites = true'))).toContain('steps[2] (review).writes');
    expect(agentStep(parseWorkflowToml(withProfiles('count = 1', 'writes = true')), 2).count).toBe(1);
  });

  it('refuses more than 5 profiles', () => {
    const names = ['a', 'b', 'c', 'd', 'e', 'f'].map((name) => `"${name}"`).join(', ');
    expect(errorOf(withProfiles(`profiles = [${names}]`, 'conversation = "new"'))).toContain('steps[2] (review).profiles');
  });
});

describe('parseWorkflowToml: verify', () => {
  it('accepts the known value "push"', () => {
    const w = parseWorkflowToml(doc(`
[[steps]]
id = "push"
skill = "s"
verify = "push"
`));
    expect(agentStep(w, 0).verify).toBe('push');
  });

  it('rejects any other value', () => {
    const message = errorOf(doc(`
[[steps]]
id = "push"
skill = "s"
verify = "pr"
`));
    expect(message).toContain('steps[0] (push).verify');
  });
});

describe('parseWorkflowToml: trigger', () => {
  it('rejects a default outside allow', () => {
    const message = errorOf(doc(`
[trigger]
allow = ["schedule"]
default = "now"
${TWO_STEPS}`));
    expect(message).toContain('trigger.default');
  });

  it('rejects an empty allow', () => {
    const message = errorOf(doc(`
[trigger]
allow = []
${TWO_STEPS}`));
    expect(message).toContain('trigger.allow');
  });

  it('rejects events when allow has no "event"', () => {
    const message = errorOf(doc(`
[input]
kind = "request"

[trigger]
allow = ["now"]
events = ["issue.labeled"]
${TWO_STEPS}`));
    expect(message).toContain('trigger.events');
    expect(message).toContain('event');
  });

  it('rejects an unknown event name', () => {
    const message = errorOf(doc(`
[input]
kind = "request"

[trigger]
allow = ["event"]
default = "event"
events = ["issue.opened"]
${TWO_STEPS}`));
    expect(message).toContain('trigger.events.0');
    expect(message).toContain('unknown event');
  });

  it('rejects an event whose input kind differs from input.kind', () => {
    const message = errorOf(doc(`
[input]
kind = "request"

[trigger]
allow = ["event"]
default = "event"
events = ["pr.merged"]
${TWO_STEPS}`));
    expect(message).toContain('trigger.events.0');
    expect(message).toContain('"pr"');
  });

  it('accepts each known event with its input kind', () => {
    const cases: [string, string][] = [
      ['request', 'issue.labeled'],
      ['pr', 'pr.merged'],
      ['file', 'file.added'],
    ];
    for (const [kind, event] of cases) {
      const w = parseWorkflowToml(doc(`
[input]
kind = "${kind}"

[trigger]
allow = ["event"]
default = "event"
events = ["${event}"]
${TWO_STEPS}`));
      expect(w.trigger.events).toEqual([event]);
    }
  });

  it('rejects trigger.events when [input] is omitted (there is no input kind to match)', () => {
    const message = errorOf(doc(`
[trigger]
allow = ["event"]
default = "event"
events = ["issue.labeled"]
${TWO_STEPS}`));
    expect(message).toContain('trigger.events.0');
    expect(message).toContain('input.kind');
    expect(message).toContain('none');
  });

  it('rejects allow = ["event"] without any events (omitted or empty)', () => {
    for (const trigger of [
      'allow = ["event"]\ndefault = "event"',
      'allow = ["now", "event"]\nevents = []',
    ]) {
      const message = errorOf(doc(`
[trigger]
${trigger}
${TWO_STEPS}`));
      expect(message).toContain('trigger.events');
      expect(message).toContain('event');
    }
  });

  it('rejects a repeated trigger in allow', () => {
    const message = errorOf(doc(`
[trigger]
allow = ["now", "now"]
${TWO_STEPS}`));
    expect(message).toContain('trigger.allow.1');
    expect(message).toContain('duplicate');
  });

  it('rejects a repeated event in events', () => {
    const message = errorOf(doc(`
[input]
kind = "request"

[trigger]
allow = ["event"]
default = "event"
events = ["issue.labeled", "issue.labeled"]
${TWO_STEPS}`));
    expect(message).toContain('trigger.events.1');
    expect(message).toContain('duplicate');
  });
});

describe('parseWorkflowToml: step limit', () => {
  const linear = (n: number): string => Array.from({ length: n }, (_, i) => `[[steps]]\nid = "s${i}"\nskill = "s"\n`).join('\n');

  it('allows up to 50 steps and rejects 51', () => {
    expect(parseWorkflowToml(doc(linear(50))).steps).toHaveLength(50);
    const message = errorOf(doc(linear(51)));
    expect(message).toContain('steps');
  });
});

describe('parseWorkflowToml: unknown fields', () => {
  it('rejects an unknown top-level field', () => {
    const message = errorOf(doc(`extra = 1\n${TWO_STEPS}`));
    expect(message).toContain('extra');
  });

  it('rejects an unknown field in a table', () => {
    expect(errorOf(doc(`
[input]
kind = "request"
bogus = true
${TWO_STEPS}`))).toContain('input');
    expect(errorOf(doc(`
[trigger]
bogus = true
${TWO_STEPS}`))).toContain('trigger');
    expect(errorOf(doc(`
[target]
bogus = true
${TWO_STEPS}`))).toContain('target');
    expect(errorOf(doc(`
[run]
bogus = true
${TWO_STEPS}`))).toContain('run');
  });

  it('rejects an unknown field in a step and names the step', () => {
    const message = errorOf(doc(`
[[steps]]
id = "plan"
skill = "s"
bogus = true
`));
    expect(message).toContain('steps[0] (plan)');
    expect(message).toContain('bogus');
  });
});

describe('parseWorkflowToml: lengths', () => {
  it('allows label up to 200 characters and rejects 201', () => {
    const ok = parseWorkflowToml(`name = "demo"\nlabel = "${'a'.repeat(200)}"\n${TWO_STEPS}`);
    expect(ok.label).toHaveLength(200);
    const message = errorOf(`name = "demo"\nlabel = "${'a'.repeat(201)}"\n${TWO_STEPS}`);
    expect(message).toContain('label');
  });

  it('allows description and example up to 1000 characters and rejects 1001', () => {
    const ok = parseWorkflowToml(`name = "demo"\nlabel = "x"\ndescription = "${'d'.repeat(1000)}"\n[input]\nkind = "request"\nexample = "${'e'.repeat(1000)}"\n${TWO_STEPS}`);
    expect(ok.description).toHaveLength(1000);
    expect(ok.input.example).toHaveLength(1000);
    expect(errorOf(`name = "demo"\nlabel = "x"\ndescription = "${'d'.repeat(1001)}"\n${TWO_STEPS}`)).toContain('description');
    expect(errorOf(`name = "demo"\nlabel = "x"\n[input]\nkind = "request"\nexample = "${'e'.repeat(1001)}"\n${TWO_STEPS}`)).toContain('example');
  });

  it('limits step and input labels to 200 characters', () => {
    expect(errorOf(doc(`
[[steps]]
id = "plan"
skill = "s"
label = "${'s'.repeat(201)}"
`))).toContain('steps[0] (plan).label');
    expect(errorOf(doc(`
[input]
kind = "request"
label = "${'i'.repeat(201)}"
${TWO_STEPS}`))).toContain('input.label');
  });
});

describe('builtin dev-standard workflow', () => {
  const file = path.join(resolveRoot(), 'harness', 'workflows', 'dev-standard.toml');

  it('passes every rule and has the five DevOps phases as steps', () => {
    const w = parseWorkflowToml(fs.readFileSync(file, 'utf-8'));
    expect(w.name).toBe('dev-standard');
    expect((w.steps as AgentWorkflowStep[]).map((s) => [s.id, s.skill])).toEqual([
      ['plan', 'planning-default'],
      ['implement', 'implementing-default'],
      ['review', 'reviewing-default'],
      ['test', 'testing-default'],
      ['push', 'pushing-default'],
    ]);
    expect(w.steps.map((s) => s.after)).toEqual([[], ['plan'], ['implement'], ['review'], ['test']]);
    expect(w.steps[0].confirm).toBe(true);
    expect(agentStep(w, 1).writes).toBe(true);
    expect(agentStep(w, 2).conversation).toBe('new');
    expect(w.steps[2].onFail).toBe('implement');
    expect(w.steps[3].onFail).toBe('implement');
    expect(agentStep(w, 4).verify).toBe('push');
    for (const step of w.steps) expect(step.profiles).toBeUndefined();
  });
});

describe('parseWorkflowToml: evaluate and when', () => {
  const toml = (value: string): string => JSON.stringify(value);
  const plan = '[[steps]]\nid = "plan"\nskill = "s"\nconfirm = true\n';
  const size = (more = 'question = "How large?"\nchoices = ["small", "large"]'): string => (
    `[[steps]]\nid = "size"\nkind = "evaluate"\n${more}\n`
  );
  const agent = (id: string, more: string): string => `[[steps]]\nid = "${id}"\nskill = "s"\nconversation = "new"\n${more}\n`;
  const writer = (id: string, more: string): string => agent(id, `writes = true\n${more}`);
  const lines = (message: string): string[] => message.split('; steps');

  it('reads an evaluation and the steps of its routes', () => {
    const workflow = parseWorkflowToml(doc(
      plan + size('label = "Size"\nquestion = "{{task.title}}?"\nchoices = ["small", "large"]\nprofiles = ["p"]\non_fail = "plan"')
      + agent('review', 'after = ["size"]\nwhen = { size = "large" }') + writer('implement', 'after = ["size", "review"]'),
    ));
    expect(workflow.steps[1]).toEqual({
      id: 'size', label: 'Size', kind: 'evaluate', question: '{{task.title}}?', choices: ['small', 'large'], after: ['plan'],
      confirm: false, profiles: ['p'], onFail: 'plan', maxRetries: 2,
    });
    expect(workflow.steps[2].when).toEqual({ size: 'large' });
  });

  it.each([
    ['choices = ["a", "b"]', 'steps[0] (size).question: required for kind "evaluate"'],
    ['question = "q"', 'steps[0] (size).choices: required for kind "evaluate"'],
    [`question = ${toml('q'.repeat(1001))}\nchoices = ["a", "b"]`, 'steps[0] (size).question'],
    ['question = "q"\nchoices = ["a"]', 'steps[0] (size).choices'],
    ['question = "q"\nchoices = ["a", "b", "c", "d", "e", "f"]', 'steps[0] (size).choices'],
    ['question = "q"\nchoices = ["a", "No"]', 'steps[0] (size).choices.1'],
    ['question = "q"\nchoices = ["a", "a"]', 'steps[0] (size).choices.1: duplicate choice "a"'],
    ['question = "q"\nchoices = ["a", "b"]\nprofiles = ["p", "r"]', 'steps[0] (size).profiles'],
    ['question = "{{sidekick.dir}}"\nchoices = ["a", "b"]', 'steps[0] (size).question: an evaluate step has no skill folder'],
    ...['count = 2', 'writes = false', 'skill = "s"', 'conversation = "new"', 'verify = "push"'].map((field) => [
      `question = "q"\nchoices = ["a", "b"]\n${field}`, `steps[0] (size).${field.split(' ')[0]}: field is not allowed for kind "evaluate"`,
    ]),
  ])('refuses an evaluation with %s', (more, message) => {
    expect(errorOf(doc(size(more)))).toContain(message);
  });

  it('refuses a when that names no evaluation of after, or no answer of it', () => {
    const base = plan + size();
    expect(errorOf(doc(base + agent('x', 'after = ["plan"]\nwhen = { size = "large" }'))))
      .toContain('steps[2] (x).when.size: "size" is not a step in this step\'s after');
    expect(errorOf(doc(base + agent('x', 'after = ["plan"]\nwhen = { plan = "large" }'))))
      .toContain('steps[2] (x).when.plan: "plan" is not an evaluate step');
    expect(errorOf(doc(base + agent('x', 'when = { size = "huge" }'))))
      .toContain('steps[2] (x).when.size: "huge" is not one of the choices of "size" (small, large)');
    expect(errorOf(doc(base + agent('x', 'when = {}')))).toContain('steps[2] (x).when: must name at least one step');
  });

  it('gives a wrong when alone, without what would follow from it', () => {
    const message = errorOf(doc(plan + size() + writer('small', 'after = ["size"]\nwhen = { size = "smal" }')
      + writer('large', 'after = ["size"]\nwhen = { size = "large" }')));
    expect(lines(message)).toHaveLength(1);
  });

  it('gives unreadable choices alone, though steps ask for their answers', () => {
    const message = errorOf(doc(size('question = "q"\nchoices = ["a"]') + agent('x', 'when = { size = "a" }')));
    expect(message).toContain('steps[0] (size).choices');
    expect(lines(message)).toHaveLength(1);
  });

  it('says nothing that rests on a field it could not read', () => {
    const only = (body: string, part: string): void => {
      const message = errorOf(doc(body));
      expect(message).toContain(part);
      expect(lines(message)).toHaveLength(1);
    };
    const gate = (confirm: string): string => `[[steps]]\nid = "plan"\nskill = "s"\nconfirm = ${confirm}\n`;
    only(gate('"yes"') + writer('implement', 'after = ["plan"]'), 'steps[0] (plan).confirm');
    only(plan + writer('implement', 'after = "plan"'), 'steps[1] (implement).after');
    only(plan + agent('x', 'on_fail = 1\nmax_retries = 2'), 'steps[1] (x).on_fail');
    only(
      '[[steps]]\nid = "size"\nkind = 1\nquestion = "q"\nchoices = ["a", "b"]\n' + agent('x', 'after = ["size"]\nwhen = { size = "a" }'),
      'steps[0] (size).kind',
    );
    only(gate('true').replace('"plan"', '"Plan"') + writer('implement', 'after = ["Plan"]'), 'steps[0] (Plan).id');
    only(
      plan + size() + writer('small', 'after = ["size"]\nwhen = "small"') + writer('large', 'after = ["size"]\nwhen = { size = "large" }'),
      'steps[2] (small).when',
    );
  });

  it('counts a step that waits for an unknown name as running, and keeps what is wrong behind it', () => {
    const message = errorOf(doc(
      plan + agent('a', 'after = ["nope"]') + writer('one', 'after = ["plan", "a"]') + writer('two', 'after = ["plan", "a"]'),
    ));
    expect(message).toContain('steps[1] (a).after.0');
    expect(message).toContain('parallel with "two": writes = true cannot run in parallel');
    expect(message).not.toContain('needs a confirm');
  });

  it('checks the other steps along the routes beside one whose when is wrong', () => {
    const small = 'after = ["size"]\nwhen = { size = "small" }';
    const message = errorOf(doc(
      plan + size() + agent('bad', 'after = ["size"]\nwhen = { size = "huge" }') + writer('one', small) + writer('two', small),
    ));
    expect(message).toContain('steps[2] (bad).when.size');
    expect(message).toContain('parallel with "two": writes = true cannot run in parallel');
  });

  it('refuses thousands of steps at once, comparing none of them', () => {
    const many = Array.from({ length: 5000 }, (_, i) => `[[steps]]\nid = "s${i}"\nskill = "s"\nafter = []\nwrites = true\n`).join('');
    const started = performance.now();
    const message = errorOf(doc(many));
    expect(performance.now() - started).toBeLessThan(5000);
    expect(message).toContain('steps:');
    expect(message).not.toContain('parallel');
  });

  it('refuses writing on a route without the confirmation, once for each step', () => {
    const message = errorOf(doc(
      size('question = "q"\nchoices = ["a", "b", "c", "d", "e"]')
      + agent('gate', 'after = ["size"]\nwhen = { size = "a" }\nconfirm = true')
      + writer('implement', 'after = ["size", "gate"]'),
    ));
    expect(message).toBe('steps[2] (implement).writes: writes = true needs a confirm = true step that runs before it (when size = b)');
  });

  it('refuses a way back to a step that is skipped while the failing one runs', () => {
    expect(errorOf(doc(
      plan + size() + agent('fix', 'after = ["size"]\nwhen = { size = "large" }')
      + agent('test', 'after = ["size", "fix"]\non_fail = "fix"'),
    ))).toBe('steps[3] (test).on_fail: "fix" is skipped while this step runs (when size = small)');
  });

  it('refuses a step no route runs, and says nothing of what only follows it', () => {
    const inner = size('after = ["size"]\nwhen = { size = "large" }\nquestion = "q"\nchoices = ["a", "b"]').replace('id = "size"', 'id = "inner"');
    const message = errorOf(doc(
      size() + inner
      + agent('never', 'after = ["size", "inner"]\nwhen = { size = "small", inner = "a" }')
      + agent('follows', 'after = ["never"]'),
    ));
    expect(message).toBe('steps[2] (never).when: no combination of answers runs this step');
  });

  it('lets two writers be on different routes, and refuses them where one route runs both', () => {
    const base = plan + size();
    const small = writer('small', 'after = ["size"]\nwhen = { size = "small" }');
    expect(() => parseWorkflowToml(doc(base + small + writer('large', 'after = ["size"]\nwhen = { size = "large" }')))).not.toThrow();
    expect(errorOf(doc(base + small + writer('also', 'after = ["size"]\nwhen = { size = "small" }'))))
      .toContain('parallel with "also": writes = true cannot run in parallel');
  });

  it('refuses more than 256 combinations of answers, naming the step that goes over', () => {
    const many = Array.from({ length: 9 }, (_, i) => size('after = []\nquestion = "q"\nchoices = ["a", "b"]').replace('"size"', `"q${i}"`));
    expect(errorOf(doc(many.join('')))).toBe('steps[8] (q8).choices: the answers of the evaluate steps make 512 combinations; 256 at most');
    expect(() => parseWorkflowToml(doc(many.slice(0, 8).join('')))).not.toThrow();
  });

  it('gives what is wrong with fields, between steps and in the trigger at once', () => {
    const message = errorOf(`name = "BAD"\nlabel = "l"\n[trigger]\ndefault = "event"\n[[steps]]\nid = "a"\nskill = "s"\nwrites = true\n`
      + '[[steps]]\nid = "b"\nafter = ["z"]\n');
    for (const part of ['name:', 'steps[1] (b).skill: required', 'steps[0] (a).writes:', 'steps[1] (b).after.0:', 'trigger.default:']) {
      expect(message).toContain(part);
    }
  });
});

const BATCH = `
[target]
many = true

[[steps]]
id = "items"
kind = "threads"
workflow = "dev-standard"
writes = true

[[steps]]
id = "review"
skill = "s"
confirm = true
after = ["items"]

[[steps]]
id = "push"
skill = "s"
writes = true
`;

describe('parseWorkflowToml: threads', () => {
  it('reads a threads step, which needs no confirmation before it, and whether the workflow stands alone', () => {
    const w = parseWorkflowToml(doc(BATCH));
    expect(w.standalone).toBe(true);
    expect(w.steps[0]).toEqual({ id: 'items', label: 'items', kind: 'threads', after: [], confirm: false, workflow: 'dev-standard', writes: true });
    expect(parseWorkflowToml(doc(BATCH.replace('writes = true\n\n[[steps]]', '\n[[steps]]'))).steps[0]).toMatchObject({ writes: true });
    expect(parseWorkflowToml(`standalone = false\n${doc(TWO_STEPS)}`).standalone).toBe(false);
  });

  it('lets a step after it write without a confirmation of its own', () => {
    const fix = '\n[[steps]]\nid = "fix"\nskill = "s"\nwrites = true\nafter = ["items"]\n';
    const batch = BATCH.slice(0, BATCH.indexOf('\n[[steps]]\nid = "review"'));
    expect(() => parseWorkflowToml(doc(batch + fix))).not.toThrow();
    // A step beside it, not after it, is still held to the rule.
    expect(errorOf(doc(`${batch}\n[[steps]]\nid = "fix"\nskill = "s"\nwrites = true\nafter = []\n`))).toContain('needs a confirm = true step');
  });

  it('takes a later step that goes back to one after it', () => {
    const fix = '\n[[steps]]\nid = "check"\nskill = "s"\non_fail = "review"\n';
    expect(() => parseWorkflowToml(doc(BATCH + fix))).not.toThrow();
  });

  const item = 'kind = "threads"\nworkflow = "dev-standard"';
  it.each([
    ['without a workflow', BATCH.replace('workflow = "dev-standard"\n', ''), 'required for kind "threads"'],
    ['with a skill', BATCH.replace(item, `${item}\nskill = "s"`), 'field is not allowed for kind "threads"'],
    ['with profiles', BATCH.replace(item, `${item}\nprofiles = ["a"]`), 'field is not allowed'],
    ['with a count', BATCH.replace(item, `${item}\ncount = 2`), 'field is not allowed'],
    ['with a conversation', BATCH.replace(item, `${item}\nconversation = "new"`), 'field is not allowed'],
    ['with verify', BATCH.replace(item, `${item}\nverify = "push"`), 'field is not allowed'],
    ['with on_fail', BATCH.replace(item, `${item}\non_fail = "items"`), 'field is not allowed'],
    ['with writes = false', BATCH.replace('writes = true', 'writes = false'), 'steps[0] (items).writes'],
    ['without many', BATCH.replace('many = true', 'many = false'), 'needs target.many = true'],
    ['many without it', `[target]\nmany = true\n${TWO_STEPS}`, 'needs a step of kind "threads" (remove the line "many = true" to use this workflow)'],
    ['twice', `${BATCH}\n[[steps]]\nid = "again"\n${item}\n`, 'one threads step at most'],
    ['more at once than three', `[run]\nmax_parallel = 4\n${BATCH}`, '3 at most'],
    ['gone back to', BATCH.replace('confirm = true\nafter', 'confirm = true\non_fail = "items"\nafter'), 'it cannot be gone back to'],
    ['gone back over', BATCH.replace('id = "items"', 'id = "items"\nafter = ["plan"]').replace('[[steps]]', '[[steps]]\nid = "plan"\nskill = "s"\n\n[[steps]]')
      .replace('confirm = true\nafter', 'confirm = true\non_fail = "plan"\nafter'), 'it cannot be gone back to'],
  ])('refuses a threads step %s', (_name, body, reason) => {
    expect(errorOf(doc(body))).toContain(reason);
  });
});
