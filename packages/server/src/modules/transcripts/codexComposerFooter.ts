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
/** The model line: `<model> ... · <folder>`, the folder from `~`, `/` or a drive. */
const MODEL_LINE = /\S\s+·\s+(?:~|\/|[a-z]:[\\/])/i;

const KEY = '(?:enter|return|esc|space|tab|backspace|delete|del|home|end|pgup|pgdn|page ?(?:up|down)|f\\d{1,2}|(?:ctrl|alt|shift|cmd|meta)\\s*\\+\\s*\\S+|[↑↓←→↵⏎]+|[a-z])';
const ACTION = '(?:go back|select|back|close|cancel|confirm|toggle|default|continue|open|submit|save|apply|accept|choose|dismiss|exit|quit|switch|search|edit|resume|retry)';
/** A key and what it does (`enter select`, `f2 back`, `space/enter toggle`, `press enter to confirm`), whatever the key is bound to. */
const PICKER_HINT = new RegExp(`(?<![\\w.-])${KEY}(?:\\s*/\\s*${KEY})*\\s+(?:again\\s+)?(?:to\\s+)?${ACTION}(?![\\w-])`, 'i');

export function isCodexComposer(output: string): boolean {
  const lines = stripAnsi(output).split('\n').map((line) => line.trimEnd());
  const input = lines.map((line) => line.startsWith('›')).lastIndexOf(true);
  if (input < 0) return false;
  const below = lines.slice(input + 1).filter((line) => line.trim() !== '');
  const rest = below.map((line) => FOOTER_PHRASES.reduce((left, phrase) => left.replace(phrase, ''), line));
  const hasFooter = below.some((line, i) => MODEL_LINE.test(line) || rest[i] !== line);
  return hasFooter && !rest.some((line) => PICKER_HINT.test(line));
}
