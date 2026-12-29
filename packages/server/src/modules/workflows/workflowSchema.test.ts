import * as fs from 'fs';
import * as path from 'path';
import { describe, expect, it } from 'vitest';
import { resolveRoot } from '../../shared/releaseInfo';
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
max_parallel = 5
${TWO_STEPS}`));
    expect(w.input).toEqual({ kind: 'request', label: '依頼内容', required: true, example: '一覧を日付で絞り込みたい' });
    expect(w.trigger).toEqual({ allow: ['now', 'event'], default: 'event', events: ['issue.labeled'] });
    expect(w.target).toEqual({ many: true });
    expect(w.run).toEqual({ each: 'same_thread', whenWaiting: 'skip', maxParallel: 5 });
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
    expect(message).toContain('unknown kind "choice" (available: agent)');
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
    expect(w.steps[1].writes).toBe(true);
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
    expect(w.steps[2].conversation).toBe('new');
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
    expect(w.steps[2].conversation).toBe('run');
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
      expect(w.steps[2].count).toBe(count);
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
    expect(parseWorkflowToml(withProfiles('count = 1', 'writes = true')).steps[2].count).toBe(1);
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
    expect(w.steps[0].verify).toBe('push');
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
    expect(w.steps.map((s) => [s.id, s.skill])).toEqual([
      ['plan', 'planning-default'],
      ['implement', 'implementing-default'],
      ['review', 'reviewing-default'],
      ['test', 'testing-default'],
      ['push', 'pushing-default'],
    ]);
    expect(w.steps.map((s) => s.after)).toEqual([[], ['plan'], ['implement'], ['review'], ['test']]);
    expect(w.steps[0].confirm).toBe(true);
    expect(w.steps[1].writes).toBe(true);
    expect(w.steps[2].conversation).toBe('new');
    expect(w.steps[2].onFail).toBe('implement');
    expect(w.steps[3].onFail).toBe('implement');
    expect(w.steps[4].verify).toBe('push');
    for (const step of w.steps) expect(step.profiles).toBeUndefined();
  });
});
