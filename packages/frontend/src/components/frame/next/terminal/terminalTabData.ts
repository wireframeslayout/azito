import { terminalTabId, type TerminalRef } from '../../../../lib/terminalRef';
import type { TabData } from '../tabs/tabTypes';

export function terminalTabData(ref: TerminalRef, projectId?: number): TabData['terminal'] {
  const { serverName, pane } = ref;
  const window = ref.kind === 'windowId' ? { windowId: ref.windowId } : { ref: ref.ref };
  return { serverName, pane, ...window, ...(projectId === undefined ? {} : { projectId }) };
}

export function terminalRefOfData({ serverName, pane, windowId, ref }: TabData['terminal']): TerminalRef {
  return windowId !== undefined
    ? { kind: 'windowId', serverName, windowId, pane }
    : { kind: 'ref', serverName, ref: ref!, pane };
}

export const terminalDataId = (data: TabData['terminal']): string => terminalTabId(terminalRefOfData(data));
