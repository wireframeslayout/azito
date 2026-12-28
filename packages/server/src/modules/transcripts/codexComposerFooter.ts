/**
 * Whether the `›` line on a codex screen is its composer. A picker's cursor is a `›` too, and the input box reading can take a choice for a
 * draft. The chat asks this before it offers or types over what was read; a task's prompt is never typed over text, so it does not need it.
 * A doubtful screen is not a composer: the person can still send in the terminal.
 */
import { stripAnsi } from './questionScreen';

/** What the composer's footer shows. A narrow pane drops `message` from `tab to queue message`. */
const FOOTER_PHRASES = [
  /\? for shortcuts/gi,
  /context left/gi,
  /esc to interrupt/gi,
  /tab to queue(?: message)?/gi,
  /⚠\s*\d+ warnings?/gi,
  /esc latest/gi,
];
/** The model line: `<model> ... · <folder>`, the folder from `~`, `/`, a share or a drive (not a `/ search` hint). */
const MODEL_LINE = /\S\s+·\s+(?:~|\/(?!\s)|\\\\|[a-z]:[\\/])/i;

const NAMED_KEY = 'enter|return|esc|space|tab|backspace|delete|del|home|end|pgup|pgdn|page ?(?:up|down)|f\\d{1,2}|(?:ctrl|alt|shift|cmd|meta)\\s*\\+\\s*\\S+|[↑↓←→↵⏎]+';
const KEY = `(?:${NAMED_KEY}|[a-z])`;
const ACTION = '(?:go back|select|back|close|cancel|confirm|toggle|default|continue|open|submit|save|apply|accept|choose|dismiss|exit|quit|switch|search|edit|resume|retry|test|clear)';
/** A key and what it does (`enter select`, `f2 back`, `space/enter toggle`, `press enter to confirm`), whatever the key is bound to. */
const PICKER_HINT = new RegExp(`(?<![\\w.-])${KEY}(?:\\s*/\\s*${KEY})*\\s+(?:again\\s+)?(?:to\\s+)?${ACTION}(?![\\w-])`, 'i');
/** The same at the start of a row right under the `›` line, where a draft that wraps goes on. */
const ROW_OF_HINTS = new RegExp(`^\\s*(?:press\\s+)?(?:${NAMED_KEY})(?:\\s*/\\s*${KEY})*\\s+(?:to\\s+)?${ACTION}(?![\\w-])`, 'i');

/** `line` without what the composer's own footer says, the folder's name included. */
function withoutFooter(line: string): string {
  const model = MODEL_LINE.exec(line);
  // The folder ends where the row leaves a gap; what stands behind that is read.
  const rest = model ? line.slice(0, model.index + 1) + (/\s{2,}.*$/.exec(line.slice(model.index + model[0].length))?.[0] ?? '') : line;
  return FOOTER_PHRASES.reduce((left, phrase) => left.replace(phrase, ''), rest);
}

export function isCodexComposer(output: string): boolean {
  const lines = stripAnsi(output).split('\n').map((line) => line.trimEnd());
  const input = lines.map((line) => line.startsWith('›')).lastIndexOf(true);
  // Shown in place of the input while a sub-agent is looked at.
  if (input < 0 || /\bdirect input is disabled\b/i.test(lines[input])) return false;
  const under = lines.slice(input + 1);
  const isFooter = (line: string): boolean => MODEL_LINE.test(line) || withoutFooter(line) !== line;
  // The rows of a draft that wraps come first, up to a blank or a footer row.
  const end = under.findIndex((line) => line.trim() === '' || isFooter(line));
  if (end < 0 || under.slice(0, end).some((line) => ROW_OF_HINTS.test(line))) return false;
  const below = under.slice(end);
  return below.some(isFooter) && !below.some((line) => PICKER_HINT.test(withoutFooter(line)));
}
