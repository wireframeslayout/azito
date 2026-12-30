import type { Effort, PermissionMode } from '@azito/contract';

export type { Effort, PermissionMode };
export type SessionOwner = 'chat' | 'cli' | 'none';

export type WindowState = 'cli_opening' | 'cli_window_gone' | null;

/** What the latest turn of `claude` came to, its own turns included. `reply`: the start of what it answered. */
export interface LastResult {
  end: 'completed' | 'interrupted' | 'failed' | 'broken';
  reason: string | null;
  reply: string;
}

/** Where `title` came from: the first line of the first message, a title Claude made, or the user. Null is as `user`. */
export type TitleSource = 'first_message' | 'generated' | 'user';

/** What a forked conversation was made from. It stays when the source's row is gone. */
export interface ForkSource {
  /** The conversation it was forked from, and the folder of Claude Code that one is kept in. */
  harnessSessionId: string;
  configDir: string | null;
  /** The last record taken over: the reply it was forked from. */
  entryUuid: string;
  title: string | null;
  number: number;
  /** The name the request asked for: a request sent again has to ask for the same. */
  requestedTitle: string | null;
  /** The ID the fork was given: after `/clear` the row has another one, which was not forked. */
  target: string;
  /** The first turn was seen to have gone on from that reply. */
  verified: boolean;
  /** An earlier version started it as an empty conversation: nothing was taken over, and nothing is left to check. */
  notCarried?: true;
}

/**
 * `conversation_conflict`: an ID another row has. `fork_point_missing`: the fork did not go on from the reply asked for.
 * `fork_incomplete`: it ended while what it takes over was still being copied.
 */
export type SessionProblem = 'conversation_conflict' | 'fork_point_missing' | 'fork_incomplete';

export interface Session {
  id: number;
  /** The W-number shared with windows; never changed or reused. */
  number: number;
  /** Made for a workflow step: not in the lists of conversations, and opened by its number only. */
  forStep: boolean;
  /** A step that is not to change files: its `claude` is not given the tools that write them. */
  noFileTools: boolean;
  lastResult: LastResult | null;
  /** Its process was ended with schedules a resume brings back: no further workflow step goes on with it. */
  schedulesLeft: boolean;
  taskId: number | null;
  projectId: number;
  serverName: string;
  /** A name in `harness/conversationHarnesses`; a later version may have written one this version does not have. */
  harness: string;
  harnessSessionId: string;
  cwd: string;
  /** `CLAUDE_CONFIG_DIR` of the conversation; null: the harness's default. */
  configDir: string | null;
  model: string | null;
  effort: Effort | null;
  permissionMode: PermissionMode;
  owner: SessionOwner;
  generation: number;
  runnerInstance: number;
  /** The terminal window it was opened in, while `owner` is `cli`. */
  windowId: number | null;
  /** The conversation that window last said it is in (another one after `/clear`); null when it has said nothing. */
  cliSessionId: string | null;
  /** The configuration folder it said that with; null when it did not say. */
  cliConfigDir: string | null;
  /** The name of the window the conversation is being or was opened in; null while the chat has it. */
  cliWindow: string | null;
  /** The conversations (`conversationKey`) known to have had a file. */
  seenConversations: string[];
  /**
   * What was last seen of the CLI window while the CLI has the conversation; null is "it is there". `cli_opening`: it is
   * being made, or a hub ended while making it and it has not been looked for successfully since.
   */
  windowState: WindowState;
  /** A CLI was in that window: what it did is not known unless it said so. */
  cliOpened: boolean;
  /** Where the conversation's record ended when the CLI window was given it (bytes); null when not known. */
  cliRecordOffset: number | null;
  /** A CLI may have scheduled something no runner has been told of yet. */
  schedulesUnknown: boolean;
  title: string | null;
  titleSource: TitleSource | null;
  /** Why the conversation was stopped for good; null normally. */
  problem: SessionProblem | null;
  forkedFromSessionId: number | null;
  forkSource: ForkSource | null;
  /** Whether its Claude Code accepts notices from other conversations. */
  messagingEnabled: boolean;
  createdAt: string;
  updatedAt: string;
  archivedAt: string | null;
}

export type TurnState = 'accepted' | 'running' | 'completed' | 'interrupted' | 'broken' | 'failed';

/** A turn in one of these states is over. It changes again only when its whole fork is found to have failed. */
export const FINISHED_TURN_STATES: readonly TurnState[] = ['completed', 'interrupted', 'broken', 'failed'];

/** Something that happened during or after a turn that the screen has to say. */
export type TurnNotice =
  /** From here on it is a new conversation: what was said before is not part of it. */
  | { kind: 'conversation_reset'; previousSessionId: string }
  /** Background tasks that were still running when `claude` ended. */
  | { kind: 'background_ended'; tasks: string[] }
  /** What `claude` had scheduled and will not run: the process that held it ended. */
  | { kind: 'schedules_lost'; descriptions: string[] }
  /** The list of schedules could not be read; there may be some. */
  | { kind: 'schedules_unreadable' }
  /** A fork was given what its source had scheduled: it runs in both. */
  | { kind: 'schedules_copied' }
  /** The list could not be written down: a later process may not know what is scheduled. */
  | { kind: 'schedules_unsaved' }
  /** The runner is from before it could be told of schedules a CLI made: it may end while they are due. */
  | { kind: 'schedules_uncounted' }
  /** The process was ended for a new start that failed: nothing scheduled runs until one succeeds. */
  | { kind: 'schedules_stopped' }
  /** A question or permission request was refused because no hub was connected. */
  | { kind: 'request_refused'; reason: 'no_hub' }
  /** Processes that may have been left running and were not ended, because nothing says they are claude's. */
  | { kind: 'processes_maybe_left'; pids: number[] }
  /** The agent was started for this message without the hub's tools (the wiki). */
  | { kind: 'tools_unavailable'; reason: 'hub_address_local' | 'hub_unreachable' | 'agent_outdated' | 'failed' };

export type TurnKind = 'typed' | 'notice' | 'step' | 'answer';

export interface SessionTurn {
  id: number;
  sessionId: number;
  commandId: string;
  /** `typed`: a message a person sent. `notice`: a notice delivered from another conversation. `step`: what a workflow step asks.
   * `answer`: the user's answer to a confirmation or to-do, put into words by the hub. */
  kind: TurnKind;
  state: TurnState;
  reason: string | null;
  /** What the user chose for a broken turn. */
  resolution: 'continued' | 'ended' | null;
  usage: Record<string, unknown> | null;
  notices: TurnNotice[];
  createdAt: string;
  startedAt: string | null;
  endedAt: string | null;
}

/** `expired`: an interrupt that will not be delivered. */
export type CommandState = 'recorded' | 'sent' | 'received' | 'expired';

export interface SessionCommand {
  id: string;
  sessionId: number;
  generation: number;
  kind: 'user' | 'interrupt';
  /** The text, kept only while it may still have to be sent (the transcript is the record of the conversation). */
  body: string | null;
  bodyHash: string | null;
  state: CommandState;
  targetCommandId: string | null;
  runnerInstance: number | null;
}

/** A refusal the API answers with: `code` is what the screen branches on, `details` goes into the body. */
export class SessionError extends Error {
  constructor(
    readonly status: 400 | 404 | 409 | 501 | 502,
    readonly code: string,
    message: string,
    readonly details: Record<string, unknown> = {},
  ) {
    super(message);
  }
}
