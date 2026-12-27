import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it } from 'vitest';
import i18n from '../../i18n';
import { ChatTitle } from './ChatTitle';

beforeEach(async () => { await i18n.changeLanguage('ja'); });
afterEach(cleanup);

it('shows a title with its W-number chip', () => {
  render(<ChatTitle title="調べもの" number={1025} />);
  expect(screen.getByText('調べもの')).toBeInTheDocument();
  expect(screen.getByText('W-1025')).toHaveAttribute('title', 'チャットの番号');
});

it('shows an untitled conversation as a chat with its W-number, without a second chip', () => {
  render(<ChatTitle title={null} number={1025} />);
  expect(screen.getByText('チャット W-1025')).toBeInTheDocument();
  expect(screen.queryByTitle('チャットの番号')).toBeNull();
});

it('says it in English on an English screen', async () => {
  await i18n.changeLanguage('en');
  render(<ChatTitle title={null} number={1025} />);
  expect(screen.getByText('Chat W-1025')).toBeInTheDocument();
});
