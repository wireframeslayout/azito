import { describe, expect, it } from 'vitest';
import { isValidPageId, normalizeBody, parsePage, serializePage, versionOf } from './pageFormat';
import type { PageContent } from './wikiTypes';

const page: PageContent = { title: '"引用" と: コロン', kind: 'rule', source: "it's 'here'", reviewedOn: null, locked: true, autoUpdated: false, body: '\n# h\n---\nx\n' };

describe('pageFormat', () => {
  it('round-trips a page', () => {
    expect(parsePage(serializePage(page))).toEqual(page);
  });

  it('reads CRLF files and writes LF', () => {
    const crlf = serializePage(page).replace(/\n/g, '\r\n');
    expect(parsePage(crlf)).toEqual(page);
    expect(normalizeBody('a\r\nb\rc')).toBe('a\nb\nc\n');
  });

  it('keeps the version across a review mark and a review date', () => {
    expect(versionOf({ ...page, autoUpdated: true, reviewedOn: '2026-12-25' })).toBe(versionOf(page));
    expect(versionOf({ ...page, body: 'y\n' })).not.toBe(versionOf(page));
  });

  it.each(['con', 'nul', 'com1', 'a/b', '..', 'A', 'a b', 'a.', '', 'a'.repeat(65), 'a\\b'])('refuses the page id %j (not a file name everywhere)', (id) => {
    expect(isValidPageId(id)).toBe(false);
  });
});
