// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import i18n from '../../i18n';
import { itemTitle } from './actionTypes';

describe('itemTitle', () => {
  it('words the name of a workflow step as its confirmation, and leaves other titles as they are', async () => {
    await i18n.changeLanguage('ja');
    expect(itemTitle({ title: 'レビュー', titleKey: 'step' })).toBe('「レビュー」の確認');
    expect(itemTitle({ title: 'Which color?' })).toBe('Which color?');
  });
});
