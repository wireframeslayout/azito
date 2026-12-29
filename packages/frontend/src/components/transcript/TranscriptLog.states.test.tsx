// @vitest-environment jsdom
// A record that cannot be read does not take away what waits for an answer in the conversation.
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import TranscriptLog, { NO_OLDER_ENTRIES } from './TranscriptLog';

afterEach(cleanup);

it.each([
  ['nothing yet', { notFound: false, error: null }],
  ['not found', { notFound: true, error: null }],
  ['cannot be read', { notFound: false, error: 'agent_unreachable' }],
])('keeps what is going on where there are no entries (%s)', (_name, state) => {
  render(<TranscriptLog entries={[]} loading={false} {...state} older={NO_OLDER_ENTRIES} agentLabel="CLAUDE" emptyState={<button type="button">answer</button>} />);
  expect(screen.getByRole('button', { name: 'answer' })).toBeDefined();
});
