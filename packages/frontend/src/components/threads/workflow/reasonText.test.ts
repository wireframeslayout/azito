import { expect, it } from 'vitest';
import { readReason } from './reasonText';

it('takes the words of the hub off and leaves what somebody wrote', () => {
  expect(readReason('stopped_by_user')).toEqual({ words: ['stopped_by_user'], quoted: '' });
  expect(readReason('stopped_by_user; no_report: I could not finish; sorry')).toEqual({ words: ['stopped_by_user', 'no_report'], quoted: 'I could not finish; sorry' });
  expect(readReason('max_retries: error: broken: runner_lost')).toEqual({ words: ['max_retries', 'error'], quoted: 'broken: runner_lost' });
  expect(readReason('The tests fail: see the log')).toEqual({ words: [], quoted: 'The tests fail: see the log' });
});
