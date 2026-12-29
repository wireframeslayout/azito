import { describe, expect, it } from 'vitest';
import { MESSAGE_REASON_GROUPS } from '@azito/shared';
import en from '../../i18n/locales/en/messages.json';
import ja from '../../i18n/locales/ja/messages.json';
import { messageStatus } from './messageStatus';

describe('messageStatus', () => {
  it('words the reason of a code, with or without a detail, and what to do', () => {
    expect(messageStatus('pending', 'server_unreachable')).toEqual({
      stateKey: 'state.pending', reasonKey: 'reason.serverUnreachable', nextKey: 'next.serverUnreachable',
    });
    expect(messageStatus('failed', 'delivery_unknown: the runner ended')).toEqual({
      stateKey: 'state.failed', reasonKey: 'reason.deliveryUnknown', nextKey: 'next.deliveryUnknown',
    });
    expect(messageStatus('failed', 'archived')).toEqual({ stateKey: 'state.failed', reasonKey: 'reason.gone', nextKey: null });
  });

  it('says nothing of a terminal to a message whose recipient has left it, and what to do for one to be opened again', () => {
    expect(messageStatus('notified', 'unread_moved')).toEqual({ stateKey: 'state.notified', reasonKey: 'reason.unreadMoved', nextKey: null });
    expect(messageStatus('pending', 'restart_needed')).toEqual({
      stateKey: 'state.pending', reasonKey: 'reason.restartNeeded', nextKey: 'next.restartNeeded',
    });
  });

  it('gives only the state when the message is read or has no reason', () => {
    expect(messageStatus('read', 'server_unreachable')).toEqual({ stateKey: 'state.read', reasonKey: null, nextKey: null });
    expect(messageStatus('notified', null)).toEqual({ stateKey: 'state.notified', reasonKey: null, nextKey: null });
  });

  it('gives the general sentence, never the code, for a reason it does not know', () => {
    expect(messageStatus('pending', 'brand_new').reasonKey).toBe('reason.notDelivered');
    expect(messageStatus('notified', 'brand_new').reasonKey).toBe('reason.notDelivered');
    expect(messageStatus('failed', 'Claude Code did not start: x')).toEqual({ stateKey: 'state.failed', reasonKey: 'reason.failed', nextKey: null });
  });

  it('has a sentence in both languages for every group', () => {
    for (const dictionary of [en, ja]) {
      for (const group of MESSAGE_REASON_GROUPS) {
        expect(dictionary.reason).toHaveProperty(group);
      }
      for (const state of ['pending', 'notified', 'read', 'failed']) expect(dictionary.state).toHaveProperty(state);
      expect(Object.keys(dictionary.next).sort()).toEqual(MESSAGE_REASON_GROUPS.filter((group) => group !== 'gone' && group !== 'unreadMoved').sort());
    }
  });
});
