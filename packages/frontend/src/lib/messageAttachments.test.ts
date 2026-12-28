import { describe, expect, it } from 'vitest';
import { takeAttachmentPaths } from '@azito/shared';
import { composeMessage, mediaBlockOf, messageLabel, splitMessage } from './messageAttachments';

const path = (name: string, home = '/home/u') => `${home}/.azito/attachments/g2-s1/1700000000000_0123abcd_${name}`;
const windows = 'C:\\Users\\John Doe\\.azito\\attachments\\g2-w3\\1700000000000_0123abcd_b.txt';

describe('composeMessage', () => {
  it('puts the paths behind the text, and sends paths alone', () => {
    expect(composeMessage('see', [path('a.png'), windows])).toBe(`see ${path('a.png')} ${windows}`);
    expect(composeMessage('', [path('a.png')])).toBe(path('a.png'));
    expect(composeMessage('see', [])).toBe('see');
  });

  it('is read back by what the record uses to take the paths off', () => {
    for (const text of ['see', 'two\nlines', '```\ncode\n```', '']) {
      const sent = composeMessage(text, [path('a.png'), windows]);
      const { text: rest, taken } = takeAttachmentPaths(sent, () => true);
      expect(rest).toBe(text);
      expect(taken.map((span) => span.path)).toEqual([path('a.png'), windows]);
    }
  });
});

describe('a message with attachments, shown', () => {
  it('has each as a picture or a file', () => {
    const { attachments } = splitMessage(`see ${path('a.png')} ${path('logo.svg')} ${windows}`);
    expect(attachments.map(mediaBlockOf)).toMatchObject([
      { mediaId: 'att:g2-s1/1700000000000_0123abcd_a.png', name: 'a.png', mediaType: 'image/png', state: 'ready' },
      { name: 'logo.svg', mediaType: 'image/svg+xml', state: 'unsupported' },
      { name: 'b.txt', mediaType: 'application/octet-stream', state: 'ready', path: windows },
    ]);
  });

  it('is named by its text, or by its files', () => {
    expect(messageLabel(`see ${path('a.png')}`)).toBe('see');
    expect(messageLabel(`${path('a.png')} ${windows}`)).toBe('a.png, b.txt');
  });
});
