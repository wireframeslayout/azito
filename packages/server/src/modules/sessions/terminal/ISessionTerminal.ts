import type { ServerConfig } from '../../servers/Server';
import type { Session } from '../Session';

/** The terminal window a conversation is open in. */
export interface TerminalWindow {
  windowId: number;
  /** Something other than one bare shell is in it: closing it ends that. */
  occupied: boolean;
}

/** The terminal side of a conversation: a window of the server's mux with the harness's CLI in it. */
export interface ISessionTerminal {
  /**
   * Opens a window that continues the conversation (`resume`: its file exists) and hands its row to `opened` before the
   * CLI is started in it. When it rejects, no window is left.
   */
  open(session: Session, server: ServerConfig, resume: boolean, opened: (windowId: number) => void): Promise<void>;
  /** Null when the window is gone. Rejects when that cannot be told. */
  find(server: ServerConfig, windowId: number): Promise<TerminalWindow | null>;
  /** Closes the window with what runs in it. Rejects when it is still there afterwards. */
  close(server: ServerConfig, windowId: number): Promise<void>;
}
