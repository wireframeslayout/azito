import { act, fireEvent, render, screen } from '@testing-library/react';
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

describe('what is written after the screen was opened', () => {
  it('is counted when another tab says so', () => {
    render(<TokenForm />);
    localStorage.setItem('azito.transcript.draft.new-1', 'a');
    act(() => { window.dispatchEvent(new StorageEvent('storage', { key: 'azito.transcript.draft.new-1' })); });
    expect(screen.getByRole('status')).toHaveTextContent('未送信の書きかけ: 1 件');
  });

  it('is counted again on the press, and shown before anything is changed', () => {
    render(<TokenForm />);
    localStorage.setItem('azito.transcript.draft.new-1', 'a');
    fireEvent.change(screen.getByPlaceholderText('AZITO_UI_TOKEN'), { target: { value: 'ui-token' } });
    fireEvent.click(screen.getByRole('button', { name: '接続' }));
    expect(localStorage.getItem('azito_ui_token')).toBeNull();
    expect(screen.getByRole('status')).toHaveTextContent('未送信の書きかけ: 1 件');
    fireEvent.click(screen.getByRole('button', { name: '接続' }));
    expect(localStorage.getItem('azito_ui_token')).toContain('ui-token');
  });
});
