import type { IMuxClient } from '../../tmux/IMuxClient';
import type { BlockedReason } from './ConfirmationGate';
import { ExecutionBlockedError } from './ExecutionBlockedError';

type Starts = (args: unknown[]) => boolean;

const never: Starts = () => false;
const always: Starts = () => true;
/** The folder a call opens a window or a pane in: its own `cwd`, or its program's. */
const FOLDER_OPTIONS: Readonly<Record<string, number>> = { openWorkspace: 2, openWindow: 3, openPaneInWindow: 2 };

function folderOf(method: string, args: unknown[]): string | null {
  const options = Object.hasOwn(FOLDER_OPTIONS, method) ? args[FOLDER_OPTIONS[method]] as { cwd?: string; program?: { cwd?: string } } | undefined : undefined;
  return options?.cwd ?? options?.program?.cwd ?? null;
}

const option = (index: number, key: string): Starts => (args) => (args[index] as Record<string, unknown> | undefined)?.[key] !== undefined;

/**
 * Which calls on a mux start a program or type into a pane. Every method of `IMuxClient` is listed, so a new one does not
 * compile until it is decided here.
 */
const MUX_METHODS: Record<keyof IMuxClient, Starts> = {
  kind: never, caps: never, supportsPaneLabels: never,
  listWorkspaces: never, listWorkspacesStrict: never, prepareWorkspace: never,
  openWorkspace: option(2, 'program'), openWindow: option(3, 'program'), openPaneInWindow: option(2, 'command'),
  closeWindow: never, closeWorkspace: never, renameWindowByRef: never, renameWorkspace: never, windowExists: never,
  focusWindow: never, resolveRef: never, labelWindowPanes: never, resolvePane: never, listPanesByRef: never,
  listAllPanes: never, refFromPaneHandle: never, locatePane: never, probePane: never, splitPaneByHandle: never,
  closePane: never, captureScreen: never,
  sendKeysToHandle: always, sendTextToHandle: always, pasteTextToHandle: always,
  panePidByHandle: never, paneCommandByHandle: never, startOutputStream: never, stopOutputStream: never,
  zoomPaneByHandle: never, unzoomPaneByHandle: never, isPaneInModeByHandle: never, cancelPaneModeByHandle: never,
  setPaneTitle: never, windowActivity: never, captureLayout: never, applyLayout: never, measurePanePids: never,
  openTerminal: never, installChangeHooks: never, uninstallChangeHooks: never,
};

/** `TmuxClient`'s own entries, which some routes call beside the interface. */
const TMUX_METHODS: Readonly<Record<string, Starts>> = {
  createSession: option(2, 'command'), sendLiteralText: always,
};

/**
 * The same client, refusing what starts or types while `blocked` gives a reason, and what would open in a folder
 * `assertStays` refuses. The check sits where every start and
 * every keystroke of the hub goes through, so a route or a service that is not listed anywhere else is still held back.
 * The client's own internal calls are not affected.
 */
export function guardMuxClient<T extends object>(
  client: T, blocked: () => BlockedReason | null, assertStays: (serverName: string, folder: string) => void,
): T {
  const rules: Readonly<Record<string, Starts>> = { ...MUX_METHODS, ...TMUX_METHODS };
  return new Proxy(client, {
    get(target, property) {
      const value = Reflect.get(target, property, target) as unknown;
      if (typeof value !== 'function') return value;
      const starts = typeof property === 'string' && Object.hasOwn(rules, property) ? rules[property] : never;
      return (...args: unknown[]) => {
        const reason = starts(args) ? blocked() : null;
        // Rejected, not thrown: every one of these returns a promise.
        if (reason) return Promise.reject(new ExecutionBlockedError(reason));
        const folder = typeof property === 'string' ? folderOf(property, args) : null;
        if (folder !== null) {
          try {
            assertStays((args[0] as { name: string }).name, folder);
          } catch (err) {
            return Promise.reject(err);
          }
        }
        return Reflect.apply(value, target, args) as unknown;
      };
    },
  });
}
