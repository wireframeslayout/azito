// @vitest-environment jsdom
import { render, screen } from '@testing-library/react';
import { expect, it } from 'vitest';
import '../../../i18n';
import i18n from '../../../i18n';
import { groupEntries, isInserted } from '../groupEntries';
import { deriveContextHistory } from '../inputHistory';
import type { TranscriptEntry } from '../transcriptTypes';
import { InsertedRow } from './InsertedRow';

const entry = (uuid: string, over: Partial<TranscriptEntry>): TranscriptEntry => ({
  uuid, type: 'system', timestamp: null, blocks: [{ kind: 'text', text: `text of ${uuid}` }], ...over,
});
const peer = entry('peer', { systemKind: 'peer_message', peerName: 'w-1' });
const inserted = entry('inserted', { systemKind: 'inserted' });

it('shows a message from another session open, with its sender, and folds what was only put in', async () => {
  await i18n.changeLanguage('ja');
  render(<><InsertedRow entry={peer} /><InsertedRow entry={inserted} /></>);
  expect(screen.getByText('別のセッションからの連絡: w-1').closest('details')).toHaveAttribute('open');
  expect(screen.getByText('text of peer')).toBeVisible();
  expect(screen.getByText('自動で入った文').closest('details')).not.toHaveAttribute('open');
});

it('keeps each of them on its own and out of what the person wrote', () => {
  const entries = [entry('u', { type: 'user' }), peer, inserted, entry('task', { systemKind: 'task_notification' })];
  expect(groupEntries(entries).map((group) => group.entries.map((e) => e.uuid))).toEqual([['u'], ['peer'], ['inserted'], ['task']]);
  expect(entries.filter(isInserted)).toEqual([peer, inserted]);
  expect(deriveContextHistory(entries)).toEqual(['text of u']);
});
