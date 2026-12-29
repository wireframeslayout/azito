// What tells the user which conversation a terminal window has: the last thing they typed into it.
import type { TranscriptSource } from '../transcripts/sources/TranscriptSource';

const SHOWN_MESSAGE_LIMIT = 120;
/** Written under the user's name by the CLI: what a command printed, an interruption. */
const PRINTED = /^\s*(?:<(?:local-command-(?:stdout|stderr|caveat)|bash-(?:stdout|stderr))>|\[Request interrupted by user)/;
/** One tag of a slash command. Taken out one at a time: a text full of them must not make the match go over it again and again. */
const COMMAND_TAG = /<command-(name|message|args)>[^<]*<\/command-\1>/g;

const isTyped = (text: string): boolean => !PRINTED.test(text) && (text.trim() === '' || text.replace(COMMAND_TAG, '').trim() !== '');

/** A shell command typed as `! ls`. */
const SHELL_INPUT = /^<bash-input>([\s\S]*)<\/bash-input>\s*$/;

/** The latest thing the user typed, as far as the newest part of the record holds one. */
export async function lastMessageOf(source: TranscriptSource, conversationId: string): Promise<string | null> {
  const entries = (await source.readSession(conversationId))?.entries ?? [];
  const typed = entries.filter((entry) => entry.type === 'user')
    .flatMap((entry) => entry.blocks.flatMap((block) => (block.kind === 'text' && isTyped(block.text) ? [block.text] : [])));
  return typed.at(-1)?.replace(SHELL_INPUT, '! $1').slice(0, SHOWN_MESSAGE_LIMIT) ?? null;
}
