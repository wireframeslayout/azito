/** What a chat surface can do, one value per entry point; a component that only works with one capability is left out where it is absent. */
export interface ChatCapabilities {
  /** Streams the answer while it is being written (headless only; a terminal window's answer arrives in the record). */
  streaming: boolean;
  /** Keeps an accepted-but-missing message in the outbox, to be resent or discarded by hand. */
  resendable: boolean;
  /** A new conversation can be made from a finished reply. */
  fork: boolean;
  /** Handing the conversation over to the other side, or null where there is none. */
  handoff: 'to_cli' | 'to_chat' | null;
}

/** A terminal window's chat: the transcript is read from the agent's log and input is typed into the pane. */
export const terminalCapabilities: ChatCapabilities = {
  streaming: false,
  resendable: false,
  fork: false,
  handoff: null,
};

/** A headless conversation: the hub runs the agent, streams the answer, and can hand over to the CLI and back. */
/** `hasTerminal`: the conversation's harness has a CLI. One a CLI has can always be asked back. */
export function headlessCapabilities(owner: 'chat' | 'cli' | 'none', hasTerminal: boolean): ChatCapabilities {
  return {
    streaming: true,
    resendable: true,
    fork: true,
    handoff: owner === 'cli' ? 'to_chat' : hasTerminal ? 'to_cli' : null,
  };
}
