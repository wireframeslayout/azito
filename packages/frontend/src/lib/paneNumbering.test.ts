// A terminal ref names a pane by its ordinal; tmux's own number starts at 0 with a default configuration and at 1 with
// `pane-base-index 1`. The screen must behave the same with either.
import { describe, expect, it } from 'vitest';
import { formatMuxRef } from '@azito/shared';
import { migrateTerminalTabs, normalizeLegacyTabId, normalizeLegacyTabs, serverResolvedTerminalTab, type PersistedTab } from '../hooks/useTabPersistence';
import type { Session } from '../pages/workspace/types';
import { resolveTerminalRefFromTarget, resolveTerminalTarget, terminalRefFromTabTarget, terminalRefFromTarget, terminalTabId, type TerminalRef } from './terminalRef';
import { checkWindowExists, findPaneHandle, resolveActivePane, resolveActivePaneByRef } from './tmuxPane';
import { isTerminalTabActive } from './windowMatch';
import { planWindowRow } from './windowRowPlan';

describe.each([0, 1])('tmux with pane-base-index %i', (base) => {
  const ref = formatMuxRef({ kind: 'tmux', workspace: 'main', window: 'own' });
  const pane = (ordinal: number) => ({
    index: (base + ordinal - 1) as never, ordinal, handle: `%${ordinal}`, title: `p${ordinal}`, command: 'bash', width: 80, height: 24, active: false,
  });
  const sessions: Session[] = [{ name: 'main', kind: 'tmux', windows: [{ index: 1, name: 'own', ref, windowId: 7, panes: [pane(1), pane(2)] }] }];
  const terminal = (ordinal: number): TerminalRef => ({ kind: 'windowId', serverName: 's', windowId: 7, pane: ordinal });
  const target = (ordinal: number) => `main:own.${base + ordinal - 1}`;

  it.each([1, 2])('finds pane %i of a ref, and no pane past the last', (ordinal) => {
    expect(checkWindowExists(sessions, terminal(ordinal), '')).toEqual({ found: true, paneFound: true });
    expect(findPaneHandle(sessions, terminal(ordinal))).toBe(`%${ordinal}`);
    expect(resolveActivePaneByRef(sessions, terminal(ordinal))?.handle).toBe(`%${ordinal}`);
    expect(checkWindowExists(sessions, terminal(3), '').paneFound).toBe(false);
  });

  it.each([1, 2])('writes pane %i into a tmux target with its number, and reads it back', (ordinal) => {
    expect(resolveTerminalTarget(terminal(ordinal), sessions)).toBe(target(ordinal));
    expect(resolveActivePane(sessions, target(ordinal))?.handle).toBe(`%${ordinal}`);
    expect(checkWindowExists(sessions, undefined, target(ordinal)).paneFound).toBe(true);
    expect(terminalRefFromTarget('s', target(ordinal), { sessions, muxKind: 'tmux' })).toEqual(terminal(ordinal));
  });

  it('takes a target without a pane as the first one', () => {
    expect(terminalRefFromTarget('s', 'main:own', { sessions, muxKind: 'tmux' })).toEqual(terminal(1));
  });

  it('marks the row of the pane the active tab shows', () => {
    const plan = planWindowRow({ id: 7, serverName: 's', tmuxTarget: 'main:own', muxRef: { kind: 'tmux', workspace: 'main', window: 'own' } } as never, sessions);
    if (plan.kind !== 'multi') throw new Error(plan.kind);
    const active = (ordinal: number) => plan.panes.map((row) => isTerminalTabActive(terminalTabId(terminal(ordinal)), 's', row.target, { ordinal: row.ordinal }, 7));
    expect(active(1)).toEqual([true, false]);
    expect(active(2)).toEqual([false, true]);
    expect(plan.panes.map((row) => row.menuPaneTarget)).toEqual([target(1), target(2)]);
  });

  const migrated = (tab: PersistedTab) => migrateTerminalTabs([tab], new Map([['s', sessions]]), () => true).tabs[0];

  it.each([1, 2])('a tab the server resolves keeps meaning pane %i once it is a ref', (ordinal) => {
    const tab = serverResolvedTerminalTab('s', target(ordinal));
    // What the tab shows before the migration and after it.
    expect(terminalRefFromTabTarget('s', tab.target!, { sessions, muxKind: 'tmux' })).toEqual(terminal(ordinal));
    expect(migrated(JSON.parse(JSON.stringify(tab)) as PersistedTab)).toMatchObject({ id: terminalTabId(terminal(ordinal)), terminalRef: terminal(ordinal) });
  });

  it('a tab the server resolves without a pane number means the first pane', () => {
    expect(migrated(serverResolvedTerminalTab('s', 'main:own'))).toMatchObject({ terminalRef: terminal(1) });
  });

  it.each([1, 2])('opens a saved tab written with the number of pane %i on that pane', (ordinal) => {
    const saved = { id: `terminal:s/${target(ordinal)}`, type: 'terminal' as const, label: 'own', serverName: 's', target: target(ordinal) };
    expect(migrated(saved)).toMatchObject({ id: terminalTabId(terminal(ordinal)), terminalRef: terminal(ordinal) });
  });

  it('does not take a number for an ordinal before the window is listed', () => {
    for (const listed of [undefined, []]) {
      expect(resolveTerminalRefFromTarget('s', target(2), { sessions: listed, muxKind: 'tmux' })).toEqual({ status: 'wait' });
    }
  });

  it.each([1, 2])('writes the number of pane %i into the target of a ref-form terminal', (ordinal) => {
    expect(resolveTerminalTarget({ kind: 'ref', serverName: 's', ref, pane: ordinal }, sessions)).toBe(target(ordinal));
  });

  it.each([1, 2])('a row of pane %i hands on a target that opens that pane', (ordinal) => {
    const plan = planWindowRow({ id: 7, serverName: 's', tmuxTarget: 'main:own', muxRef: { kind: 'tmux', workspace: 'main', window: 'own' } } as never, sessions);
    if (plan.kind !== 'multi') throw new Error(plan.kind);
    expect(terminalRefFromTarget('s', plan.panes[ordinal - 1].target, { sessions, muxKind: 'tmux' })).toEqual(terminal(ordinal));
  });

  it('keeps a tab saved with pane 0 (an earlier sidebar tree on a tmux numbering from 0) as the first pane', () => {
    const ref = terminal(1);
    const saved = { id: 'terminal:s::w7.0', type: 'terminal' as const, label: 'own', serverName: 's', target: 'w7', terminalRef: { ...ref, pane: 0 } };
    expect(normalizeLegacyTabs([saved])).toMatchObject([{ id: terminalTabId(ref), terminalRef: ref }]);
    expect(normalizeLegacyTabId(saved.id)).toBe(terminalTabId(ref));
  });
});
