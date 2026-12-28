import { describe, expect, it } from 'vitest';
import { candidateMatchRank, rankCandidates, replaceSuggestWord, suggestTriggerAt, textWithoutWord, wordForChoice } from './suggestWords';

describe('suggestTriggerAt', () => {
  it('finds a slash command only in the first word of the text', () => {
    expect(suggestTriggerAt('/mo', 3)).toEqual({ trigger: '/', start: 0, end: 3, query: 'mo' });
    expect(suggestTriggerAt('/mo now', 3)).toEqual({ trigger: '/', start: 0, end: 3, query: 'mo' });
    expect(suggestTriggerAt('/mo', 2)).toEqual({ trigger: '/', start: 0, end: 2, query: 'm' });
    expect(suggestTriggerAt('/compact ', 9)).toBeNull();
    expect(suggestTriggerAt('hi /mo', 6)).toBeNull();
  });

  it('finds a dollar word only at a word start', () => {
    expect(suggestTriggerAt('$rev', 4)).toEqual({ trigger: '$', start: 0, end: 4, query: 'rev' });
    expect(suggestTriggerAt('use $re now', 7)).toEqual({ trigger: '$', start: 4, end: 7, query: 're' });
    expect(suggestTriggerAt('$a $b', 5)).toEqual({ trigger: '$', start: 3, end: 5, query: 'b' });
    expect(suggestTriggerAt('cost$5', 6)).toBeNull();
    expect(suggestTriggerAt('a $b done', 7)).toBeNull();
  });

  it('finds an at word by the same rule as file mentions', () => {
    expect(suggestTriggerAt('@sr', 3)).toEqual({ trigger: '@', start: 0, end: 3, query: 'sr' });
    expect(suggestTriggerAt('see @sr now', 7)).toEqual({ trigger: '@', start: 4, end: 7, query: 'sr' });
    expect(suggestTriggerAt('a@example', 9)).toBeNull();
    expect(suggestTriggerAt('@a done', 7)).toBeNull();
  });

  it('ends the word at the caret: a sentence with no space after it is not part of it', () => {
    expect(suggestTriggerAt('/compここまでの要点', 5)).toEqual({ trigger: '/', start: 0, end: 5, query: 'comp' });
    expect(suggestTriggerAt('この @srcを直して', 7)).toEqual({ trigger: '@', start: 3, end: 7, query: 'src' });
    expect(suggestTriggerAt('$reを使って', 3)).toEqual({ trigger: '$', start: 0, end: 3, query: 're' });
  });

  it('keeps looking after a slash word when the caret is in a later word', () => {
    expect(suggestTriggerAt('/foo @ba', 8)).toEqual({ trigger: '@', start: 5, end: 8, query: 'ba' });
    expect(suggestTriggerAt('/foo $ba', 8)).toEqual({ trigger: '$', start: 5, end: 8, query: 'ba' });
  });
});

describe('rankCandidates', () => {
  const candidates = [
    { name: 'preview', description: 'show a review' },
    { name: 'resume', aliases: ['rv'] },
    { name: 'review', description: 'look' },
    { name: 'unrelated', aliases: ['rrv'] },
  ];

  it('puts name and alias prefix matches before partial matches, keeping server order within a rank', () => {
    expect(rankCandidates(candidates, 'RE').map((c) => c.name)).toEqual(['resume', 'review', 'preview', 'unrelated']);
    expect(rankCandidates(candidates, 'rv').map((c) => c.name)).toEqual(['resume', 'unrelated']);
  });

  it('does not search descriptions and leaves out what does not match', () => {
    expect(rankCandidates(candidates, 'look')).toEqual([]);
    expect(rankCandidates(candidates, 'zzz')).toEqual([]);
    expect(candidateMatchRank(candidates[0], 'view')).toBe(1);
    expect(candidateMatchRank(candidates[0], 'look')).toBeNull();
  });

  it('keeps everything in order for an empty query', () => {
    expect(rankCandidates(candidates, '').map((c) => c.name)).toEqual(['preview', 'resume', 'review', 'unrelated']);
  });

  it('puts a prefix skill before a partial command regardless of the order given', () => {
    const mixed = [{ name: 'preview' }, { name: 'viewer' }];
    expect(rankCandidates(mixed, 'view').map((c) => c.name)).toEqual(['viewer', 'preview']);
  });
});

describe('replaceSuggestWord', () => {
  it('replaces the whole word and keeps the text around it', () => {
    expect(replaceSuggestWord('see @sr now', { start: 4, end: 7 }, '@src/a.ts ')).toEqual({ text: 'see @src/a.ts now', caret: 14 });
    expect(replaceSuggestWord('/mo hello', { start: 0, end: 3 }, '/model ')).toEqual({ text: '/model hello', caret: 7 });
  });

  it('keeps the insert exactly as given, newlines included', () => {
    const insert = '  /deploy\n  --now  ';
    expect(replaceSuggestWord('/de hello', { start: 0, end: 3 }, insert)).toEqual({ text: `${insert}hello`, caret: insert.length });
  });

  it('does not double a space when the insert does not end with one', () => {
    expect(replaceSuggestWord('see @sr now', { start: 4, end: 7 }, '@x')).toEqual({ text: 'see @x now', caret: 6 });
  });
});

describe('wordForChoice', () => {
  const chosen = (text: string, caret: number, name: string) => wordForChoice(text, suggestTriggerAt(text, caret)!, name).end;

  it('takes in the letters after the caret that go on spelling the name', () => {
    expect(chosen('/compact', 5, 'compact')).toBe(8);
    expect(chosen('/compact now', 5, 'compact')).toBe(8);
    expect(chosen('/comp', 3, 'compact')).toBe(5);
    expect(chosen('$review', 3, 'Review')).toBe(7);
  });

  it('leaves what is not part of the name', () => {
    expect(chosen('/compここまで', 5, 'compact')).toBe(5);
    expect(chosen('/compaction', 5, 'compact')).toBe(5);
    expect(chosen('/comp act', 5, 'compact')).toBe(5);
  });
});

describe('textWithoutWord', () => {
  it('drops the separator only: indentation and line breaks of the text stay', () => {
    expect(textWithoutWord('/model\n    first\n    second\n', { start: 0, end: 6 })).toBe('    first\n    second\n');
    expect(textWithoutWord('/model 文', { start: 0, end: 6 })).toBe('文');
    expect(textWithoutWord('/model \n', { start: 0, end: 6 })).toBe('');
  });
});
