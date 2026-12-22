import { classifyScreen, splitPromptBox } from '@azito/shared';

/** The picker's key hint is the last thing it draws; only the last few lines are read so a picker left in the scrollback does not count. */
const HINT_LOOKBACK_LINES = 3;

/** A narrow pane can break the hint over more lines; once a piece of it is in the last lines, the search reaches up this far. */
const WRAPPED_HINT_LOOKBACK_LINES = 8;

/** The last lines read for a permission prompt (its question and options sit above its own footer). */
const PERMISSION_LOOKBACK_LINES = 12;

/** The agent's permission prompt: `Do you want to proceed?` / `requires approval` / a Yes + No option list. Its digits answer something else. */
const PERMISSION_RE = /do you want to proceed\?|requires approval|(?:❯|1\.)\s*yes.*2\.\s*no/;

/** An option row of the picker: `❯ 1. label` for the one under the cursor, `  2. label` for the others. */
const OPTION_ROW_RE = /^\s*(?:❯\s*)?\d+\.\s/;

/** Any piece of the picker's key hint. A screen that shows one without the whole hint may be the picker with its footer cut or wrapped. */
const HINT_FRAGMENT_RE = /enter to select|to navigate|to cancel|↑\/↓/;

/**
 * What a screen says about the AskUserQuestion picker. `picker`: it is showing. `not_picker`: something else is certainly showing
 * (the agent's idle or working screen, a permission prompt) or the picker has scrolled away. `unknown`: neither can be told, for
 * example a footer that was shortened or cut off; the caller must not act as if the picker were gone.
 */
export type PickerVerdict = 'picker' | 'not_picker' | 'unknown';

function stripAnsi(output: string): string {
  return output.replace(/\x1B\[[0-9;]*[a-zA-Z]/g, '');
}

/** Lines joined as one text with whitespace runs (and so a wrap point) folded to a single space, lower-cased: the footer reads the same wrapped or not. */
function flatten(lines: string[]): string {
  return lines.join(' ').replace(/\s+/g, ' ').toLowerCase();
}

/** `Enter to select · ↑/↓ to navigate · Esc to cancel`, in full. */
function hasFullHint(text: string): boolean {
  return text.includes('enter to select') && text.includes('esc to cancel');
}

/** `Enter to select · ↑/↓ to navigate · Esc to cancel` in full, and nothing after it: the picker draws it as the last thing on the screen. */
function endsWithFullHint(text: string): boolean {
  return hasFullHint(text) && text.endsWith('esc to cancel');
}

/**
 * Whether a Claude Code pane shows an AskUserQuestion picker right now, read from `capture-pane` text. The answer route types a
 * digit into the pane, so it must be sure there is a picker to take it: after the agent dies without a Stop hook the pane is a shell
 * (or anything else) and the digit would be typed into that.
 *
 * The picker's key hint `Enter to select · ↑/↓ to navigate · Esc to cancel` is the last thing on the screen (fixtures
 * `claude-2.1.263/blocked-ask-*`), so it counts only as the end of the screen: a hint with a shell prompt under it is a picker left
 * behind. It is read after folding line wraps, because a narrow pane can break it between words; the shared `blocked_form` rule is not
 * used for that reason (it searches the unfolded text). The whole hint decides before any option list does: a picker whose options are
 * Yes and No is still a picker, and only a screen without the hint is judged by its options as a permission prompt (whose digits
 * answer something else). Only a screen that positively shows something else is `not_picker`; a hint that is partly there or cannot
 * be read is `unknown`.
 */
export function classifyQuestionScreen(output: string): PickerVerdict {
  const lines = stripAnsi(output).split('\n').map((line) => line.replace(/\s+$/, ''));
  const filled = lines.filter((line) => line.trim() !== '');
  const tail = flatten(filled.slice(-HINT_LOOKBACK_LINES));
  const wrappedTail = flatten(filled.slice(-WRAPPED_HINT_LOOKBACK_LINES));

  const hasOptionRow = lines.some((line) => OPTION_ROW_RE.test(line));
  const pickerVerdict = (): PickerVerdict => (hasOptionRow ? 'picker' : 'unknown');

  if (tail.includes('showing detailed transcript')) return 'unknown';
  if (tail.includes('do you want to proceed')) return 'not_picker';
  if (hasFullHint(tail)) return endsWithFullHint(tail) ? pickerVerdict() : 'not_picker';
  if (HINT_FRAGMENT_RE.test(tail) && hasFullHint(wrappedTail)) return endsWithFullHint(wrappedTail) ? pickerVerdict() : 'not_picker';
  const permissionPrompt = PERMISSION_RE.test(flatten(filled.slice(-PERMISSION_LOOKBACK_LINES)));
  if (HINT_FRAGMENT_RE.test(tail)) return permissionPrompt && !tail.includes('enter to select') ? 'not_picker' : 'unknown';
  if (permissionPrompt) return 'not_picker';
  if (hasFullHint(flatten(filled.slice(0, -HINT_LOOKBACK_LINES)))) return 'not_picker';
  const state = classifyScreen('claude', splitPromptBox(lines));
  return state === 'idle' || state === 'working' ? 'not_picker' : 'unknown';
}
