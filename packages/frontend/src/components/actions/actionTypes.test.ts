// @vitest-environment jsdom
import { choiceLabelKeySchema, titleKeySchema } from '@azito/contract';
import { beforeEach, describe, expect, it } from 'vitest';
import i18n from '../../i18n';
import { CHOICE_PATHS, choiceLabel, itemTitle, PHASE_PATHS, TITLE_PATHS } from './actionTypes';

const PHASES = ['planning', 'implementing', 'reviewing', 'testing', 'pushing'];

beforeEach(async () => {
  await i18n.changeLanguage('ja');
});

describe('the words of what the hub names by a key', () => {
  it('are there in both languages for every key of the contract and every phase', () => {
    const paths = [
      ...choiceLabelKeySchema.options.map((key) => CHOICE_PATHS[key]),
      ...titleKeySchema.options.flatMap((key) => Object.values(TITLE_PATHS[key])),
      ...PHASES.map((phase) => PHASE_PATHS[phase]),
    ];
    for (const path of paths) {
      const [namespace, key] = path.split(':');
      for (const language of ['ja', 'en']) expect(i18n.getResource(language, namespace, key), `${language} ${path}`).toBeTypeOf('string');
    }
  });
});

describe('itemTitle', () => {
  it('words the name of a workflow step as its confirmation, and leaves other titles as they are', () => {
    expect(itemTitle({ title: 'レビュー', titleKey: 'step' })).toBe('「レビュー」の確認');
    expect(itemTitle({ title: 'Which color?' })).toBe('Which color?');
  });

  it('words the phase of a plan, keeping one it does not know', async () => {
    expect(itemTitle({ title: 'planning', titleKey: 'plan' })).toBe('計画の承認（計画）');
    expect(itemTitle({ title: 'designing', titleKey: 'plan' })).toBe('計画の承認（designing）');
    expect(itemTitle({ title: 'toString', titleKey: 'plan' })).toBe('計画の承認（toString）');
    expect(itemTitle({ title: '', titleKey: 'plan' })).toBe('計画の承認');
    await i18n.changeLanguage('en');
    expect(itemTitle({ title: 'implementing', titleKey: 'plan' })).toBe('Plan approval (Implementing)');
  });

  it('keeps the title of a task as it was written, even where it is the name of a phase', () => {
    expect(itemTitle({ title: 'testing', titleKey: 'execution' })).toBe('実行の承認: testing');
    expect(itemTitle({ title: '', titleKey: 'execution' })).toBe('実行の承認');
  });

  it('shows the title as it came for a key it does not know', () => {
    expect(itemTitle({ title: 'As it came', titleKey: 'later' as 'plan' })).toBe('As it came');
  });
});

describe('choiceLabel', () => {
  it('words a key in the language of the screen, and else shows the label', async () => {
    expect(choiceLabel({ label: '反映', labelKey: 'apply' })).toBe('反映');
    await i18n.changeLanguage('en');
    expect(choiceLabel({ label: '反映', labelKey: 'apply' })).toBe('Apply');
    expect(choiceLabel({ label: '書かれたまま' })).toBe('書かれたまま');
    expect(choiceLabel({ label: '後の版', labelKey: 'later' as 'apply' })).toBe('後の版');
  });
});
