import { render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import '../../i18n';
import i18n from '../../i18n';
import PairingForm from './PairingForm';
import TokenForm from './TokenForm';

beforeEach(async () => {
  localStorage.clear();
  await i18n.changeLanguage('ja');
});

describe.each([
  ['PairingForm', <PairingForm key="p" initialCode="" />],
  ['TokenForm', <TokenForm key="t" />],
])('%s', (_name, form) => {
  it('says what a read-only key would delete', () => {
    localStorage.setItem('azito.transcript.draft.new-1', 'a');
    render(form);
    expect(screen.getByRole('status')).toHaveTextContent('閲覧だけの鍵に替えると');
    expect(screen.getByRole('status')).toHaveTextContent('未送信の書きかけ: 1 件');
    expect(screen.getByRole('status')).not.toHaveTextContent('送信待ち');
  });

  it('says nothing when there is nothing unsent', () => {
    render(form);
    expect(screen.queryByText(/閲覧だけの鍵/)).toBeNull();
  });
});
