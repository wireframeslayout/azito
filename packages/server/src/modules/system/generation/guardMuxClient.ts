import type { IMuxClient } from '../../tmux/IMuxClient';
import type { BlockedReason } from './ConfirmationGate';
import { ExecutionBlockedError } from './ExecutionBlockedError';

type Starts = (args: unknown[]) => boolean;

const never: Starts = () => false;
const always: Starts = () => true;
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
 * The same client, refusing what starts or types while `blocked` gives a reason. The check sits where every start and
 * every keystroke of the hub goes through, so a route or a service that is not listed anywhere else is still held back.
 * The client's own internal calls are not affected.
 */
export function guardMuxClient<T extends object>(client: T, blocked: () => BlockedReason | null): T {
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
        return Reflect.apply(value, target, args) as unknown;
      };
    },
  });
}
