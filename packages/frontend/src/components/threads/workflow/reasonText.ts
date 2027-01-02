import { BATCH_REASON_CODES, BATCH_STEP_REASONS } from '@azito/shared';

/** The words the hub itself writes into why a step failed or waits; what else is there was written by a person or an agent. */
const WORDS: ReadonlySet<string> = new Set([
  'stopped_by_user', 'no_report', 'error', 'start_failed', 'resume_failed', 'answer_failed', 'recovery_failed', 'ask_again_failed',
  'cancel_failed', 'leftovers_not_stopped', 'max_retries', 'snapshot_mismatch', 'invalid_choice', 'unknown_step_kind',
  'conversation_gone', 'conversation_archived', 'conversation_in_terminal', 'message_lost', 'branch_changed', 'worktree_missing',
  'worktree_moved', 'worktree_not_taken', 'no_base_branch', 'no_working_directory', 'server_unsupported', 'new_conversation',
  'stop_timeout', 'also_caused_by', 'in_terminal', 'no_question', 'waiting_for_place',
  // How a turn of a step's conversation ended, or what came of the step after it was no longer waited for.
  'failed', 'interrupted', 'broken', 'done', 'question',
  // The hub's check of a push step.
  'read_only_changed', 'push_uncommitted', 'push_only_new_files', 'push_not_pushed', 'push_no_pr', 'push_no_changes', 'push_unverifiable', 'push_tell_failed',
  'origin_unreadable', 'pr_unreachable', 'pr_lookup_refused', 'pr_create_refused', 'pr_base_missing', 'repository_changed', 'git_failed', 'check_failed', 'pushed_elsewhere', 'pr_create_invalid', 'pr_url_missing',
  ...BATCH_STEP_REASONS,
]);

/** The words of an item of a batch, and of its step: their own sentences, as `branch_changed` there may be a sub-thread's. */
const BATCH_WORDS: ReadonlySet<string> = new Set(BATCH_REASON_CODES);

/** After these words come names of files, whatever they look like: none of it is read as words. */
export const NAMING_FILES: ReadonlySet<string> = new Set([
  'parent_uncommitted', 'sub_uncommitted', 'would_overwrite', 'merge_leftovers', 'fix_blocked_by_untracked',
]);

const LEADING = /^([a-z]+(?:_[a-z]+)*)(?::\s*|$)/;

export interface Reason {
  /** To be said in the screen's own words. */
  words: string[];
  /** To be quoted as it is; empty for none. */
  quoted: string;
  /** The number a word is said with, by word. */
  numbers?: Record<string, string>;
}

/** Words of the hub's that are followed by a number of their own, not by something quoted. */
const COUNTED: ReadonlySet<string> = new Set(['push_uncommitted', 'push_only_new_files', 'pr_lookup_refused', 'pr_create_refused', 'pr_create_invalid']);

/** Words of the hub's that are followed by a branch name, which their sentence holds. */
const NAMED: ReadonlySet<string> = new Set(['pr_base_missing']);

/** Takes a reason apart: its parts are joined with `; `, and each may start with words of the hub's. */
export function readReason(reason: string, vocabulary: ReadonlySet<string> = WORDS): Reason {
  const words: string[] = [];
  const numbers: Record<string, string> = {};
  const quoted = reason.split('; ').flatMap((part) => {
    let rest = part;
    for (let found = LEADING.exec(rest); found && vocabulary.has(found[1]) && !NAMING_FILES.has(words.at(-1) ?? ''); found = LEADING.exec(rest)) {
      words.push(found[1]);
      rest = rest.slice(found[0].length);
    }
    const last = words.at(-1);
    if (last !== undefined && ((COUNTED.has(last) && /^\d+$/.test(rest)) || (NAMED.has(last) && rest !== ''))) {
      numbers[last] = rest;
      return [];
    }
    return rest === '' ? [] : [rest];
  });
  return { words, quoted: quoted.join('; '), ...(Object.keys(numbers).length > 0 && { numbers }) };
}

export interface BatchReasonText extends Reason {
  /** The word that says what there is to do; null for a reason this version does not know. */
  main: string | null;
}

export function readBatchReason(reason: string): BatchReasonText {
  const read = readReason(reason, BATCH_WORDS);
  const [first, second] = read.words;
  // After `merge_check` comes why the merge was not made, which is what there is something to do about.
  const said = first === 'merge_check' && second !== undefined ? second : first ?? null;
  // A file in the way of the fix is what there is something to do about, also where the fix's run failed over it.
  const main = read.words.includes('fix_blocked_by_untracked') ? 'fix_blocked_by_untracked' : said;
  return { ...read, main };
}
