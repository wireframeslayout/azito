import { act, render, screen } from '@testing-library/react';
import { useTranslation } from 'react-i18next';
import { afterEach, describe, expect, it } from 'vitest';
import i18n from './index';
import { setNewScreenWording } from './newScreenWording';

function Probe() {
  const { t } = useTranslation('chat');
  return <p>{t('unconfirmed.resend')}</p>;
}

describe('setNewScreenWording', () => {
  afterEach(async () => {
    setNewScreenWording(false);
    await i18n.changeLanguage('en');
  });

  it('redraws what is open, and gives the shared words back when taken off', async () => {
    await i18n.changeLanguage('ja');
    render(<Probe />);
    expect(screen.getByText('もう一度送る')).toBeInTheDocument();
    act(() => setNewScreenWording(true));
    expect(screen.getByText('再送信')).toBeInTheDocument();
    act(() => setNewScreenWording(false));
    expect(screen.getByText('もう一度送る')).toBeInTheDocument();
  });

  it('holds in either language, whenever the language is changed', async () => {
    setNewScreenWording(true);
    await i18n.changeLanguage('ja');
    expect(i18n.t('chat:unconfirmed.resend')).toBe('再送信');
    await i18n.changeLanguage('en');
    expect(i18n.t('chat:unconfirmed.resend')).toBe('Resend');
    setNewScreenWording(false);
    expect(i18n.t('chat:unconfirmed.resend')).toBe('Send again');
  });

  it('keeps the words of a namespace that it does not lay over', async () => {
    await i18n.changeLanguage('ja');
    const before = i18n.t('chat:unconfirmed.title');
    setNewScreenWording(true);
    expect(i18n.t('chat:unconfirmed.title')).toBe(before);
  });

  it('titles the global pages in the new screen only', async () => {
    await i18n.changeLanguage('ja');
    expect(i18n.t('common:globalPages.titles.settings')).toBe('Settings');
    setNewScreenWording(true);
    expect(i18n.t('common:globalPages.titles.settings')).toBe('設定');
  });
});
