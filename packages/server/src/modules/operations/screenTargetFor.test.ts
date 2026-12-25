import { describe, expect, it } from 'vitest';
import { muxPaneIndex } from '@azito/shared';
import { screenTargetFor } from './AgentActivityMonitor';

// The `.N` of a stored target is tmux's own pane number; a screen is read by the pane's ordinal.
describe.each([0, 1])('the pane whose screen is read, with pane-base-index %i', (base) => {
  const window = { tmuxTarget: 'main:own', muxRef: { kind: 'tmux', workspace: 'main', window: 'own' } } as never;
  const live = { panes: [{ index: base, ordinal: 1 }, { index: base + 1, ordinal: 2 }] } as never;

  it.each([1, 2])('is pane %i for its number', (ordinal) => {
    expect(screenTargetFor(window, live, muxPaneIndex(base + ordinal - 1))).toMatchObject({ ordinal });
  });

  it('is the first one when the target names none, and nothing for a number no pane has', () => {
    expect(screenTargetFor(window, live, null)).toMatchObject({ ordinal: 1 });
    expect(screenTargetFor(window, live, muxPaneIndex(9))).toBeNull();
  });
});
