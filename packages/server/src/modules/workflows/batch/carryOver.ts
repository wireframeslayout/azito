// Whether what a batch did of a sub-thread before is taken over, done again, or left to the person. The one place that
// says it: the preview and the look right before a start both come here. No side effects.

/** What a person says of a sub-thread that was in a batch before, or has a worktree of an earlier run. */
export type PreviousChoice = 'continue' | 'carry' | 'redo';
const PREVIOUS_CHOICES: readonly PreviousChoice[] = ['carry', 'redo', 'continue'];

/**
 * `carry`: not run again. `merge`: only taken into the parent's branch again. `continue`: run in the worktree it has.
 * `new`: run in a new worktree. `choose`: a person has to say.
 */
export type ResumeVerdict = 'carry' | 'merge' | 'continue' | 'new' | 'choose';

export type ResumeChange = 'fingerprint' | 'ran_since' | 'committed_since' | 'merge_missing';

export type ResumeRefusal = 'item_choice_required' | 'item_previous_worktree' | 'item_choice_invalid';

/** The sub-thread's item of the batch before. */
export interface PreviousWork {
  done: boolean;
  /** What it was to be carried out with is what it would be now. */
  sameFingerprint: boolean;
  /** The sub-thread has had a run since the one the batch made. */
  ranSince: boolean;
  /** Its branch has commits that what was taken in does not have. */
  committedSince: boolean;
  /** The commit it was taken in with is in the parent's branch. */
  mergedIn: boolean;
  /** Its worktree holds the work of that run and nothing uncommitted, so it can be merged as it is. */
  mergeOnly: boolean;
}

export interface CarryFacts {
  /** Null for a sub-thread that was not in the batch before. */
  before: PreviousWork | null;
  /** A worktree of the sub-thread is there to go on in. */
  worktree: boolean;
  choice: PreviousChoice | undefined;
}

export interface CarryDecision {
  verdict: ResumeVerdict;
  changed: ResumeChange[];
  refused: ResumeRefusal | null;
}

const decided = (verdict: ResumeVerdict, changed: ResumeChange[] = []): CarryDecision => ({ verdict, changed, refused: null });
const refusedAs = (verdict: ResumeVerdict, refused: ResumeRefusal, changed: ResumeChange[] = []): CarryDecision => (
  { verdict, changed, refused }
);

export function carryOver({ before, worktree, choice }: CarryFacts): CarryDecision {
  if (!before) {
    // A worktree of a run of its own is neither gone on in nor removed without the person saying so.
    if (worktree) {
      if (choice === 'continue') return decided('continue');
      return refusedAs('choose', choice === undefined ? 'item_previous_worktree' : 'item_choice_invalid');
    }
    return choice === undefined ? decided('new') : refusedAs('new', 'item_choice_invalid');
  }
  const again: ResumeVerdict = worktree ? 'continue' : 'new';
  if (!before.done) {
    return choice === undefined || choice === 'continue' ? decided(again) : refusedAs(again, 'item_choice_invalid');
  }
  const changed: ResumeChange[] = [];
  if (!before.sameFingerprint) changed.push('fingerprint');
  if (before.ranSince) changed.push('ran_since');
  if (before.committedSince) changed.push('committed_since');
  if (!before.mergedIn) changed.push('merge_missing');
  if (choice === 'continue') return refusedAs('choose', 'item_choice_invalid', changed);
  if (!before.mergedIn) {
    if (choice === 'carry') return refusedAs(again, 'item_choice_invalid', changed);
    const asItIs = choice === undefined && worktree && before.mergeOnly && before.sameFingerprint && !before.ranSince
      && !before.committedSince;
    return decided(asItIs ? 'merge' : again, changed);
  }
  if (choice === 'redo') return decided(again, changed);
  // What it did since is not left behind without a word.
  if ((before.ranSince || before.committedSince) && choice === undefined) return refusedAs('choose', 'item_choice_required', changed);
  return decided('carry', changed);
}

/**
 * What there is to say of the sub-thread: the choices `carryOver` does not refuse and that make something else of it than
 * saying nothing does.
 */
export function choicesOf(facts: Omit<CarryFacts, 'choice'>): PreviousChoice[] {
  const unsaid = carryOver({ ...facts, choice: undefined });
  return PREVIOUS_CHOICES.filter((choice) => {
    const said = carryOver({ ...facts, choice });
    return said.refused === null && (unsaid.refused !== null || said.verdict !== unsaid.verdict);
  });
}
