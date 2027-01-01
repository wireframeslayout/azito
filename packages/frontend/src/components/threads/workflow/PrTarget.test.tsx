// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it } from 'vitest';
import i18n from '../../../i18n';
import PrTarget from './PrTarget';

beforeEach(async () => { await i18n.changeLanguage('en'); });
afterEach(cleanup);

it.each([
  ['release', 'release', 'Pull request into: release'],
  ['origin/release', 'release', 'Pull request into: release'],
  ['release', 'main', 'Pull request into: main (not the base branch release)'],
  ['v1', null, 'Pull request into: the default branch of the repository'],
])('says of work from %s with a PR into %s', (baseBranch, targetBranch, said) => {
  render(<PrTarget target={{ baseBranch, targetBranch, continues: null }} />);
  expect(screen.getByText(said)).toBeInTheDocument();
  expect(screen.queryByText(/already open|earlier one/)).toBeNull();
});

it.each([
  [false, 'A PR that is already open is used, and keeps its target.'],
  [true, 'The earlier PR is used, and keeps its target.'],
])('says beside the target of a run that goes on (a PR known: %s)', (hasPullRequest, said) => {
  render(<PrTarget target={{ baseBranch: 'release', targetBranch: 'release', continues: { path: '/w', branch: 'b', uncommittedFiles: 0, hasPullRequest } }} />);
  expect(screen.getByText(said)).toBeInTheDocument();
});
