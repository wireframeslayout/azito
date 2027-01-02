import { prefixed, reasonPartsOf, renderReason } from './reasonParts';
import { describe, expect, it } from 'vitest';
import type { SnapshotStep } from '../snapshot/RunSnapshotContent';
import { decideNext } from './decideNext';
import { stepProgress } from './stepStatus';
import type { StepAction, StepRow, StepState } from './StepRow';
import { evaluate, step, unknownKind } from './testing/snapshotSteps';

/** How one partner ends, and what a person does with an attempt that waits. Both depend on the place only, not on time. */
interface Script {
  outcome(stepId: string, attempt: number, lane: number): 'ok' | 'fail' | 'no_report';
  decision(stepId: string, attempt: number): 'approve' | 'reject';
  /** Which answer of an evaluation: the place in its `choices`. */
  answer(stepId: string, attempt: number): number;
}

function scripted(
  outcomes: Record<string, 'fail' | 'no_report'> = {}, rejected: string[] = [], answers: Record<string, number> = {},
): Script {
  return {
    outcome: (id, attempt, lane) => outcomes[`${id}#${attempt}.${lane}`] ?? outcomes[`${id}#${attempt}`] ?? outcomes[id] ?? 'ok',
    decision: (id, attempt) => (rejected.includes(`${id}#${attempt}`) ? 'reject' : 'approve'),
    answer: (id, attempt) => answers[`${id}#${attempt}`] ?? answers[id] ?? 0,
  };
}

function row(rows: readonly StepRow[], data: Pick<StepRow, 'stepId' | 'attempt' | 'lane' | 'state' | 'reason' | 'causedBy'>): StepRow {
  const id = rows.length + 1;
  return { id, runId: 1, profile: 'p1', summary: null, choice: null, comment: null, endedAt: null, answeredQuestionId: null, decisionAnswerId: null, pushCheck: null, pushTold: false, pushBase: null, files: null, ...data };
}

function apply(rows: StepRow[], actions: StepAction[]): StepRow[] {
  let next = rows;
  for (const action of actions) {
    if (action.type === 'start' || action.type === 'hold') {
      const lanes = action.type === 'start' ? action.profiles.length : 1;
      for (let lane = 0; lane < lanes; lane++) {
        next = [...next, row(next, {
          stepId: action.stepId,
          attempt: action.attempt,
          lane,
          state: action.type === 'start' ? 'running' : 'confirm',
          reason: action.type === 'start' ? null : action.reason,
          causedBy: action.causes[0] ?? null,
        })];
      }
    } else if (action.type === 'confirm') {
      // As `applyDecision` writes it.
      next = next.map((r) => (r.id === action.rowId
        ? { ...r, state: 'confirm', reason: renderReason(prefixed('max_retries', reasonPartsOf(r.reason, null))) } : r));
    } else if (action.type === 'settle') {
      next = next.map((r) => (r.id === action.rowId ? { ...r, state: 'done' } : r));
    }
  }
  return next;
}

const decide = (steps: SnapshotStep[], rows: StepRow[]): StepRow[] => apply(rows, decideNext(steps, rows));

interface Event { name: string; next: StepRow[] }

// What follows is worked out from the rows alone, without `stepProgress`, to check it from outside.
function newestOf(rows: StepRow[], stepId: string): StepRow[] {
  const own = rows.filter((r) => r.stepId === stepId);
  const attempt = Math.max(0, ...own.map((r) => r.attempt));
  return own.filter((r) => r.attempt === attempt);
}

/**
 * Whether a step is over, and then whether it ran and the newest row that follows from: its newest rows are all done and
 * younger than what everything before it follows from, or it is left out of the route the answers chose. Null: not over.
 */
function over(steps: SnapshotStep[], rows: StepRow[], stepId: string): { ran: boolean; since: number } | null {
  const { after, when } = steps.find((s) => s.id === stepId)!;
  const deps = new Map(after.map((id) => [id, over(steps, rows, id)]));
  if ([...deps.values()].some((dep) => dep === null)) return null;
  const since = Math.max(0, ...[...deps.values()].map((dep) => dep!.since));
  const unmet = Object.entries(when ?? {}).some(([id, value]) => !deps.get(id)!.ran || newestOf(rows, id)[0].choice !== value);
  if (unmet || (after.length > 0 && [...deps.values()].every((dep) => !dep!.ran))) return { ran: false, since };
  const own = newestOf(rows, stepId);
  if (own.length === 0 || !own.every((r) => r.state === 'done' && r.id > since)) return null;
  return { ran: true, since: Math.max(...own.map((r) => r.id)) };
}

/** `decide`, checking that nothing starts before what it waits for is over and no step goes back more often than allowed. */
function checked(steps: SnapshotStep[], rows: StepRow[]): StepRow[] {
  const next = decide(steps, rows);
  const before = next.slice(0, rows.length);
  for (const added of next.slice(rows.length)) {
    for (const dep of steps.find((s) => s.id === added.stepId)!.after) {
      expect(over(steps, before, dep), `${added.stepId} started before ${dep} was over`).not.toBeNull();
    }
    const assumed = [...before, { ...added, state: 'done' as const, id: before.length + 1 }];
    expect(over(steps, assumed, added.stepId)?.ran, `${added.stepId} started although its route was not chosen`).toBe(true);
  }
  for (const s of steps) {
    const own = next.filter((r) => r.stepId === s.id);
    const attempts = [...new Set(own.map((r) => r.attempt))].map((a) => own.filter((r) => r.attempt === a));
    const wentBack = attempts.filter((lanes) => lanes.some((r) => r.state === 'failed')
      && !lanes.some((r) => r.state === 'running' || r.state === 'cancelled'));
    const limit = s.onFail === undefined ? 0 : (s.maxRetries ?? 0);
    expect(wentBack.length, `${s.id} went back more than ${limit} times`).toBeLessThanOrEqual(limit);
  }
  return next;
}

function answerOf(steps: SnapshotStep[], script: Script, { stepId, attempt }: StepRow): string | null {
  const own = steps.find((s) => s.id === stepId)!;
  return own.kind === 'evaluate' ? own.choices[script.answer(stepId, attempt)] : null;
}

/** Everything that can happen next: a partner returns, or a person decides on an attempt whose partners all returned. */
function events(steps: SnapshotStep[], rows: StepRow[], script: Script): Event[] {
  const ends = rows.filter((r) => r.state === 'running').map((running): Event => {
    const outcome = script.outcome(running.stepId, running.attempt, running.lane);
    const own = steps.find((s) => s.id === running.stepId)!;
    const state: StepState = outcome === 'fail' ? 'failed' : outcome === 'no_report' || own.confirm ? 'confirm' : 'done';
    const choice = outcome === 'ok' ? answerOf(steps, script, running) : null;
    const ended = rows.map((r) => (r.id === running.id ? { ...r, state, choice, reason: outcome === 'ok' ? null : outcome } : r));
    return { name: `${running.stepId}#${running.attempt}.${running.lane}:${outcome}`, next: checked(steps, ended) };
  });
  const attempts = new Set(rows.filter((r) => r.state === 'confirm').map((r) => `${r.stepId}#${r.attempt}`));
  const decisions = [...attempts]
    .filter((key) => !rows.some((r) => `${r.stepId}#${r.attempt}` === key && r.state === 'running'))
    .map((key): Event => {
      const [stepId, attempt] = key.split('#');
      const decision = script.decision(stepId, Number(attempt));
      const state: StepState = decision === 'approve' ? 'done' : 'cancelled';
      // A person who approves gives the answer a row has none of.
      const decided = rows.map((r) => (`${r.stepId}#${r.attempt}` === key && r.state === 'confirm'
        ? { ...r, state, choice: r.choice ?? answerOf(steps, script, r) }
        : r));
      return { name: `${key}:${decision}`, next: checked(steps, decided) };
    });
  return [...ends, ...decisions];
}

const shape = (rows: StepRow[]): string[] => rows.map((r) => `${r.stepId}#${r.attempt}.${r.lane}:${r.state}`).sort();

/** Two states with the same rows and the same standing of every step go on alike. */
function stateKey(steps: SnapshotStep[], rows: StepRow[]): string {
  const statuses = [...stepProgress(steps, rows).values()].map((p) => p.status);
  return JSON.stringify([shape(rows), statuses]);
}

/** Tries every order; fails, naming the graph and both orders, when two orders do not end alike. */
function everyOrder(steps: SnapshotStep[], script: Script = scripted()): StepRow[] {
  const seen = new Set<string>();
  let first: { rows: StepRow[]; order: string[] } | null = null;
  const graph = JSON.stringify(steps.map(({ id, after, when, confirm, profiles, onFail, maxRetries }) => (
    { id, after, when, confirm, profiles, onFail, maxRetries }
  )));
  const visit = (rows: StepRow[], order: string[]): void => {
    const key = stateKey(steps, rows);
    if (seen.has(key)) return;
    seen.add(key);
    const next = events(steps, rows, script);
    if (next.length === 0) {
      expect(decideNext(steps, rows), `stuck: ${graph} after ${order.join(' ')}`).toEqual([{ type: 'finish' }]);
      first ??= { rows, order };
      expect(shape(rows), `${graph}\nfirst: ${first.order.join(' ')}\nthen: ${order.join(' ')}`).toEqual(shape(first.rows));
      return;
    }
    for (const event of next) visit(event.next, [...order, event.name]);
  };
  visit(checked(steps, []), []);
  return first!.rows;
}

/** How often each step was asked (one per attempt and partner). */
function asked(rows: StepRow[]): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const r of rows) counts[r.stepId] = (counts[r.stepId] ?? 0) + 1;
  return counts;
}

describe('decideNext', () => {
  it('runs nothing that waits for a batch that took nothing in, and finishes', () => {
    const batch: SnapshotStep = { id: 'items', kind: 'threads', label: 'items', workflow: 'flow', writes: true, after: [], confirm: false, profiles: [] };
    const steps = [batch, step('review', ['items'], { confirm: true }), step('push', ['review'])];
    const done = (reason: string | null): StepRow[] => [row([], { stepId: 'items', attempt: 1, lane: 0, state: 'done', reason, causedBy: null })];

    expect(decideNext(steps, done('nothing_merged'))).toEqual([{ type: 'finish' }]);
    expect([...stepProgress(steps, done('nothing_merged')).values()].map(({ status }) => status)).toEqual(['complete', 'skipped', 'skipped']);
    expect(decideNext(steps, done(null))).toMatchObject([{ type: 'start', stepId: 'review' }]);
  });

  it('does not go on behind a batch that took nothing in, though another step it waits for is done', () => {
    const batch: SnapshotStep = { id: 'items', kind: 'threads', label: 'items', workflow: 'flow', writes: true, after: ['plan'], confirm: false, profiles: [] };
    const steps = [step('plan'), batch, step('review', ['plan', 'items']), step('push', ['review']), step('note', ['plan'])];
    const rows = [row([], { stepId: 'plan', attempt: 1, lane: 0, state: 'done', reason: null, causedBy: null })];
    rows.push(row(rows, { stepId: 'items', attempt: 1, lane: 0, state: 'done', reason: 'nothing_merged', causedBy: null }));

    // What does not wait for the batch goes on as it would.
    expect(decideNext(steps, rows)).toMatchObject([{ type: 'start', stepId: 'note' }]);
    expect([...stepProgress(steps, rows).values()].map(({ status }) => status)).toEqual(['complete', 'complete', 'skipped', 'skipped', 'ready']);
  });

  it('starts the first steps only, then what follows them', () => {
    const steps = [step('a'), step('b', ['a'])];
    expect(decideNext(steps, [])).toEqual([{ type: 'start', stepId: 'a', attempt: 1, profiles: ['p1'], causes: [] }]);
    expect(asked(everyOrder(steps))).toEqual({ a: 1, b: 1 });
  });

  it('starts branches together and joins them once', () => {
    const steps = [step('a'), step('b', ['a']), step('c', ['a']), step('d', ['b', 'c'])];
    expect(asked(everyOrder(steps))).toEqual({ a: 1, b: 1, c: 1, d: 1 });
  });

  it('waits for both failed branches before rewinding the merged graph, in every completion order', () => {
    const steps = [
      step('a'),
      step('b', ['a'], { onFail: 'a', maxRetries: 1 }),
      step('c', ['a'], { onFail: 'a', maxRetries: 1 }),
      step('d', ['b', 'c']),
    ];
    expect(asked(everyOrder(steps, scripted({ 'b#1': 'fail', 'c#1': 'fail' })))).toEqual({ a: 2, b: 2, c: 2, d: 1 });
  });

  it('settles B confirmation before rewinding for C failure, in every completion order', () => {
    const steps = [
      step('a'),
      step('b', ['a'], { confirm: true }),
      step('c', ['a'], { onFail: 'a', maxRetries: 1 }),
      step('d', ['b', 'c']),
    ];
    expect(asked(everyOrder(steps, scripted({ 'c#1': 'fail' })))).toEqual({ a: 2, b: 2, c: 2, d: 1 });
  });

  it('asks every partner of a step and goes on once all have returned', () => {
    const steps = [step('a', [], { profiles: ['p1', 'p2', 'p3'] }), step('b', ['a'])];
    expect(decideNext(steps, [])).toEqual([{ type: 'start', stepId: 'a', attempt: 1, profiles: ['p1', 'p2', 'p3'], causes: [] }]);
    expect(asked(everyOrder(steps))).toEqual({ a: 3, b: 1 });
  });

  it('goes back to the step just before, and counts the failing step', () => {
    const steps = [step('a'), step('b', ['a'], { onFail: 'a', maxRetries: 2 })];
    expect(asked(everyOrder(steps, scripted({ 'b#1': 'fail' })))).toEqual({ a: 2, b: 2 });
  });

  it('goes back two steps', () => {
    const steps = [step('a'), step('b', ['a']), step('c', ['b'], { onFail: 'a', maxRetries: 1 })];
    expect(asked(everyOrder(steps, scripted({ 'c#1': 'fail' })))).toEqual({ a: 2, b: 2, c: 2 });
  });

  it('goes back into the middle of a branch and leaves the other branch alone', () => {
    const steps = [
      step('a'), step('b', ['a']), step('c', ['b'], { onFail: 'b', maxRetries: 1 }), step('d', ['a']), step('e', ['c', 'd']),
    ];
    expect(asked(everyOrder(steps, scripted({ 'c#1': 'fail' })))).toEqual({ a: 1, b: 2, c: 2, d: 1, e: 1 });
  });

  it('runs a join fed from outside the part gone back over the same number of times in every order', () => {
    const steps = [
      step('t'), step('s', ['t'], { onFail: 't', maxRetries: 1 }), step('u'), step('w', ['u']), step('j', ['t', 'w']),
    ];
    expect(asked(everyOrder(steps, scripted({ 's#1': 'fail' })))).toEqual({ t: 2, s: 2, u: 1, w: 1, j: 2 });
  });

  it('goes back once over targets whose parts overlap', () => {
    const steps = [
      step('a'), step('s', ['a'], { onFail: 'a', maxRetries: 1 }), step('b'), step('r', ['b'], { onFail: 'b', maxRetries: 1 }),
      step('j', ['a', 'b']),
    ];
    expect(asked(everyOrder(steps, scripted({ 's#1': 'fail', 'r#1': 'fail' })))).toEqual({ a: 2, s: 2, b: 2, r: 2, j: 2 });
  });

  it('makes new rows for the earlier of two targets only, and names both failures', () => {
    const steps = [
      step('a'), step('b', ['a']), step('c', ['b'], { onFail: 'a', maxRetries: 1 }), step('d', ['b'], { onFail: 'b', maxRetries: 1 }),
    ];
    const rows = [
      { stepId: 'a', state: 'done' as const }, { stepId: 'b', state: 'done' as const },
      { stepId: 'c', state: 'failed' as const }, { stepId: 'd', state: 'failed' as const },
    ].reduce<StepRow[]>((all, data) => [...all, row(all, { ...data, attempt: 1, lane: 0, reason: null, causedBy: null })], []);
    expect(decideNext(steps, rows)).toEqual([{ type: 'start', stepId: 'a', attempt: 2, profiles: ['p1'], causes: [3, 4] }]);
    expect(asked(everyOrder(steps, scripted({ 'c#1': 'fail', 'd#1': 'fail' })))).toEqual({ a: 2, b: 2, c: 2, d: 2 });
  });

  it('waits for a person once the retries are used up, without failing the run', () => {
    const steps = [step('a'), step('b', ['a'], { onFail: 'a', maxRetries: 2 }), step('c', ['b'])];
    const rows = everyOrder(steps, scripted({ b: 'fail' }));
    expect(asked(rows)).toEqual({ a: 3, b: 3, c: 1 });
    expect(rows.filter((r) => r.stepId === 'b').map((r) => [r.state, r.reason])).toEqual([
      ['failed', 'fail'], ['failed', 'fail'], ['done', 'max_retries: fail'],
    ]);
  });

  it('confirms every reason of a step together once no retry is left', () => {
    const steps = [step('a', [], { profiles: ['p1', 'p2'] })];
    const rows = everyOrder(steps, scripted({ 'a#1.0': 'fail', 'a#1.1': 'no_report' }));
    expect(rows.map((r) => r.reason)).toEqual(['max_retries: fail', 'no_report']);
  });

  it('has no retry for a failure without on_fail', () => {
    const steps = [step('a', [], { profiles: ['p1', 'p2'], confirm: true })];
    const rows = everyOrder(steps, scripted({ 'a#1.1': 'fail' }));
    expect(rows.map((r) => [r.state, r.reason])).toEqual([['done', null], ['done', 'max_retries: fail']]);
  });

  it('asks a person after a confirm step, and again for a step sent back', () => {
    const steps = [step('a', [], { confirm: true }), step('b', ['a'])];
    expect(asked(everyOrder(steps, scripted({}, ['a#1'])))).toEqual({ a: 2, b: 1 });
  });

  it('holds a kind it does not know for a person', () => {
    const steps = [unknownKind('a')];
    expect(decideNext(steps, [])).toEqual([{ type: 'hold', stepId: 'a', attempt: 1, reason: 'unknown_step_kind', causes: [] }]);
  });

  it('ends alike in every order on many small graphs', () => {
    const SEED = 607;
    let state = SEED;
    const random = (below: number): number => {
      state = (state * 48271) % 2147483647;
      return state % below;
    };
    for (let graph = 0; graph < 400; graph++) {
      const steps: SnapshotStep[] = [];
      const ancestors: string[][] = [];
      const size = 2 + random(4);
      for (let i = 0; i < size; i++) {
        const after = steps.filter(() => random(2) === 0).map((s) => s.id);
        const reached = [...new Set(after.flatMap((id) => [id, ...ancestors[Number(id)]]))];
        ancestors.push(reached);
        const goesBack = reached.length > 0 && random(2) === 0;
        steps.push(step(String(i), after, {
          confirm: random(4) === 0,
          profiles: random(4) === 0 ? ['p1', 'p2'] : ['p1'],
          ...(random(8) === 0 && { kind: 'mystery' as 'agent' }),
          // No maxRetries with onFail is a limit of 0.
          ...(goesBack && { onFail: reached[random(reached.length)], maxRetries: [undefined, 1, 2][random(3)] }),
        }));
      }
      const outcomes: Record<string, 'fail' | 'no_report'> = {};
      const rejected: string[] = [];
      for (let i = 0; i < size; i++) {
        if (random(3) === 0) outcomes[`${i}#1.0`] = random(4) === 0 ? 'no_report' : 'fail';
        if (random(6) === 0) outcomes[`${i}#2`] = 'fail';
        if (random(8) === 0) rejected.push(`${i}#1`);
      }
      everyOrder(steps, scripted(outcomes, rejected));
    }
  }, 10_000);

  const sizes = ['small', 'large'];
  const small = { when: { size: 'small' } };
  const large = { when: { size: 'large' } };

  it('runs the branch of the answer only and joins it', () => {
    const steps = [evaluate('size', sizes), step('s', ['size'], small), step('l', ['size'], large), step('end', ['s', 'l'])];
    expect(asked(everyOrder(steps))).toEqual({ size: 1, s: 1, end: 1 });
    expect(asked(everyOrder(steps, scripted({}, [], { size: 1 })))).toEqual({ size: 1, l: 1, end: 1 });
  });

  it('follows an evaluation inside a branch, and skips it with the branch', () => {
    const steps = [
      evaluate('size', sizes), evaluate('kind', ['x', 'y'], ['size'], large), step('x', ['kind'], { when: { kind: 'x' } }),
      step('y', ['kind'], { when: { kind: 'y' } }), step('end', ['size', 'x', 'y']),
    ];
    expect(asked(everyOrder(steps))).toEqual({ size: 1, end: 1 });
    expect(asked(everyOrder(steps, scripted({}, [], { size: 1, kind: 1 })))).toEqual({ size: 1, kind: 1, y: 1, end: 1 });
  });

  it('ends the run when every step behind an answer is skipped', () => {
    const steps = [evaluate('size', sizes), step('l', ['size'], large), step('after', ['l'])];
    expect(asked(everyOrder(steps))).toEqual({ size: 1 });
  });

  it('skips a step whose evaluation was skipped', () => {
    const steps = [
      evaluate('size', sizes), evaluate('kind', ['x', 'y'], ['size'], large), step('other'),
      step('x', ['kind', 'other'], { when: { kind: 'x' } }),
    ];
    expect(asked(everyOrder(steps))).toEqual({ size: 1, other: 1 });
  });

  it('follows the new answer after a way back, and joins again also with a side that is not behind the evaluation', () => {
    const steps = [
      step('t'), evaluate('size', sizes, ['t']), step('l', ['size'], large), step('other'), step('j', ['l', 'other']),
      step('check', ['j'], { onFail: 't', maxRetries: 1 }),
    ];
    const answers = { 'size#1': 1, 'size#2': 0 };
    const rows = everyOrder(steps, scripted({ 'check#1': 'fail' }, [], answers));
    expect(asked(rows)).toEqual({ t: 2, size: 2, l: 1, other: 1, j: 2, check: 2 });
    expect(stepProgress(steps, rows).get('l')).toMatchObject({ status: 'skipped', rows: [], attempt: 1 });
  });

  it('takes the answer a person gives to an evaluation without one', () => {
    const steps = [evaluate('size', sizes), step('l', ['size'], large)];
    expect(asked(everyOrder(steps, scripted({ 'size#1': 'no_report' }, [], { size: 1 })))).toEqual({ size: 1, l: 1 });
  });

  it('ends alike in every order on many small graphs with answers', () => {
    let state = 648;
    const random = (below: number): number => {
      state = (state * 48271) % 2147483647;
      return state % below;
    };
    for (let graph = 0; graph < 200; graph++) {
      const steps: SnapshotStep[] = [];
      const ancestors: string[][] = [];
      const size = 3 + random(3);
      for (let i = 0; i < size; i++) {
        const after = steps.filter(() => random(2) === 0).map((s) => s.id);
        const reached = [...new Set(after.flatMap((id) => [id, ...ancestors[Number(id)]]))];
        ancestors.push(reached);
        const asks = after.filter((id) => steps[Number(id)].kind === 'evaluate' && random(2) === 0);
        const when = asks.length > 0 ? { when: Object.fromEntries(asks.map((id) => [id, sizes[random(2)]])) } : {};
        // Only a way back to a step without a condition of its own, or before it: what a definition allows.
        const targets = reached.filter((id) => steps[Number(id)].after.length === 0);
        const goesBack = targets.length > 0 && random(3) === 0;
        const more = {
          ...when,
          confirm: random(5) === 0,
          ...(goesBack && { onFail: targets[random(targets.length)], maxRetries: 1 }),
        };
        steps.push(random(2) === 0 ? evaluate(String(i), sizes, after, more) : step(String(i), after, more));
      }
      const outcomes: Record<string, 'fail' | 'no_report'> = {};
      const answers: Record<string, number> = {};
      for (let i = 0; i < size; i++) {
        if (random(3) === 0) outcomes[`${i}#1.0`] = random(4) === 0 ? 'no_report' : 'fail';
        answers[`${i}#1`] = random(2);
        answers[`${i}#2`] = random(2);
      }
      everyOrder(steps, scripted(outcomes, [], answers));
    }
  }, 30_000);
});

describe('a reason whose writer an earlier version did not keep', () => {
  it('stays of unknown writer when the hub says something before it, and reads the same', () => {
    const parts = prefixed('max_retries', reasonPartsOf('something was said', null));
    expect(parts).toEqual([{ hub: 'max_retries', agent: null, unknown: 'something was said' }]);
    expect(reasonPartsOf(renderReason(parts), JSON.stringify(parts))).toEqual(parts);
    expect(renderReason(parts)).toBe('max_retries: something was said');
  });
});
