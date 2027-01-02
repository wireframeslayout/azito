import { BATCH_REASON_CODES, BATCH_STEP_REASONS } from '@azito/shared';
import { expect, it } from 'vitest';
import en from '../../../i18n/locales/en/workspace.json';
import ja from '../../../i18n/locales/ja/workspace.json';
import { readBatchReason, readReason } from './reasonText';

it('takes the words of the hub off and leaves what somebody wrote', () => {
  expect(readReason('stopped_by_user')).toEqual({ words: ['stopped_by_user'], quoted: '' });
  expect(readReason('stopped_by_user; no_report: I could not finish; sorry')).toEqual({ words: ['stopped_by_user', 'no_report'], quoted: 'I could not finish; sorry' });
  expect(readReason('max_retries: error: broken: runner_lost')).toEqual({ words: ['max_retries', 'error', 'broken'], quoted: 'runner_lost' });
  expect(readReason('The tests fail: see the log')).toEqual({ words: [], quoted: 'The tests fail: see the log' });
});

it('has words and what to do, in both languages, for every reason a batch writes', () => {
  for (const locale of [ja, en]) {
    for (const code of BATCH_REASON_CODES) {
      expect(locale.workflow.batch.reason, code).toHaveProperty([code]);
      expect(locale.workflow.batch.next, code).toHaveProperty([code]);
    }
    for (const code of BATCH_STEP_REASONS) expect(locale.workflow.reason, code).toHaveProperty([code]);
  }
});

it('takes a reason of an item apart, down to what there is to do about it', () => {
  expect(readBatchReason('merge_check: sub_changed: head_changed: abc')).toEqual({ words: ['merge_check', 'sub_changed', 'head_changed'], quoted: 'abc', main: 'sub_changed' });
  expect(readBatchReason('resume_changed: worktree_gone: /p')).toMatchObject({ main: 'resume_changed' });
  expect(readBatchReason('never_heard_of: x')).toEqual({ words: [], quoted: 'never_heard_of: x', main: null });
});

it('puts the branch a pull request could not be opened into into the sentence', () => {
  expect(readReason('push_unverifiable: pr_base_missing: release/1.0')).toEqual({
    words: ['push_unverifiable', 'pr_base_missing'], quoted: '', numbers: { pr_base_missing: 'release/1.0' },
  });
  for (const locale of [ja, en]) expect(locale.workflow.reason.pr_base_missing).toContain('{{n}}');
});

it('reads none of the names of files as words of the hub', () => {
  expect(readBatchReason('merge_check: sub_uncommitted: by_hand, carried: x<U+003B> merge_failed')).toEqual({
    words: ['merge_check', 'sub_uncommitted'], quoted: 'by_hand, carried: x<U+003B> merge_failed', main: 'sub_uncommitted',
  });
});
