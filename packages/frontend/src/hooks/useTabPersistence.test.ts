import { describe, it, expect } from 'vitest';
import { stripDirty, normalizeLegacyTabs, migrateTerminalTabs, serverResolvedTerminalTab, nextActiveTabIdAfterDrop, type PersistedTab } from './useTabPersistence';
import type { Session } from '../pages/workspace/types';
import { legacyTargetWsParams } from '../lib/terminalRef';

// useTabPersistence itself can't be unit-tested here (it's a React hook, and this
// project's vitest config runs in a plain 'node' environment with no jsdom or
// @testing-library/react — see paneLayoutTree.test.ts for the same precedent), so
// these tests exercise the pure hydration/normalization logic the hook relies on
// directly.

function makeTab(overrides: Partial<PersistedTab> = {}): PersistedTab {
  return { id: 'file:local:/tmp/a.ts', type: 'file', label: 'a.ts', ...overrides };
}

describe('stripDirty', () => {
  it('removes the dirty field when present', () => {
    const tab = makeTab({ dirty: true });
    const result = stripDirty(tab);
    expect('dirty' in result).toBe(false);
    expect(result).toEqual(makeTab());
  });

  it('returns the same object reference when dirty is absent (no unnecessary allocation)', () => {
    const tab = makeTab();
    expect(stripDirty(tab)).toBe(tab);
  });

  it('strips dirty: false the same as dirty: true', () => {
    const tab = makeTab({ dirty: false });
    expect('dirty' in stripDirty(tab)).toBe(false);
  });
});

// Review Minor 4: `dirty` used to be serialized to localStorage verbatim despite its
// field comment claiming otherwise, so a reload could resurrect a stale "unsaved
// changes" flag from a previous session and trigger false close/beforeunload
// warnings. normalizeLegacyTabs runs on every hydration path (both the direct
// localStorage read and the legacy per-project migration path), so asserting it
// strips `dirty` covers the actual bug regardless of which path a given user's
// stored data takes.
describe('normalizeLegacyTabs — dirty flag hydration (Issue #27 review Minor 4)', () => {
  it('strips a dirty flag left over from a previous session', () => {
    const persisted: PersistedTab[] = [makeTab({ dirty: true })];
    const [result] = normalizeLegacyTabs(persisted);
    expect(result.dirty).toBeUndefined();
    expect('dirty' in result).toBe(false);
  });

  it('leaves other fields untouched while stripping dirty', () => {
    const persisted: PersistedTab[] = [
      makeTab({ dirty: true, pinned: true, filePath: '/tmp/a.ts', line: 42 }),
    ];
    const [result] = normalizeLegacyTabs(persisted);
    expect(result).toEqual(makeTab({ pinned: true, filePath: '/tmp/a.ts', line: 42 }));
  });

  it('is a no-op for tabs that never carried a dirty flag', () => {
    const persisted: PersistedTab[] = [makeTab()];
    expect(normalizeLegacyTabs(persisted)).toEqual(persisted);
  });
});

// 5-B: legacy `terminal:<server>/<target>` ids are rewritten to the TerminalRef form once the
// sessions of the tab's server are known. The hook calls migrateTerminalTabs from
// migrateLegacyTerminalTabIds (wired in Workspace on every sessionData change), so the pure
// function is what decides "migrate now" vs "wait for data".
describe('migrateTerminalTabs — legacy terminal tab ids (stage 5-B)', () => {
  const sessions: Session[] = [{
    name: 'azito',
    windows: [
      { index: 1, name: 'win--abc', ref: JSON.stringify({ kind: 'tmux', workspace: 'azito', window: 'win--abc' }), windowId: 695, panes: [] },
      { index: 2, name: 'orphan', ref: JSON.stringify({ kind: 'tmux', workspace: 'azito', window: 'orphan' }), windowId: null, panes: [] },
    ],
  }] as unknown as Session[];

  it('rewrites a registered window to the windowId form and keeps the pane ordinal', () => {
    const tab = makeTab({ id: 'terminal:local/azito:win--abc.2', type: 'terminal', serverName: 'local', target: 'azito:win--abc.2' });
    const { tabs, changed } = migrateTerminalTabs([tab], new Map([['local', sessions]]), () => true);
    expect(changed).toBe(true);
    expect(tabs[0].id).toBe('terminal:local::w695.2');
    expect(tabs[0].terminalRef).toEqual({ kind: 'windowId', serverName: 'local', windowId: 695, pane: 2 });
  });

  it('falls back to the ref form for a live but unregistered window', () => {
    const tab = makeTab({ id: 'terminal:local/azito:orphan.1', type: 'terminal', serverName: 'local', target: 'azito:orphan.1' });
    const { tabs } = migrateTerminalTabs([tab], new Map([['local', sessions]]), () => true);
    expect(tabs[0].terminalRef).toEqual({ kind: 'ref', serverName: 'local', ref: JSON.stringify({ kind: 'tmux', workspace: 'azito', window: 'orphan' }), pane: 1 });
    expect(tabs[0].id.startsWith('terminal:local::ref:')).toBe(true);
  });

  it('leaves a tab untouched while its server\'s sessions are not fetched yet', () => {
    const tab = makeTab({ id: 'terminal:server007/azito:win--x.1', type: 'terminal', serverName: 'server007', target: 'azito:win--x.1' });
    const { tabs, changed } = migrateTerminalTabs([tab], new Map([['local', sessions]]), () => true);
    expect(changed).toBe(false);
    expect(tabs[0]).toBe(tab);
  });

  it('keeps a server-resolved tab whose window the sessions do not list, instead of dropping it', () => {
    const tab = makeTab({ id: 'terminal:misao/ws:ghost.1', type: 'terminal', serverName: 'misao', target: 'ws:ghost', resolveOnServer: true });
    const plain = makeTab({ id: 'terminal:misao/ws:ghost2.1', type: 'terminal', serverName: 'misao', target: 'ws:ghost2' });
    const { tabs, dropped } = migrateTerminalTabs([tab, plain], new Map([['misao', []]]), () => false);
    expect(dropped.has(tab.id)).toBe(false);
    expect(dropped.has(plain.id)).toBe(true);
    expect(tabs).toContain(tab);
  });

  it('is a no-op for tabs that already carry a TerminalRef or are not terminals', () => {
    const done = makeTab({ id: 'terminal:local::w695.1', type: 'terminal', serverName: 'local', terminalRef: { kind: 'windowId', serverName: 'local', windowId: 695, pane: 1 } });
    const file = makeTab();
    const { tabs, changed } = migrateTerminalTabs([done, file], new Map([['local', sessions]]), () => true);
    expect(changed).toBe(false);
    expect(tabs[0]).toBe(done);
    expect(tabs[1]).toBe(file);
  });
});

// rc.6 regression: ObjectsSidebar handed a WindowItem object to connectPane as `windowId`,
// persisting `terminal:<server>::w[object Object].1`. Such a tab reconnects to /ws forever on
// every page, so hydration must repair (when `target` is a real tmux target) or drop it.
describe('normalizeLegacyTabs — broken windowId tabs (rc.6 regression)', () => {
  it('drops a tab whose id and target were both built from an object windowId', () => {
    const broken = makeTab({
      id: 'terminal:server007::w[object Object].1', type: 'terminal', serverName: 'server007', target: 'w[object Object]',
      terminalRef: { kind: 'windowId', serverName: 'server007', windowId: { id: 729 } as unknown as number, pane: 1 },
    });
    expect(normalizeLegacyTabs([broken, makeTab()])).toEqual([makeTab()]);
  });

  it('repairs a tab from its tmux target when one was persisted', () => {
    const broken = makeTab({
      id: 'terminal:server007::w[object Object].1', type: 'terminal', serverName: 'server007', target: 'azito:win--qvp6.1',
      terminalRef: { kind: 'windowId', serverName: 'server007', windowId: { id: 729 } as unknown as number, pane: 1 },
    });
    const [tab] = normalizeLegacyTabs([broken]);
    // Rebuilt in legacy form: migrateTerminalTabs resolves it against the server's sessions.
    expect(tab.terminalRef).toBeUndefined();
    expect(tab.id).toBe('terminal:server007/azito:win--qvp6.1');
  });

  it('leaves a healthy windowId tab alone', () => {
    const ok = makeTab({ id: 'terminal:server007::w729.1', type: 'terminal', serverName: 'server007', terminalRef: { kind: 'windowId', serverName: 'server007', windowId: 729, pane: 1 } });
    expect(normalizeLegacyTabs([ok])).toEqual([ok]);
  });
});

describe('migrateTerminalTabs — id map, collisions and non-tmux servers', () => {
  const sessions: Session[] = [{
    name: 'azito',
    windows: [{ index: 1, name: 'win--abc', ref: JSON.stringify({ kind: 'tmux', workspace: 'azito', window: 'win--abc' }), windowId: 695, panes: [] }],
  }] as unknown as Session[];
  const legacy = (target: string) => makeTab({ id: `terminal:local/${target}`, type: 'terminal', serverName: 'local', target });
  const healthy = makeTab({ id: 'terminal:local::w695.1', type: 'terminal', serverName: 'local', terminalRef: { kind: 'windowId', serverName: 'local', windowId: 695, pane: 1 } });

  it('returns the old to new id map', () => {
    const r = migrateTerminalTabs([legacy('azito:win--abc.1')], new Map([['local', sessions]]), () => true);
    expect([...r.idMap]).toEqual([['terminal:local/azito:win--abc.1', 'terminal:local::w695.1']]);
  });

  it('keeps the healthy tab and reconnects it when a migrated tab collides with it', () => {
    const r = migrateTerminalTabs([legacy('azito:win--abc.1'), healthy], new Map([['local', sessions]]), () => true);
    expect(r.tabs).toHaveLength(1);
    expect(r.tabs[0]).toMatchObject({ id: 'terminal:local::w695.1', reconnectKey: 1 });
    expect(r.idMap.get('terminal:local/azito:win--abc.1')).toBe('terminal:local::w695.1');
  });

  it('drops a tab whose window is not listed on a non-tmux server instead of guessing a tmux ref', () => {
    const r = migrateTerminalTabs([legacy('s:w_01HZZ.1')], new Map([['local', sessions]]), () => false);
    expect(r.changed).toBe(true);
    expect(r.tabs).toHaveLength(0);
  });

  it('reports the dropped ids', () => {
    const r = migrateTerminalTabs([legacy('s:w_01HZZ.1')], new Map([['local', sessions]]), () => false);
    expect([...r.dropped]).toEqual(['terminal:local/s:w_01HZZ.1']);
  });

  it('waits (leaves the tab alone) while the server runtime is unknown', () => {
    const tab = legacy('s:w_01HZZ.1');
    const r = migrateTerminalTabs([tab], new Map([['local', sessions]]), () => undefined);
    expect(r.changed).toBe(false);
    expect(r.tabs[0]).toBe(tab);
  });

  it('still falls back to a tmux ref on a tmux server', () => {
    const r = migrateTerminalTabs([legacy('azito:gone')], new Map([['local', sessions]]), () => true);
    expect(r.tabs[0].terminalRef?.kind).toBe('ref');
  });

  it('keeps a tab that names a pane number of an unlisted window as it is: the server resolves the target', () => {
    const tab = legacy('azito:gone.1');
    expect(migrateTerminalTabs([tab], new Map([['local', sessions]]), () => true)).toMatchObject({ changed: false, tabs: [tab] });
  });
});

describe('normalizeLegacyTabs — repaired pane ordinal', () => {
  it('takes the pane from the target suffix when the broken ref carries none', () => {
    const broken = makeTab({ id: 'terminal:local::w[object Object].1', type: 'terminal', serverName: 'local', target: 'azito:win.3' });
    expect(normalizeLegacyTabs([broken])[0].id).toBe('terminal:local/azito:win.3');
  });
});

describe('nextActiveTabIdAfterDrop', () => {
  it('resolves a neighbour renamed by the same migration to its new id', () => {
    const dropped = makeTab({ id: 'terminal:local/s:w_1.1', type: 'terminal', serverName: 'local' });
    const renamed = makeTab({ id: 'terminal:local/azito:win.1', type: 'terminal', serverName: 'local' });
    const migrated = [makeTab({ id: 'terminal:local::w7.1', type: 'terminal', serverName: 'local' })];
    const idMap = new Map([[renamed.id, 'terminal:local::w7.1']]);
    expect(nextActiveTabIdAfterDrop([dropped, renamed], migrated, idMap, dropped.id)).toBe('terminal:local::w7.1');
  });

  it('falls back to the previous tab, then null', () => {
    const a = makeTab({ id: 'a' });
    const dropped = makeTab({ id: 'b' });
    expect(nextActiveTabIdAfterDrop([a, dropped], [a], new Map(), 'b')).toBe('a');
    expect(nextActiveTabIdAfterDrop([dropped], [], new Map(), 'b')).toBeNull();
  });
});

describe('serverResolvedTerminalTab', () => {
  it('keeps the pane in target so the target-only connection reaches that pane', () => {
    const tab = serverResolvedTerminalTab('misao', 'ws:ghost.2');
    expect(tab).toMatchObject({ id: 'terminal:misao/ws:ghost.2', target: 'ws:ghost.2', resolveOnServer: true });
    expect(legacyTargetWsParams('misao', tab.target!, 80, 24)).toMatchObject({ target: 'ws:ghost', pane: '2' });
    expect(serverResolvedTerminalTab('misao', 'ws:ghost').target).toBe('ws:ghost');
  });
});
