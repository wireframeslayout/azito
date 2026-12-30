import { useCallback, useEffect, useRef } from 'react';
import { useNavigate, useLocation } from 'react-router-dom';
import { useIsReadOnly } from '../../../../hooks/useAuthSelf';
import { useServerStatuses } from '../../../../hooks/useServerStatuses';
import { isGlobalPagePath, paths } from '../../../../paths';
import { fetchSessionsOrUndefined } from '../../../../lib/fetchServerSessions';
import { terminalTabId, type TerminalRef } from '../../../../lib/terminalRef';
import { muxKindOfServer, PENDING_TERMINAL_OPEN_TTL_MS, resolveTerminalOpen, type TerminalOpenTarget } from '../../../../lib/terminalTargetOpen';
import { panelDomId } from '../tabs/domIds';
import { focusWhenUsable } from '../tabs/focusWhenUsable';
import { terminalTabData } from './terminalTabData';

export interface TerminalRequest {
  target: TerminalOpenTarget;
  projectId?: number;
  /** Takes the place of the entry the request came in (its address asked for it). */
  replace?: boolean;
}

export interface TerminalRequests {
  open(request: TerminalRequest): void;
  /** Lets go of a request still being looked up: something newer was asked for. */
  drop(): void;
}

/** Undefined when `answer` has not come in time. */
const inTime = <T>(answer: Promise<T>): Promise<T | undefined> =>
  Promise.race([answer, new Promise<undefined>((resolve) => setTimeout(resolve, PENDING_TERMINAL_OPEN_TTL_MS))]);

/**
 * Asks the new screen for the tab of a terminal. `onHanded`: it has been asked, and has not taken it yet. `onUndecided`:
 * which pane is meant cannot be told here.
 */
export function useTerminalRequests(onHanded: (request: TerminalRequest) => void, onUndecided: (request: TerminalRequest) => void): TerminalRequests {
  const navigate = useNavigate();
  const location = useLocation();
  const { servers, serversLoaded, refresh } = useServerStatuses();
  const readOnly = useIsReadOnly();
  const latest = useRef(0);
  const current = useRef({ location, servers, serversLoaded, refresh, readOnly, onHanded, onUndecided });
  current.current = { location, servers, serversLoaded, refresh, readOnly, onHanded, onUndecided };
  useEffect(() => () => { latest.current += 1; }, []);

  const drop = useCallback(() => { latest.current += 1; }, []);
  const open = useCallback((request: TerminalRequest) => {
    const mine = ++latest.current;
    const { target, projectId } = request;
    const go = (ref: TerminalRef) => {
      const { pathname } = current.current.location;
      current.current.onHanded(request);
      navigate(isGlobalPagePath(pathname) ? paths.root() : pathname, {
        replace: request.replace,
        state: { openTab: { kind: 'terminal', data: terminalTabData(ref, projectId) } },
      });
      focusWhenUsable(() => document.getElementById(panelDomId('', terminalTabId(ref))));
    };
    if (target.windowId !== undefined) {
      go({ kind: 'windowId', serverName: target.serverName, windowId: target.windowId, pane: 1 });
      return;
    }
    // A `read` device asks for no listing, and so cannot tell which window a name means.
    if (current.current.readOnly) {
      current.current.onUndecided(request);
      return;
    }
    void (async () => {
      const listed = current.current.serversLoaded ? current.current.servers : await inTime(current.current.refresh().catch(() => undefined));
      const sessions = await inTime(fetchSessionsOrUndefined(target.serverName));
      if (mine !== latest.current) return;
      const resolution = resolveTerminalOpen(target, { muxKind: muxKindOfServer(listed ?? [], target.serverName), sessions });
      if (resolution.status === 'ready') go(resolution.ref);
      else current.current.onUndecided(request);
    })();
  }, [navigate]);

  return useRef({ open, drop }).current;
}
