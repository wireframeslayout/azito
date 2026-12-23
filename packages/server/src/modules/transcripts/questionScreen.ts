import { classifyScreen, splitPromptBox } from '@azito/shared';
import { findAskPanel } from './askPanel';

/** The picker's key hint is the last thing it draws; only the last few lines are read so a picker left in the scrollback does not count. */
const HINT_LOOKBACK_LINES = 3;

/** A narrow pane can break the hint over more lines; once a piece of it is in the last lines, the search reaches up this far. */
const WRAPPED_HINT_LOOKBACK_LINES = 8;

/** How many lines under the key hint are looked at (a status line, a shell prompt and a command); more than that is output that scrolled the picker away. */
const MAX_LINES_AFTER_HINT = 7;

/** A line that is certainly a shell's prompt (a cmd / PowerShell prompt, `user@host:path$`, a bare `$` / `#` / `%`), with or without a command typed after it. */
const SHELL_PROMPT_RE = /^(?:PS )?[A-Za-z]:\\[^>]*>|^[\w.-]+@[\w.-]+[: ]\S*[$#%](?:\s|$)|^[$#%]$/;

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

export function stripAnsi(output: string): string {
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

/** `Enter to select · ↑/↓ to navigate · Esc to cancel` in full, ending the text. */
function endsWithFullHint(text: string): boolean {
  return hasFullHint(text) && text.endsWith('esc to cancel');
}

/**
 * The non-blank lines under the picker's key hint (empty when the hint ends the screen, as the picker draws it), or null when the screen's
 * last lines do not end with the whole hint at any such distance. The hint is read after folding line wraps.
 */
function linesAfterHint(filled: string[]): string[] | null {
  for (let after = 0; after <= MAX_LINES_AFTER_HINT && after < filled.length; after += 1) {
    const upToHint = filled.slice(0, filled.length - after);
    if (endsWithFullHint(flatten(upToHint.slice(-WRAPPED_HINT_LOOKBACK_LINES)))) return filled.slice(filled.length - after);
  }
  return null;
}

/**
 * What the lines under the key hint say. A shell prompt means the agent is gone and the picker is left behind (`not_picker`). Anything else
 * may be a footer Claude Code draws under the picker (a configured status line) and cannot be told from output that scrolled the picker
 * away, so it is `unknown`: the caller keeps the question and sends nothing, rather than closing a question that is still open.
 */
function verdictForLinesAfterHint(lines: string[]): PickerVerdict {
  return lines.some((line) => SHELL_PROMPT_RE.test(line.trim())) ? 'not_picker' : 'unknown';
}

/**
 * Whether a Claude Code pane shows an AskUserQuestion picker right now, read from `capture-pane` text. The answer route types a
 * digit into the pane, so it must be sure there is a picker to take it: after the agent dies without a Stop hook the pane is a shell
 * (or anything else) and the digit would be typed into that.
 *
 * The picker's key hint `Enter to select · ↑/↓ to navigate · Esc to cancel` is the last thing on the screen (fixtures
 * `claude-2.1.263/blocked-ask-*`), so a hint that ends the screen is the picker. A hint with a shell prompt under it is a picker left
 * behind (`not_picker`); a hint with some other line under it (Claude Code can draw a configured status line there; no sample or
 * reading of the 2.1.332 bundle settled whether it does while the picker is up) is `unknown`. It is read after folding line wraps, because a narrow pane can break it between words; the shared `blocked_form` rule is not
 * used for that reason (it searches the unfolded text). The whole hint decides before any option list does: a picker whose options are
 * Yes and No is still a picker, and only a screen without the hint is judged by its options as a permission prompt (whose digits
 * answer something else). Only a screen that positively shows something else is `not_picker`; a hint that is partly there or cannot
 * be read is `unknown`.
 */
export function classifyQuestionScreen(output: string): PickerVerdict {
  const plain = stripAnsi(output);
  // Claude Code 2.1.355 and later: the panel's own frame tells it from every other prompt, whatever keys its hint lists.
  if (findAskPanel(plain)) return 'picker';
  const lines = plain.split('\n').map((line) => line.replace(/\s+$/, ''));
  const filled = lines.filter((line) => line.trim() !== '');
  const tail = flatten(filled.slice(-HINT_LOOKBACK_LINES));

  const hasOptionRow = lines.some((line) => OPTION_ROW_RE.test(line));
  const pickerVerdict = (): PickerVerdict => (hasOptionRow ? 'picker' : 'unknown');

  if (tail.includes('showing detailed transcript')) return 'unknown';
  if (tail.includes('do you want to proceed')) return 'not_picker';
  const afterHint = linesAfterHint(filled);
  if (afterHint) return afterHint.length === 0 ? pickerVerdict() : verdictForLinesAfterHint(afterHint);
  const permissionPrompt = PERMISSION_RE.test(flatten(filled.slice(-PERMISSION_LOOKBACK_LINES)));
  if (HINT_FRAGMENT_RE.test(tail)) return permissionPrompt && !tail.includes('enter to select') ? 'not_picker' : 'unknown';
  if (permissionPrompt) return 'not_picker';
  if (hasFullHint(flatten(filled.slice(0, -HINT_LOOKBACK_LINES)))) return 'not_picker';
  const state = classifyScreen('claude', splitPromptBox(lines));
  return state === 'idle' || state === 'working' ? 'not_picker' : 'unknown';
}

/**
 * The screen split at the key hint that ends it: the lines above it (blank lines kept) and the hint's own lines, or null when the screen does not
 * end with the whole hint. The hint is the shortest run of the last non-blank lines that reads as the whole hint once wraps are folded, so
 * a picker's own text is never taken for part of it.
 */
export function splitAtKeyHint(output: string): { above: string[]; hint: string[] } | null {
  const lines = stripAnsi(output).split('\n').map((line) => line.replace(/\s+$/, ''));
  const filledIndexes = lines.flatMap((line, index) => (line.trim() === '' ? [] : [index]));
  for (let count = 1; count <= WRAPPED_HINT_LOOKBACK_LINES && count <= filledIndexes.length; count += 1) {
    const hintStart = filledIndexes[filledIndexes.length - count];
    const text = flatten(filledIndexes.slice(-count).map((index) => lines[index]));
    if (hasFullHint(text)) return endsWithFullHint(text) ? { above: lines.slice(0, hintStart), hint: lines.slice(hintStart, filledIndexes[filledIndexes.length - 1] + 1) } : null;
  }
  return null;
}

/**
 * Whether `lines` hold a whole key hint drawn as its own line(s): a run of consecutive non-blank lines that, once wraps are folded, starts with
 * `Enter to select` and ends with `Esc to cancel` (a narrow pane can break it over several lines). The words `Esc to cancel` inside some other
 * line (a question's own text) are not a hint.
 */
export function hasKeyHintLine(lines: string[]): boolean {
  const filled = lines.filter((line) => line.trim() !== '');
  return filled.some((_, start) => {
    for (let count = 1; count <= WRAPPED_HINT_LOOKBACK_LINES && start + count <= filled.length; count += 1) {
      if (KEY_HINT_LINE_RE.test(flatten(filled.slice(start, start + count)).trim())) return true;
    }
    return false;
  });
}

/**
 * The whole key hint and nothing else, once wraps are folded: `Enter to select · ↑/↓ to navigate · Esc to cancel` for one question,
 * `… · Tab/Arrow keys to navigate · …` for several (Claude Code 2.1.332). Text that merely starts with `Enter to select` and ends with
 * `Esc to cancel` (a question's own lines) is not a hint.
 */
const KEY_HINT_LINE_RE = /^enter to select · (?:↑\/↓|tab\/arrow keys) to navigate · esc to cancel$/;
