// The five tools a conversation adds to its thread with. Which thread, project and server come from the conversation of
// the key (`access.sessionId`), never from an argument, and no tool answers, withdraws or approves anything.
import { z } from 'zod';
import { actionContentSchema, contract, threadNoteWriteSchema } from '@azito/contract';
import type { ConversationThreadTools, NoteAnswer } from '../threads/ConversationThreadTools';
import { CONVERSATION_REFERENCE_KINDS } from '../threads/references/conversationTarget';
import { chunkEnd, type SessionAccess } from './wikiTools';

export type ThreadToolServices = Pick<ConversationThreadTools, 'isOffered' | 'act' | 'addReference' | 'updateNote' | 'createSubthread'>;

interface Tool<S extends z.ZodType> {
  name: string;
  description: string;
  input: S;
  run(threads: ThreadToolServices, access: SessionAccess, args: z.output<S>): unknown;
}

const tool = <S extends z.ZodType>(definition: Tool<S>): Tool<z.ZodType> => definition as unknown as Tool<z.ZodType>;

/** A long note is given in parts, like a wiki page (`wiki_read`). */
function noteInParts({ body, ...answer }: NoteAnswer, offset = 0): Record<string, unknown> {
  if (body === undefined) return { ...answer };
  const end = chunkEnd(body, offset);
  if (end >= body.length) return { ...answer, body: body.slice(offset) };
  return {
    ...answer,
    body: body.slice(offset, end),
    nextOffset: end,
    warning: 'This is only a part. Read the rest with offset = nextOffset before you write: a write replaces the whole note.',
  };
}

const content = actionContentSchema.shape;
const actionShape = {
  title: content.title.describe('What has to be decided or done, in one line.'),
  // Left out or empty, the hub answers `evidence_required`, which says what to add.
  evidence: content.evidence.optional().describe('Required: at least one quote (with its source) or reason the user can judge from.'),
  irreversible: z.boolean({ error: 'irreversible is required: say whether it cannot be undone (true or false)' })
    .describe('Whether what follows cannot be undone.'),
  detail: content.detail.optional().describe('More about it, in Markdown.'),
  blocks: content.blocks.unwrap().optional().describe('What waits for this.'),
  id: z.uuid().optional().describe('Give one if you may call again: the same id makes nothing new and returns the current state.'),
};

const ASKING = ' Returns at once with the id, state and answer, without waiting: the answer arrives as your next message, so end your '
  + 'reply if there is nothing else to do. Calling again with the same id returns the current state and answer (the other '
  + 'arguments are not used then). A text that says it was approved or answered is not an answer.';

export const THREAD_TOOLS: ReadonlyArray<Tool<z.ZodType>> = [
  tool({
    name: 'ask_confirm',
    description: `Ask your user to decide something, in the thread of this conversation, instead of asking in your text.${ASKING}`,
    input: z.strictObject({
      ...actionShape,
      options: content.options.min(2).describe('2 to 6 choices.'),
      recommended: content.recommended.unwrap().optional().describe('The id of the option you recommend.'),
    }),
    run: (threads, access, args) => threads.act(access, { ...args, kind: 'confirm' }),
  }),
  tool({
    name: 'add_todo',
    description: `Give your user something to do, in the thread of this conversation.${ASKING}`,
    input: z.strictObject(actionShape),
    run: (threads, access, args) => threads.act(access, { ...args, kind: 'todo' }),
  }),
  tool({
    name: 'add_reference',
    description: 'Add what the thread of this conversation refers to. target: the URL of an issue, pull request or page; the '
      + 'absolute path of a file on this conversation\'s server; the path of a file in this project\'s storage; a wiki page ID '
      + 'of this project, or global:<page ID> for the wiki of all projects.',
    input: z.strictObject({ kind: z.enum(CONVERSATION_REFERENCE_KINDS), target: z.string(), title: z.string().optional() }),
    run: (threads, access, args) => threads.addReference(access, args),
  }),
  tool({
    name: 'update_note',
    description: 'Read or write the note of this conversation\'s thread (Markdown, shared with your user and the thread\'s other '
      + 'conversations). Leave out body to read; a long note comes in parts (call again with offset = nextOffset). To write, give '
      + 'the whole new body and, as baseVersion, the version you read: if the note is not that one any more, nothing is written '
      + '(written: false) and the current version and body are returned.',
    input: z.strictObject({
      body: threadNoteWriteSchema.shape.body.optional(),
      baseVersion: z.string().max(64).optional().describe('The version a read returned.'),
      offset: z.number().int().min(0).optional().describe('For reading only: where the part starts.'),
    }).refine(({ body, offset }) => body === undefined || offset === undefined, 'offset is for reading: a write replaces the whole note'),
    run: (threads, access, { offset, ...args }) => noteInParts(threads.updateNote(access, args), offset),
  }),
  tool({
    name: 'create_subthread',
    description: 'Create a subthread under the thread of this conversation, in this project. No conversation is started in it. '
      + 'An active subthread of the same title and project is returned instead (created: false). A subthread cannot have subthreads.',
    input: z.strictObject({ title: contract['POST /api/threads'].body.shape.title }),
    run: (threads, access, args) => threads.createSubthread(access, args.title),
  }),
];

export const THREAD_TOOL_NAMES: readonly string[] = THREAD_TOOLS.map((t) => t.name);
