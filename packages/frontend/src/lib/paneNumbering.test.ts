// A terminal ref names a pane by its ordinal; tmux's own number starts at 0 with a default configuration and at 1 with
// `pane-base-index 1`. The screen must behave the same with either.
import { describe, expect, it } from 'vitest';
import { formatMuxRef } from '@azito/shared';
import { migrateTerminalTabs } from '../hooks/useTabPersistence';
import type { Session } from '../pages/workspace/types';
import { resolveTerminalTarget, terminalRefFromTarget, terminalTabId, type TerminalRef } from './terminalRef';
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
    const active = (ordinal: number) => plan.panes.map((row) => isTerminalTabActive(terminalTabId(terminal(ordinal)), 's', row.target, 'pane', 7));
    expect(active(1)).toEqual([true, false]);
    expect(active(2)).toEqual([false, true]);
    expect(plan.panes.map((row) => row.menuPaneTarget)).toEqual([target(1), target(2)]);
  });

  it.each([1, 2])('opens a saved tab of pane %i as it did', (ordinal) => {
    const saved = { id: `terminal:s/main:own.${ordinal}`, type: 'terminal' as const, label: 'own', serverName: 's', target: `main:own.${ordinal}` };
    const { tabs } = migrateTerminalTabs([saved], new Map([['s', sessions]]), () => true);
    expect(tabs[0]).toMatchObject({ id: terminalTabId(terminal(ordinal)), terminalRef: terminal(ordinal) });
  });

  it('opens a saved tab written with tmux’s pane 0 on its first pane', () => {
    const saved = { id: 'terminal:s/main:own.0', type: 'terminal' as const, label: 'own', serverName: 's', target: 'main:own.0' };
    const { tabs } = migrateTerminalTabs([saved], new Map([['s', sessions]]), () => true);
    expect(tabs[0]).toMatchObject({ terminalRef: terminal(1) });
  });
});
