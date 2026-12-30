import type { ProcessId } from '../../../shared/sessionRunner/processTree';
import type { ServerConfig } from '../../servers/Server';
import type { Session } from '../Session';

/** The terminal window a conversation is open in, and what runs in it. */
export interface TerminalWindow {
  windowId: number;
  /** `claude` processes of this window that have the conversation open: the only ones that may be ended. */
  claudes: ProcessId[];
  /** Everything else that runs below the window's shells, by name; a pane that cannot be looked into is in it. */
  others: string[];
  /** One of `others` is a `claude`: it may have the conversation without saying so on its command line. */
  otherClaude: boolean;
}

/** What is known of a Claude Code of a window before anything is done with it. */
export interface InspectedClaude {
  /** The pane it runs in. */
  pane: string;
  /** Its process, and those of it that the program it was started through runs it as: one Claude Code. */
  pids: number[];
  startMs: number | null;
  /** The conversations its command line names. */
  ids: string[];
  /** The screen of the pane it runs in; null when it cannot be read. */
  screen: string | null;
  /** The programs of its Bash tool that are still running. */
  shells: string[];
}

export interface WindowInspection {
  /** The panes that still run something. */
  panes: string[];
  claudes: InspectedClaude[];
  /** Something else there names Claude Code: it may have a conversation without saying which. */
  otherClaude: boolean;
}

/** A CLI could not be started and the window made for it is still there: it stays the conversation's, to be cleared. */
export class WindowLeftError extends Error {
  constructor(readonly reason: unknown) {
    super(reason instanceof Error ? reason.message : String(reason));
    this.name = 'WindowLeftError';
  }
}

/** The terminal side of a conversation: a window of the server's mux with the harness's CLI in it. */
export interface ISessionTerminal {
  /**
   * Opens the window named `name` that continues the conversation (`resume`: its file exists) and hands its row to
   * `opened` before anything is typed into it. When it rejects, no window is left, unless with `WindowLeftError`.
   */
  open(session: Session, server: ServerConfig, resume: boolean, name: string, opened: (windowId: number) => void): Promise<void>;
  /** The window of that name, with a row made for it; null when there is none. Rejects when that cannot be told. */
  locate(session: Session, server: ServerConfig, name: string): Promise<number | null>;
  /** Whether the window is there and awake. Rejects when that cannot be told. */
  exists(server: ServerConfig, windowId: number): Promise<boolean>;
  /**
   * Whether the mux has the window of this row (asleep or not) or one of that name. False only when it answers so: rejects
   * when that cannot be told. Makes and changes nothing.
   */
  mayStillBeOpen(server: ServerConfig, windowId: number | null, name: string | null): Promise<boolean>;
  /** Null when the window is gone. Rejects when that cannot be told. */
  find(server: ServerConfig, windowId: number, harness: string, conversationIds: readonly string[]): Promise<TerminalWindow | null>;
  /** Null when the window is gone. Rejects when that cannot be told, or a pane cannot be looked into. */
  inspect(server: ServerConfig, windowId: number): Promise<WindowInspection | null>;
  /** Ends these processes (the harness's, with one of these conversations) and what runs below them. Nothing else of the window. */
  end(server: ServerConfig, harness: string, processes: readonly ProcessId[], conversationIds: readonly string[]): Promise<void>;
  /** Closes the window with what runs in it. Rejects when it is still there afterwards. */
  close(server: ServerConfig, windowId: number): Promise<void>;
}
