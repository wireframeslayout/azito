import { describe, expect, it } from 'vitest';
import { takeAttachmentPaths } from './attachmentText';

const path = (name: string, folder = 'g2-s1', home = '/home/u') => `${home}/.azito/attachments/${folder}/1700000000000_0123abcd_${name}`;
const all = () => true;
const take = (text: string) => takeAttachmentPaths(text, all);

describe('takeAttachmentPaths', () => {
  it('takes the paths at the end', () => {
    const result = take(`look at this ${path('a.png')} ${path('b.png')}`);
    expect(result.text).toBe('look at this');
    expect(result.taken.map((span) => span.name)).toEqual(['1700000000000_0123abcd_a.png', '1700000000000_0123abcd_b.png']);
  });

  it('takes the paths at the start', () => {
    expect(take(`${path('a.png')}\nfix this`).text).toBe('fix this');
  });

  it('leaves a path written inside a sentence', () => {
    const text = `compare ${path('a.png')} with the other`;
    expect(take(text)).toEqual({ text, taken: [] });
  });

  it('keeps the middle one and takes both ends', () => {
    expect(take(`${path('a.png')} is not ${path('b.png')} but ${path('c.png')}`).text).toBe(`is not ${path('b.png')} but`);
  });

  it('gives an empty text for a message of paths only', () => {
    expect(take(`${path('a.png')} ${path('b.png')}`).text).toBe('');
  });

  it('keeps other paths the user wrote', () => {
    const text = `open /home/u/project/a.png and ${path('a.png')}`;
    expect(take(text).text).toBe('open /home/u/project/a.png and');
  });

  it('reads a home directory with spaces, and Windows separators', () => {
    expect(take(`see ${path('a.png', 'g2-w3', '/home/john doe')}`).taken[0].root).toBe('/home/john doe/.azito/attachments');
    const windows = 'C:\\Users\\John Doe\\.azito\\attachments\\g2-w3\\1700000000000_0123abcd_a.png';
    expect(take(`see ${windows}`)).toMatchObject({ text: 'see', taken: [{ path: windows, folder: 'g2-w3' }] });
  });

  it('looks inside the tags of a paste', () => {
    const recorded = `\n\n<pasted_content id="1">\nlook ${path('a.png')}\n</pasted_content id="1">\n`;
    expect(take(recorded).text).toBe('\n\n<pasted_content id="1">\nlook\n</pasted_content id="1">\n');
    expect(take(`<pasted_content id="1">\n${path('a.png')}\n</pasted_content id="1">`).text).toBe('');
  });

  it('stops at a path that is not accepted', () => {
    const text = `see ${path('a.png', 'g2-s2')}`;
    expect(takeAttachmentPaths(text, (span) => span.folder === 'g2-s1')).toEqual({ text, taken: [] });
  });

  // Lengths at which looking back over the text again for each character or path would not end.
  it('ends on long runs of whitespace and on many tails that have no start', () => {
    const spaces = ' '.repeat(200_000);
    expect(take(`a${spaces}b ${path('a.png')}`).text).toBe(`a${spaces}b`);
    expect(take(`${path('a.png')} a${spaces}b`).text).toBe(`a${spaces}b`);
    const tails = 'x/.azito/attachments/g2-s1/1700000000000_0123abcd_a.png '.repeat(20_000);
    expect(take(`${tails}${path('b.png')}`).taken.map((span) => span.name)).toEqual(['1700000000000_0123abcd_b.png']);
  });
});
