// The pane a saved layout names, in a window whose tmux numbering may differ from the one it was saved on.
import { describe, expect, it } from 'vitest';
import { findPaneLayoutMatch } from './WindowSessionResolver';

const saved = (base: number) => ({
  layout: '',
  panes: [0, 1].map((i) => ({ index: base + i, command: null, workingDirectory: null, title: null, ...(i === 1 ? { agentSessionId: 'second' } : {}) })),
});
const live = (base: number) => [0, 1].map((i) => ({ paneIndex: base + i, paneId: `%${i + 1}` })) as Parameters<typeof findPaneLayoutMatch>[1];

describe('findPaneLayoutMatch', () => {
  it.each([[0, 0], [0, 1], [1, 0], [1, 1]])('finds the second saved pane: saved from %i, live from %i', (savedBase, liveBase) => {
    expect(findPaneLayoutMatch(saved(savedBase), live(liveBase), 'second', 'claude')).toBe('%2');
  });
});
