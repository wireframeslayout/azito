import { expect, it } from 'vitest';
import { formatMuxRef } from '@azito/shared';
import { openTargetOfRef } from './terminalTargetOpen';

it('opens by the windowId when the ref has one', () => {
  expect(openTargetOfRef({ kind: 'windowId', serverName: 'local', windowId: 4, pane: 1 }))
    .toEqual({ serverName: 'local', windowId: 4, target: '' });
});

it('gives the target a tmux ref names', () => {
  const ref = formatMuxRef({ kind: 'tmux', workspace: 's', window: '1' });
  expect(openTargetOfRef({ kind: 'ref', serverName: 'local', ref, pane: 1 })).toEqual({ serverName: 'local', target: 's:1' });
});

it('refuses a ref no target can be derived from', () => {
  const ref = formatMuxRef({ kind: 'misao', workspace: 's', window: 'w_01J8ZK3M5N7P9Q2R4S6T8V0WXY' });
  expect(() => openTargetOfRef({ kind: 'ref', serverName: 'local', ref, pane: 1 })).toThrow('No target');
});
