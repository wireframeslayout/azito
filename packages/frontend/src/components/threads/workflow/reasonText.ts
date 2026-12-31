/** The words the hub itself writes into why a step failed or waits; what else is there was written by a person or an agent. */
const WORDS: ReadonlySet<string> = new Set([
  'stopped_by_user', 'no_report', 'error', 'start_failed', 'resume_failed', 'answer_failed', 'recovery_failed', 'ask_again_failed',
  'cancel_failed', 'leftovers_not_stopped', 'max_retries', 'snapshot_mismatch', 'invalid_choice', 'unknown_step_kind',
  'conversation_gone', 'conversation_archived', 'conversation_in_terminal', 'message_lost', 'branch_changed', 'worktree_missing',
  'worktree_moved', 'worktree_not_taken', 'no_base_branch', 'no_working_directory', 'server_unsupported', 'new_conversation',
  'stop_timeout', 'also_caused_by', 'in_terminal', 'no_question', 'waiting_for_place',
  'waiting_to_stop',
]);

const LEADING = /^([a-z]+(?:_[a-z]+)*)(?::\s*|$)/;

export interface Reason {
  /** To be said in the screen's own words. */
  words: string[];
  /** To be quoted as it is; empty for none. */
  quoted: string;
}

/** Takes a reason apart: its parts are joined with `; `, and each may start with words of the hub's. */
export function readReason(reason: string): Reason {
  const words: string[] = [];
  const quoted = reason.split('; ').flatMap((part) => {
    let rest = part;
    for (let found = LEADING.exec(rest); found && WORDS.has(found[1]); found = LEADING.exec(rest)) {
      words.push(found[1]);
      rest = rest.slice(found[0].length);
    }
    return rest === '' ? [] : [rest];
  });
  return { words, quoted: quoted.join('; ') };
}
