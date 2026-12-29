// What tells the user which conversation a terminal window has: the last thing they typed into it.
import type { TranscriptSource } from '../transcripts/sources/TranscriptSource';

const SHOWN_MESSAGE_LIMIT = 120;
/** Written under the user's name by the CLI: what a command printed, a command's tags on their own, an interruption. */
const NOT_TYPED = /^\s*(<(local-command-(stdout|stderr|caveat)|bash-(stdout|stderr))>|\[Request interrupted by user)|^(\s*<(command-(?:name|message|args))>[\s\S]*?<\/\6>)+\s*$/;
/** A shell command typed as `! ls`. */
const SHELL_INPUT = /^<bash-input>([\s\S]*)<\/bash-input>\s*$/;

/** The latest thing the user typed, as far as the newest part of the record holds one. */
export async function lastMessageOf(source: TranscriptSource, conversationId: string): Promise<string | null> {
  const entries = (await source.readSession(conversationId))?.entries ?? [];
  const typed = entries.filter((entry) => entry.type === 'user')
    .flatMap((entry) => entry.blocks.flatMap((block) => (block.kind === 'text' && !NOT_TYPED.test(block.text) ? [block.text] : [])));
  return typed.at(-1)?.replace(SHELL_INPUT, '! $1').slice(0, SHOWN_MESSAGE_LIMIT) ?? null;
}
