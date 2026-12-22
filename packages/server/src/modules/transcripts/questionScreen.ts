import { classifyScreen, splitPromptBox } from '@azito/shared';

/** The picker's key hint is the last thing it draws; only the last few lines are read so a picker left in the scrollback does not count. */
const HINT_LOOKBACK_LINES = 3;

/** An option row of the picker: `❯ 1. label` for the one under the cursor, `  2. label` for the others. */
const OPTION_ROW_RE = /^\s*(?:❯\s*)?\d+\.\s/;

function stripAnsi(output: string): string {
  return output.replace(/\x1B\[[0-9;]*[a-zA-Z]/g, '');
}

/**
 * Whether a Claude Code pane shows an AskUserQuestion picker right now, read from `capture-pane` text. The answer route types a
 * digit into the pane, so it must be sure there is a picker to take it: after the agent dies without a Stop hook the pane is a shell
 * (or anything else) and the digit would be typed into that.
 *
 * Reuses the shared screen rules (`blocked_form`: "Esc to cancel" with "Enter to select") and narrows them to the picker: its key hint
 * `Enter to select · ↑/↓ to navigate · Esc to cancel` is the last line of the screen (fixtures `claude-2.1.263/blocked-ask-*`), and a
 * permission prompt, whose digits answer something else, is excluded. A screen that merely quotes the hint above a live prompt is not one.
 */
export function showsAskUserQuestionPicker(output: string): boolean {
  const lines = stripAnsi(output).split('\n').map((line) => line.replace(/\s+$/, ''));
  if (classifyScreen('claude', splitPromptBox(lines)) !== 'blocked') return false;
  const tail = lines.filter((line) => line.trim() !== '').slice(-HINT_LOOKBACK_LINES).join(' ').toLowerCase();
  if (!tail.includes('enter to select') || !tail.includes('esc to cancel') || tail.includes('do you want to proceed')) return false;
  return lines.some((line) => OPTION_ROW_RE.test(line));
}
