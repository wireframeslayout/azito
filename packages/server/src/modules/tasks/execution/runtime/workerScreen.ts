/**
 * What a TUI worker's screen says about whether it can take a prompt (Issue #532). Pure functions over `capture-pane` text; the
 * runtime decides what to do with the answer. The texts are read from the shipped programs: Claude Code 2.0.50 / 2.1.310, codex
 * rust-v0.149.0 / rust-v0.164.0 (`tui/src/update_prompt.rs`, `onboarding/trust_directory.rs`, `bottom_pane/footer.rs`, `chatwidget.rs`).
 */
import { CLAUDE_RETRY_NOTICE, retryNoticeState } from './retryNotice';
import { hasAttributes, isInputDrawnDim } from './screenAttributes';

/** The agent whose screen is read. A generic worker has none. */
export type TuiAgentKind = 'claude' | 'codex';

/** A screen that waits for a person, named for the reason the task is stopped with. */
export type WorkerDialog = 'trust_dialog' | 'bypass_permissions_dialog' | 'codex_update_prompt' | 'codex_trust_prompt';

/** The agent a worker type runs; null for a generic worker (its screen is not read). */
export function tuiAgentKindOfWorkerType(workerType: string | null): TuiAgentKind | null {
  return workerType === 'claude' || workerType === 'codex' ? workerType : null;
}

function stripAnsi(output: string): string {
  return output.replace(/\x1B\[[0-9;]*[a-zA-Z]/g, '');
}

/** Lower-cased, box-drawing characters and runs of whitespace collapsed: the pane wraps a dialog's lines inside a frame. */
function flatten(output: string): string {
  return stripAnsi(output).toLowerCase().replace(/[─-╿]/g, ' ').replace(/\s+/g, ' ');
}

/**
 * What Claude Code shows only while it runs: the permission-mode status line (every launch carries --dangerously-skip-permissions, so it
 * is "bypass permissions on (shift+tab to cycle)", at the bottom of the screen at all times) and, while it works, "esc to interrupt".
 * Neither is on a dialog. Used for the position of a dialog against the live screen.
 */
const CLAUDE_STATUS_MARKERS = ['bypass permissions on', 'shift+tab to cycle', 'esc to interrupt'] as const;

/**
 * The "Bypass Permissions mode" confirmation `claude --dangerously-skip-permissions` shows until `skipDangerousModePermissionPrompt` is
 * set. Read from the shipped binary of 2.1.310 (`BypassPermissionsModeDialog`; the 2.0.50 `cli.js` has the same texts): the title is
 * "WARNING: Claude Code running in Bypass Permissions mode", the body ends "By proceeding, you accept all responsibility for actions taken
 * while running in Bypass Permissions mode.", the choices are "No, exit" / "Yes, I accept". The body also contains "bypass permissions",
 * which is why the ready check must exclude this screen.
 * The screen is the pane's last lines, which can also hold a conversation that quotes the whole dialog: it is the dialog only when the
 * title and both choices are there and nothing of the live screen (status line, working line) shows below them. Box-drawing characters
 * and whitespace are collapsed because the pane wraps the dialog's lines inside a frame.
 */
function bypassDialogAt(output: string): number {
  const text = flatten(output);
  const at = lastIndexOfChoiceSet(text, ['warning: claude code running in bypass permissions mode', 'yes, i accept', 'no, exit']);
  return at > lastIndexOfAny(text, CLAUDE_STATUS_MARKERS) ? at : -1;
}

/** Claude Code's folder trust screen ("Do you trust this folder?", choices "Yes, proceed" / "No, exit"), when nothing of the live screen is below it. */
function claudeTrustDialogAt(output: string): number {
  const text = flatten(output);
  const at = Math.max(text.lastIndexOf('trust this folder'), (text.includes('no,') && text.includes('exit') && text.includes('yes,') && text.includes('trust')) ? text.lastIndexOf('trust') : -1);
  return at > lastIndexOfAny(text, CLAUDE_STATUS_MARKERS) ? at : -1;
}

/**
 * The text codex shows only at its composer: the placeholder "Ask Codex to do anything" (`chatwidget.rs` PLACEHOLDER), the footer
 * ("? for shortcuts", "100% context left", `bottom_pane/footer.rs`) and the working line "esc to interrupt". None of these is on an
 * onboarding screen, and the composer is the bottom of the screen: whatever sits above it is the conversation.
 */
const CODEX_READY_MARKERS = ['ask codex to do anything', '? for shortcuts', 'context left', 'esc to interrupt'] as const;

function lastIndexOfAny(text: string, needles: readonly string[]): number {
  return Math.max(...needles.map((needle) => text.lastIndexOf(needle)));
}

/**
 * The last place in `text` where a whole choice set shows (every needle present), or -1. A conversation can quote a sentence of a dialog,
 * but only the dialog itself has its choices together.
 */
function lastIndexOfChoiceSet(text: string, needles: readonly string[]): number {
  return needles.every((needle) => text.includes(needle)) ? Math.max(...needles.map((needle) => text.lastIndexOf(needle))) : -1;
}

/**
 * codex's "Update available" screen (`update_prompt.rs`): "Update available · 0.149.1 → 0.164.0", the choices "Update now (runs `...`)" /
 * "Skip" / "Skip until next version". Its default choice is the first one, so an Enter typed over it runs the update command.
 */
const CODEX_UPDATE_CHOICES = ['update available', 'update now', 'skip until next version'] as const;

/**
 * codex's folder trust screen: rust-v0.149.0 asks "Do you trust the contents of this directory?" with "Yes, continue" / "No, quit";
 * rust-v0.164.0 says "Trust this folder? Codex can read, edit, and run files here ..." with "Trust and continue" / "Quit".
 * (Claude Code's own "trust this folder" screen does not mention Codex and has no "trust and continue".)
 */
const CODEX_TRUST_CHOICE_SETS = [
  ['trust the contents of this directory', 'yes, continue', 'no, quit'],
  ['trust this folder?', 'trust and continue', 'quit'],
] as const;

/**
 * The codex dialog on the screen right now. A dialog is a whole choice set, and it is the current screen only when nothing of the
 * composer (placeholder, footer) shows below it: a conversation that quotes "Update available ... Skip until next version" above a live
 * composer is not one, and a dialog under an old footer in the scrollback is.
 */
function detectCodexDialog(output: string): WorkerDialog | null {
  const text = flatten(output);
  const composerAt = lastIndexOfAny(text, CODEX_READY_MARKERS);
  const update = lastIndexOfChoiceSet(text, CODEX_UPDATE_CHOICES);
  const trust = Math.max(...CODEX_TRUST_CHOICE_SETS.map((set) => lastIndexOfChoiceSet(text, set)));
  if (update > composerAt && update >= trust) return 'codex_update_prompt';
  if (trust > composerAt) return 'codex_trust_prompt';
  return null;
}

/** The dialog `kind`'s screen shows, or null when it shows none this knows. */
export function detectWorkerDialog(kind: TuiAgentKind, output: string): WorkerDialog | null {
  if (kind === 'codex') return detectCodexDialog(output);
  if (bypassDialogAt(output) >= 0) return 'bypass_permissions_dialog';
  return claudeTrustDialogAt(output) >= 0 ? 'trust_dialog' : null;
}

function isClaudeReady(output: string): boolean {
  if (bypassDialogAt(output) >= 0 || claudeTrustDialogAt(output) >= 0) return false;
  const stripped = stripAnsi(output);
  const lower = stripped.toLowerCase();
  if (lower.includes('bypass permissions') || lower.includes('shift+tab to cycle') || lower.includes('esc to interrupt')) return true;
  return stripped.includes('/help') && /Claude/i.test(stripped);
}

function isCodexReady(output: string): boolean {
  if (detectCodexDialog(output) !== null) return false;
  return lastIndexOfAny(flatten(output), CODEX_READY_MARKERS) >= 0;
}

/**
 * The agent's input screen is up. A screen that shows the live status line (Claude) or composer (Codex) below any dialog-like text is
 * ready: the text above it is the conversation quoting a dialog. A dialog with nothing live below it is not.
 */
export function isWorkerScreenReady(kind: TuiAgentKind, output: string): boolean {
  return kind === 'claude' ? isClaudeReady(output) : isCodexReady(output);
}

/** The dialog that stops the worker taking a prompt: one of `kind`'s dialogs on a screen that is not ready. */
export function blockingWorkerDialog(kind: TuiAgentKind, output: string): WorkerDialog | null {
  return isWorkerScreenReady(kind, output) ? null : detectWorkerDialog(kind, output);
}

/**
 * What the worker's input box holds right now (Issue #532). `empty`: Claude's bare prompt or codex's placeholder. `filled`: text in the
 * input. `disabled`: codex shows "Input disabled". `unknown`: an unrecognised box or a Claude hint indistinguishable from a draft.
 */
export type InputBox =
  | { state: 'empty' }
  | { state: 'filled'; text: string }
  | { state: 'ambiguous'; text: string }
  | { state: 'disabled' }
  | { state: 'unknown' };

/** Number of lines requested for task readiness captures. */
export const SCREEN_CAPTURE_LINES = -50;

const UNKNOWN: InputBox = { state: 'unknown' };

function screenLines(output: string): string[] {
  const lines = stripAnsi(output).split('\n');
  if (output.endsWith('\n')) lines.pop();
  return lines.map((line) => line.replace(/\s+$/, ''));
}

const CLAUDE_QUEUED_HINT = 'Press up to';
/** The hints that say the input is not free, though nothing is typed in it. Compared without white space: a narrow pane wraps them. */
const CLAUDE_HELD_HINTS = [/^Pressupto/, /^Takingyourmessageback/, /^PressEntertoedittheselectedmessage/, /^Message@.+…$/];
/**
 * Below the input while the voice input listens or writes down what was said (what it heard so far is dim until then), or a notice that
 * can stand in the place of that mark. With their signs and in their own case: a branch or folder may be named after one of the words.
 */
const CLAUDE_VOICE = /(?:listening|Transcribing|processing|Pasting)…|[●⏺] REC\b|\bagain to (?:exit|detach|quit)\b/;

/** What Claude Code shows in an empty input: the `Try "..."` hint, and `Press up to edit queued messages` while a message waits for the turn to end. */
function isClaudePlaceholder(text: string): boolean {
  return text.startsWith('Try "') || text.startsWith(CLAUDE_QUEUED_HINT);
}

function boxOf(text: string, isEmpty: (text: string) => boolean): InputBox {
  const trimmed = text.trim();
  return trimmed === '' || isEmpty(trimmed) ? { state: 'empty' } : { state: 'filled', text: trimmed };
}

/** `frameTop` and `frameBottom` are the rows of the lines that close the input in; `text` is what stands between them. */
function claudeBoxOf(text: string, output: string, lines: string[], frameTop: number, frameBottom: number): InputBox {
  const trimmed = text.trim();
  const squashed = trimmed.replace(/\s+/g, '');
  if (CLAUDE_HELD_HINTS.some((hint) => hint.test(squashed))) return { state: 'ambiguous', text: trimmed };
  if (hasAttributes(output)) {
    const isDictating = lines.slice(frameBottom + 1).some((line) => CLAUDE_VOICE.test(line));
    if (!isDictating && isInputDrawnDim(output, frameTop, frameBottom)) return { state: 'empty' };
  } else if (trimmed === CLAUDE_RETRY_NOTICE && frameBottom - frameTop === 2) {
    const state = retryNoticeState(lines, frameTop);
    return state === 'empty' ? { state } : { state, text: trimmed };
  }
  return isClaudePlaceholder(trimmed) ? { state: 'ambiguous', text: trimmed } : boxOf(text, () => false);
}

const RULE_LINE = /^─{10,}$/;
/** A line made of rule characters and spaces: a rule, or one that is not a clean run of them (broken by the pane). */
const ROUGH_RULE = /^[─\s]*─[─\s]*$/;
/** The upper rule of a session with a name (Claude Code 2.1.317): `──── <name> ─`. The left run requires at least 10 ─ characters; the lower rule stays a clean run. */
const NAMED_RULE = /^─{10,}\s+\S(?:.*\S)?\s+─+$/;
const PROMPT_LINE = /^[❯>]/;

function isClaudeUpperRule(line: string): boolean {
  return RULE_LINE.test(line.trim()) || NAMED_RULE.test(line.trim());
}

/**
 * Whether a rule can be text of a draft whose prompt is further up. Going up from it, rules and indented lines (Claude indents a draft's
 * continuation) are passed over, and the first other line decides: a prompt right below a rule is an open input that holds this rule; anything
 * else at column 0 (`● reply`, `✻ Worked for`, a sent message with no rule above it) is the conversation.
 */
function ruleMayBeDraftText(lines: string[], rule: number): boolean {
  const mayBeClipped = lines.length >= -SCREEN_CAPTURE_LINES;
  for (let i = rule - 1; i >= 0; i--) {
    const line = lines[i];
    if (line.trim() === '' || /^\s/.test(line) || isClaudeUpperRule(line)) continue;
    if (!PROMPT_LINE.test(line)) return false;
    const above = lines.slice(0, i).filter((other) => other.trim() !== '').pop();
    return above === undefined ? mayBeClipped : isClaudeUpperRule(above);
  }
  return mayBeClipped;
}

function claudeRuleBox(lines: string[]): { upper: number; lower: number } | undefined {
  const candidates = lines.map((line, i) => isClaudeUpperRule(line) ? i : -1).filter((i) => i >= 0);
  if (candidates.length < 2) return undefined;
  const upper = candidates[candidates.length - 2];
  const lower = candidates[candidates.length - 1];
  if (!RULE_LINE.test(lines[lower].trim())) return undefined;
  if (ruleMayBeDraftText(lines, upper)) return undefined;
  const inside = lines.slice(upper + 1, lower).filter((line) => line.trim() !== '');
  const below = lines.slice(lower + 1).filter((line) => line.trim() !== '');
  if (inside.length === 0 || !PROMPT_LINE.test(inside[0].trim())) return undefined;
  if (below.length > 4 || [...below, ...inside.slice(1)].some((line) => ROUGH_RULE.test(line.trim()) || NAMED_RULE.test(line.trim())) || below.some((line) => PROMPT_LINE.test(line.trim()))) return undefined;
  return { upper, lower };
}

/** codex's lines below the composer: the model line is after a blank line, the shortcuts / context line carries these. */
/** A row of codex's footer: the model line (`<model> default · <dir>`), the shortcuts / context row, the warning row (`⚠ 3 warnings · f2 to view`; a path with the word `warning` in it is not one). */
const CODEX_FOOTER_ROW = /·|\? for shortcuts|context left|esc to interrupt|⚠\s*\d+ warnings?|\bf\d to |tab to queue|queued message/i;
const CODEX_FOOTER_LINE = /\? for shortcuts|context left|esc to interrupt/i;

/**
 * Claude Code 2.1.x: the box is the lines between the last two horizontal rules (`────`; the upper one can carry the session name), first line `❯ <text>`, the rest wrapped
 * continuation. Claude Code 2.0.x: a frame (`╭──╮ │ > <text> │ ╰──╯`). Anything else is `unknown`: the lines between the rules must
 * start with the prompt, and only a few status lines may follow the lower rule.
 */
function readClaudeInput(output: string, lines: string[]): InputBox {
  const box = claudeRuleBox(lines);
  if (box !== undefined) {
    const inside = lines.slice(box.upper + 1, box.lower).filter((line) => line.trim() !== '');
    const text = [inside[0].trim().replace(/^[❯>]\s?/, ''), ...inside.slice(1).map((line) => line.trim())].join('');
    return claudeBoxOf(text, output, lines, box.upper, box.lower);
  }
  const top = lines.map((line, i) => (line.trim().startsWith('╭') ? i : -1)).filter((i) => i >= 0).pop();
  const bottom = lines.map((line, i) => (line.trim().startsWith('╰') ? i : -1)).filter((i) => i >= 0).pop();
  // The 2.0.x frame is the input only when it is the bottom of the screen: a status line or two below it, and no rule or prompt line
  // (a current input of the 2.1.x layout whose rules could not be read, for one) that would make it an old frame of the history.
  const belowFrame = bottom === undefined ? [] : lines.slice(bottom + 1).filter((line) => line.trim() !== '');
  const frameIsCurrent = belowFrame.length <= 4 && belowFrame.every((line) => !ROUGH_RULE.test(line.trim()) && !NAMED_RULE.test(line.trim()) && !/^[❯>]/.test(line.trim()) && !line.trim().startsWith('╭'));
  if (top !== undefined && bottom !== undefined && bottom > top + 1 && frameIsCurrent) {
    const inside = lines.slice(top + 1, bottom).map((line) => line.trim().replace(/^│\s?/, '').replace(/\s?│$/, '').trim()).filter((line) => line !== '');
    if (inside.length > 0 && /^[❯>]/.test(inside[0])) {
      return claudeBoxOf([inside[0].replace(/^[❯>]\s?/, ''), ...inside.slice(1)].join(''), output, lines, top, bottom);
    }
  }
  return UNKNOWN;
}

/**
 * codex: the composer starts at the last line that begins with `›` and runs to the first blank line or footer line (a wrapped draft goes
 * on indented lines, without a blank). Its empty form is the placeholder "Ask Codex to do anything"; "Input disabled..." is its refusal of input.
 */
function readCodexInput(lines: string[]): InputBox {
  const start = lines.map((line, i) => (line.startsWith('›') ? i : -1)).filter((i) => i >= 0).pop();
  if (start === undefined) return UNKNOWN;
  const composer = [lines[start].replace(/^›\s?/, '')];
  let end = start + 1;
  for (; end < lines.length; end++) {
    // (while a turn runs there is no blank line between the composer and the model line)
    if (lines[end].trim() === '' || CODEX_FOOTER_LINE.test(lines[end]) || CODEX_FOOTER_ROW.test(lines[end])) break;
    composer.push(lines[end].trim());
  }
  // Codex's history marks a person's message with `›` too, so a `›` line is the input only at the bottom of the screen: after it only a
  // blank line and the footer (model line, shortcuts / context, warnings). An overlay in place of the input leaves the history's `›` as the last one.
  const below = lines.slice(end).filter((line) => line.trim() !== '');
  if (below.length > 3 || !below.every((line) => CODEX_FOOTER_ROW.test(line))) return UNKNOWN;
  const text = composer.join(' ').trim();
  if (/^input disabled/i.test(text)) return { state: 'disabled' };
  return boxOf(composer.join(''), (t) => t.toLowerCase() === 'ask codex to do anything');
}

/** What the input box of `kind`'s worker holds on this screen. */
export function readInputBox(kind: TuiAgentKind, output: string): InputBox {
  const lines = screenLines(output);
  return kind === 'claude' ? readClaudeInput(output, lines) : readCodexInput(lines);
}

/** The file name of the prompt file in a prompt instruction line (what tells our line from any other text in the input). */
export function promptFileNameOf(instruction: string): string {
  const name = /azito-prompt-(?:g\d+-)?\d+-[0-9a-f]+\.md/.exec(instruction)?.[0];
  if (name === undefined) throw new Error(`Not a prompt instruction: ${instruction}`);
  return name;
}

/** Whether the input holds our instruction line, whatever the pane did to wrap it (the file name is compared without white space). */
export function inputHoldsLine(box: InputBox, instruction: string): boolean {
  if (box.state !== 'filled' && box.state !== 'ambiguous') return false;
  const squashed = box.text.toLowerCase().replace(/\s+/g, '');
  return squashed.includes('azitopromptfile.') && squashed.includes(promptFileNameOf(instruction).replace(/\s+/g, ''));
}

/** How far above the input a turn's status line can be (blank lines not counted): it sits right above the input. */
const STATUS_LOOKBACK_LINES = 6;
/** Claude Code's spinner line: a glyph, one word and an ellipsis (`✽ Spinning…`, `· Wrangling… (5s · ↓ 77 tokens)`); a finished turn reads `✻ Baked for 4s`. */
const CLAUDE_SPINNER = /^[·✻✽✶✢✳*]\s+[^\s…]+…(\s|$)/;
/** codex's status line of a running turn: `• Working (3s • esc to interrupt) · 1 background terminal running · ...` (`◦` on the other frame of its blink). */
const CODEX_WORKING_LINE = /^[•◦]\s*Working\s*\(/;
/** The line codex writes when a turn is over: `Worked for 44s • 8:24 AM`. */
const CODEX_TURN_END_LINE = /^Worked for \d/;
/** The row under `Worked for` that counts a background terminal: `1 background terminal running · /ps to view · /stop to close`. */
const CODEX_BACKGROUND_NOTE = /background terminals? running/i;

function nonBlankLinesAboveInput(kind: TuiAgentKind, output: string): string[] | null {
  const lines = screenLines(output);
  const inputAt = kind === 'codex' ? lastCodexInputLine(lines) : lastClaudeUpperRule(lines);
  if (inputAt === undefined) return null;
  return lines.slice(0, inputAt).filter((line) => line.trim() !== '');
}

/**
 * Whether a turn is running in the worker: its status line, in the form the agent draws it, among the few lines just above the input
 * (codex `• Working (3s • esc to interrupt)`, Claude the spinner line). A sentence in an answer that says "esc to interrupt" is not one: the
 * line has to start the way the status line does. A prompt typed into a running turn is queued behind it (codex: "tab to queue message") or
 * cuts into it, so the next prompt is not sent until the turn is over. False for a screen whose input cannot be found.
 */
export function isWorkerBusy(kind: TuiAgentKind, output: string): boolean {
  const above = nonBlankLinesAboveInput(kind, output);
  if (above === null) return false;
  return above.slice(-STATUS_LOOKBACK_LINES).some((line) => (kind === 'codex' ? CODEX_WORKING_LINE.test(line.trim()) : CLAUDE_SPINNER.test(line.trim())));
}

/**
 * codex hides its status line while it streams the final answer and in the gaps between tool calls, so "no status line" does not say the
 * turn is over, and neither does a screen that is quiet (it stalls mid-sentence for seconds). What does: the line codex writes at the end
 * of a turn, right above the input: `Worked for ...` for a turn that finished, `■ Conversation interrupted ...` for one stopped with Esc,
 * `■ {"type":"error" ...` (it wraps over several lines) for one that ended in an error. Without such a line, only a screen on which no turn
 * was seen can be taken as free (see TuiWorkerRuntime). Claude draws its spinner throughout; for it this is always true.
 */
export function showsTurnEnd(kind: TuiAgentKind, output: string): boolean {
  if (kind === 'claude') return true;
  const above = nonBlankLinesAboveInput(kind, output);
  if (above === null) return false;
  // `Worked for ...` is the last line of the turn; only the note of a background terminal may follow it. A line of the next prompt under it
  // (just sent, its status line not drawn yet) means the next turn has begun.
  const withoutNotes = above.filter((line, i) => !(i >= above.length - 2 && CODEX_BACKGROUND_NOTE.test(line.trim())));
  const last = withoutNotes[withoutNotes.length - 1];
  if (last !== undefined && CODEX_TURN_END_LINE.test(last.trim())) return true;
  return endsWithStoppedTurnLine(withoutNotes);
}

/**
 * Whether the history above the input holds a message of the user (codex writes it with a `›`): a turn can only be running when there is
 * one. A session that has just started draws its banner, MCP start-up and warnings, which change the screen without a turn.
 */
export function hasUserMessageAbove(kind: TuiAgentKind, output: string): boolean {
  if (kind === 'claude') return true;
  return (nonBlankLinesAboveInput(kind, output) ?? []).some((line) => line.startsWith('›'));
}

/**
 * `■ ...` (an interrupted or failed turn) closes the turn when it is the last block above the input. Going up from the input, a line of
 * the block's own (the wrapped rest of an error is written from column 0 on a narrow pane, an answer's lines are indented) is passed over,
 * and the first line that opens a block decides, by its first column: `■` at column 0 (alone on its line on a pane 38 columns wide or less) ends the turn; a `›` prompt, a `•` / `◦` bullet or
 * a `Worked for` line means a later turn has begun (or this one finished normally). A `■` that is indented is a heading in an answer being
 * written, not an end. The lines are the screen's own, not trimmed.
 */
function endsWithStoppedTurnLine(lines: string[]): boolean {
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i];
    if (/^■(\s|$)/.test(line)) return true;
    if (/^[›•◦]/.test(line) || CODEX_TURN_END_LINE.test(line.trim())) return false;
  }
  return false;
}

/** The text above the input, for telling whether the screen is still changing (a turn streaming) between two looks. */
export function screenAboveInput(kind: TuiAgentKind, output: string): string {
  return (nonBlankLinesAboveInput(kind, output) ?? []).join('\n');
}

function lastCodexInputLine(lines: string[]): number | undefined {
  return lines.map((line, i) => (line.startsWith('›') ? i : -1)).filter((i) => i >= 0).pop();
}

function lastClaudeUpperRule(lines: string[]): number | undefined {
  return claudeRuleBox(lines)?.upper;
}
