import { describe, it, expect } from 'vitest';
import { paneDisplayName, resolveActivePane, checkWindowExists, resolveActivePaneByRef } from './tmuxPane';
import type { TerminalRef } from './terminalRef';
import type { Session } from '../pages/workspace/types';

describe('paneDisplayName', () => {
  it('returns title when different from command', () => {
    expect(paneDisplayName({ title: 'implementing-default', command: 'claude' })).toBe('implementing-default');
  });

  it('returns command when title equals command', () => {
    expect(paneDisplayName({ title: 'bash', command: 'bash' })).toBe('bash');
  });

  it('returns command when title is empty', () => {
    expect(paneDisplayName({ title: '', command: 'zsh' })).toBe('zsh');
  });
});

describe('resolveActivePane', () => {
  const sessions: Session[] = [
    {
      name: 'main',
      windows: [
        {
          index: 0,
          name: 'editor',
          ref: '{"kind":"tmux","workspace":"main","window":"editor"}',
          windowId: null,
          panes: [
            { index: 0 as never, ordinal: 1, title: 'vim', command: 'vim', width: 80, height: 24, active: false },
            { index: 1 as never, ordinal: 2, title: 'implementing-default', command: 'claude', width: 80, height: 24, active: true },
          ],
        },
        {
          index: 1,
          name: 'shell',
          ref: '{"kind":"tmux","workspace":"main","window":"shell"}',
          windowId: null,
          panes: [
            { index: 0 as never, ordinal: 1, title: 'bash', command: 'bash', width: 80, height: 24, active: true },
          ],
        },
      ],
    },
  ];

  it('resolves active pane by window name', () => {
    const pane = resolveActivePane(sessions, 'main:editor');
    expect(pane).toEqual(sessions[0].windows[0].panes[1]);
  });

  it('resolves active pane by window index', () => {
    const pane = resolveActivePane(sessions, 'main:0');
    expect(pane).toEqual(sessions[0].windows[0].panes[1]);
  });

  it('resolves with pane index suffix', () => {
    const pane = resolveActivePane(sessions, 'main:editor.0');
    expect(pane).toEqual(sessions[0].windows[0].panes[1]);
  });

  it('returns null for unknown session', () => {
    expect(resolveActivePane(sessions, 'unknown:editor')).toBeNull();
  });

  it('returns null for unknown window', () => {
    expect(resolveActivePane(sessions, 'main:nonexistent')).toBeNull();
  });

  it('returns null for target without colon', () => {
    expect(resolveActivePane(sessions, 'main')).toBeNull();
  });

  it('falls back to pane index when no active pane', () => {
    const noActive: Session[] = [{
      name: 's',
      windows: [{
        index: 0,
        name: 'w',
        ref: '{"kind":"tmux","workspace":"s","window":"w"}',
        windowId: null,
        panes: [
          { index: 0 as never, ordinal: 1, title: 'a', command: 'a', width: 80, height: 24, active: false },
          { index: 1 as never, ordinal: 2, title: 'b', command: 'b', width: 80, height: 24, active: false },
        ],
      }],
    }];
    const pane = resolveActivePane(noActive, 's:w.1');
    expect(pane).toEqual(noActive[0].windows[0].panes[1]);
  });

  it('handles window name containing a dot', () => {
    const dotName: Session[] = [{
      name: 's',
      windows: [{
        index: 0,
        name: 'foo.1',
        ref: '{"kind":"tmux","workspace":"s","window":"foo.1"}',
        windowId: null,
        panes: [
          { index: 0 as never, ordinal: 1, title: 'dotted', command: 'bash', width: 80, height: 24, active: true },
        ],
      }],
    }];
    const pane = resolveActivePane(dotName, 's:foo.1');
    expect(pane).toEqual(dotName[0].windows[0].panes[0]);
  });

  it('does not reinterpret ".N" as a pane suffix when the raw target matches a dotted window name', () => {
    // Regression: "foo.1" is a real window name here, resolved via the raw-target match. A
    // pane happening to have index 1 must not be selected just because the raw target ends
    // in ".1" — the trailing ".N" pane-suffix reinterpretation only applies to the
    // stripped-fallback resolution path.
    const dotName: Session[] = [{
      name: 's',
      windows: [{
        index: 0,
        name: 'foo.1',
        ref: '{"kind":"tmux","workspace":"s","window":"foo.1"}',
        windowId: null,
        panes: [
          { index: 0 as never, ordinal: 1, title: 'first', command: 'bash', width: 80, height: 24, active: false },
          { index: 1 as never, ordinal: 2, title: 'second', command: 'bash', width: 80, height: 24, active: false },
        ],
      }],
    }];
    const pane = resolveActivePane(dotName, 's:foo.1');
    expect(pane).toEqual(dotName[0].windows[0].panes[0]);
  });

  it('falls back to first pane when no active and no pane index', () => {
    const noActive: Session[] = [{
      name: 's',
      windows: [{
        index: 0,
        name: 'w',
        ref: '{"kind":"tmux","workspace":"s","window":"w"}',
        windowId: null,
        panes: [
          { index: 0 as never, ordinal: 1, title: 'first', command: 'bash', width: 80, height: 24, active: false },
        ],
      }],
    }];
    const pane = resolveActivePane(noActive, 's:w');
    expect(pane).toEqual(noActive[0].windows[0].panes[0]);
  });
});

describe('checkWindowExists', () => {
  const sessions: Session[] = [{
    name: 'azito',
    windows: [
      {
        index: 0,
        name: 'main',
        ref: '{"kind":"tmux","workspace":"azito","window":"main"}',
        windowId: 42,
        panes: [
          { index: 0 as never, ordinal: 1, title: 'bash', command: 'bash', width: 80, height: 24, active: true },
          { index: 1 as never, ordinal: 2, title: 'vim', command: 'vim', width: 80, height: 24, active: false },
        ],
      },
      {
        index: 1,
        name: 'editor',
        ref: '{"kind":"tmux","workspace":"azito","window":"editor"}',
        windowId: null,
        panes: [
          { index: 0 as never, ordinal: 1, title: 'code', command: 'code', width: 80, height: 24, active: true },
        ],
      },
    ],
  }];

  describe('windowId ref', () => {
    it('finds window and pane by windowId', () => {
      const ref: TerminalRef = { kind: 'windowId', serverName: 'srv', windowId: 42, pane: 1 };
      expect(checkWindowExists(sessions, ref, '')).toEqual({ found: true, paneFound: true });
    });

    it('reports pane missing when pane index does not exist', () => {
      const ref: TerminalRef = { kind: 'windowId', serverName: 'srv', windowId: 42, pane: 9 };
      expect(checkWindowExists(sessions, ref, '')).toEqual({ found: true, paneFound: false });
    });

    it('reports not found when windowId is absent', () => {
      const ref: TerminalRef = { kind: 'windowId', serverName: 'srv', windowId: 999, pane: 0 };
      expect(checkWindowExists(sessions, ref, '')).toEqual({ found: false, paneFound: false });
    });
  });

  describe('window without panes (misao)', () => {
    const empty: Session[] = [{ name: 'default', windows: [{ index: 1, name: 'main', ref: '{"kind":"misao","workspace":"default","window":"w_x"}', windowId: null, panes: [] }] }];

    it('is not a missing pane: the terminal socket reports an empty window itself', () => {
      const ref: TerminalRef = { kind: 'ref', serverName: 'srv', ref: empty[0].windows[0].ref, pane: 1 };
      expect(checkWindowExists(empty, ref, '')).toEqual({ found: true, paneFound: true });
    });
  });

  describe('ref (mux)', () => {
    it('finds window by ref string', () => {
      const ref: TerminalRef = { kind: 'ref', serverName: 'srv', ref: '{"kind":"tmux","workspace":"azito","window":"main"}', pane: 1 };
      expect(checkWindowExists(sessions, ref, '')).toEqual({ found: true, paneFound: true });
    });

    it('reports not found for mismatched ref', () => {
      const ref: TerminalRef = { kind: 'ref', serverName: 'srv', ref: '{"kind":"tmux","workspace":"azito","window":"gone"}', pane: 0 };
      expect(checkWindowExists(sessions, ref, '')).toEqual({ found: false, paneFound: false });
    });
  });

  describe('legacy (no terminalRef)', () => {
    it('finds window by target string', () => {
      expect(checkWindowExists(sessions, undefined, 'azito:main.0')).toEqual({ found: true, paneFound: true });
    });

    it('reports not found for unknown session', () => {
      expect(checkWindowExists(sessions, undefined, 'unknown:main')).toEqual({ found: false, paneFound: false });
    });

    it('reports not found for target without colon', () => {
      expect(checkWindowExists(sessions, undefined, 'nocolon')).toEqual({ found: false, paneFound: false });
    });

    it('reports pane missing for non-existent pane index', () => {
      expect(checkWindowExists(sessions, undefined, 'azito:main.9')).toEqual({ found: true, paneFound: false });
    });
  });
});

describe('resolveActivePaneByRef', () => {
  const sessions: Session[] = [{
    name: 'azito',
    windows: [{
      index: 0,
      name: 'main',
      ref: '{"kind":"tmux","workspace":"azito","window":"main"}',
      windowId: 42,
      panes: [
        { index: 0 as never, ordinal: 1, title: 'bash', command: 'bash', width: 80, height: 24, active: false },
        { index: 1 as never, ordinal: 2, title: 'vim', command: 'vim', width: 80, height: 24, active: true },
      ],
    }],
  }];

  it('returns the active pane via windowId ref', () => {
    const ref: TerminalRef = { kind: 'windowId', serverName: 'srv', windowId: 42, pane: 1 };
    expect(resolveActivePaneByRef(sessions, ref)).toEqual(sessions[0].windows[0].panes[1]);
  });

  it('returns the active pane via mux ref', () => {
    const ref: TerminalRef = { kind: 'ref', serverName: 'srv', ref: '{"kind":"tmux","workspace":"azito","window":"main"}', pane: 1 };
    expect(resolveActivePaneByRef(sessions, ref)).toEqual(sessions[0].windows[0].panes[1]);
  });

  it('falls back to ref.pane when no active pane', () => {
    const noActive: Session[] = [{
      name: 'azito',
      windows: [{
        index: 0,
        name: 'main',
        ref: '{"kind":"tmux","workspace":"azito","window":"main"}',
        windowId: 42,
        panes: [
          { index: 0 as never, ordinal: 1, title: 'bash', command: 'bash', width: 80, height: 24, active: false },
          { index: 1 as never, ordinal: 2, title: 'vim', command: 'vim', width: 80, height: 24, active: false },
        ],
      }],
    }];
    const ref: TerminalRef = { kind: 'windowId', serverName: 'srv', windowId: 42, pane: 2 };
    expect(resolveActivePaneByRef(noActive, ref)).toEqual(noActive[0].windows[0].panes[1]);
  });

  it('returns null for non-existent window', () => {
    const ref: TerminalRef = { kind: 'windowId', serverName: 'srv', windowId: 999, pane: 0 };
    expect(resolveActivePaneByRef(sessions, ref)).toBeNull();
  });
});
