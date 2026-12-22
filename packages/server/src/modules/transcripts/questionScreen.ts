import { classifyScreen, splitPromptBox } from '@azito/shared';
import type { InteractionContent } from '../notifications/interactionContent';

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
  const lines = stripAnsi(output).split('\n').map((line) => line.replace(/\s+$/, ''));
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

/** How much of the question's text (letters and digits only) has to show on the screen. The whole text is not asked for: a long question can be cut or re-flowed. */
const QUESTION_PREFIX_CHARS = 20;

/** A rule the picker draws above itself and above its last rows; the lines after the second one from the bottom are the picker. */
const RULE_LINE_RE = /^\s*─{10,}\s*$/;

/** The picker's own lines when two rules are found (a picker left in the scrollback above is not read), otherwise the last lines. */
const FALLBACK_PICKER_LINES = 40;

/** Letters and digits only, lower-cased: line wraps (also inside a Japanese sentence), markdown marks, quotes, box characters and ellipses do not matter. */
function lettersAndDigits(text: string): string {
  return text.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
}

function pickerRegion(lines: string[]): string[] {
  const rules = lines.flatMap((line, index) => (RULE_LINE_RE.test(line) ? [index] : []));
  return rules.length >= 2 ? lines.slice(rules[rules.length - 2]) : lines.slice(-FALLBACK_PICKER_LINES);
}

/**
 * Whether the picker on `screen` shows the question `content` describes (its first question, the one the picker opens on): the start of
 * the question's text and every option's label are on the screen, compared as letters and digits so a wrap, a mark or a cut-off tail
 * does not matter. Only the picker's own lines are read. A question or a label with no letters or digits cannot be told by, so it does
 * not match. The caller has already judged the screen a picker (`classifyQuestionScreen`); this says which one, so a number is never
 * sent to another question's picker.
 */
export function screenShowsQuestion(screen: string, content: InteractionContent): boolean {
  const [question] = content.questions;
  if (!question) return false;
  const lines = stripAnsi(screen).split('\n').map((line) => line.replace(/\s+$/, ''));
  const shown = lettersAndDigits(pickerRegion(lines).join('\n'));
  const prefix = [...lettersAndDigits(question.question)].slice(0, QUESTION_PREFIX_CHARS).join('');
  if (prefix === '' || !shown.includes(prefix)) return false;
  return question.options.every((option) => {
    const label = lettersAndDigits(option.label);
    return label !== '' && shown.includes(label);
  });
}
