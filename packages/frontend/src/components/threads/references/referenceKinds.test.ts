import type { ThreadReference } from '@azito/contract';
import { describe, expect, it, vi } from 'vitest';
import { parseReferenceInput } from './parseReferenceInput';
import { openReference, referenceName, type ReferenceKind, type ReferenceOpening } from './referenceKinds';

const reference = (kind: ReferenceKind, target: object, title = '') => ({ kind, target, title }) as unknown as ThreadReference;

const CASES: { [K in ReferenceKind]: { target: object; name: string; opens: string } } = {
  issue: { target: { url: 'https://github.com/o/r/issues/12', ref: 'o/r#12' }, name: 'o/r#12', opens: 'web' },
  pull_request: { target: { url: null, ref: 'o/r#13' }, name: 'o/r#13', opens: 'web' },
  file: { target: { projectId: 1, serverName: 'local', path: 'C:\\work\\a.ts' }, name: 'a.ts', opens: 'file' },
  storage: { target: { projectId: 1, key: 'projects/1/docs/plan.md' }, name: 'plan.md', opens: 'storageFile' },
  wiki: { target: { projectId: null, pageId: 'page-1' }, name: 'page-1', opens: 'reason' },
  thread: { target: { threadId: 612 }, name: '#612', opens: 'thread' },
  window: { target: { number: 26 }, name: 'W-26', opens: 'window' },
  url: { target: { url: 'https://example.com/a/b?q=1' }, name: 'example.com/a/b', opens: 'web' },
};

function opening() {
  return {
    web: vi.fn(() => null), file: vi.fn(() => null), storageFile: vi.fn(() => null), thread: vi.fn(() => null),
    window: vi.fn(() => null), reason: vi.fn(() => null),
  } satisfies ReferenceOpening;
}

describe('the kinds of reference', () => {
  it.each(Object.entries(CASES))('names and opens a %s', (kind, { target, name, opens }) => {
    const entry = reference(kind as ReferenceKind, target);
    expect(referenceName(entry)).toBe(name);
    expect(referenceName({ ...entry, title: 'written' })).toBe('written');
    const on = opening();
    openReference(entry, on);
    expect(on[opens as keyof typeof on]).toHaveBeenCalledOnce();
  });

  it('gives a storage file its path inside the project', () => {
    const on = opening();
    openReference(reference('storage', { projectId: 1, key: 'projects/1/docs/plan.md' }), on);
    expect(on.storageFile).toHaveBeenCalledWith({ projectId: 1, filename: 'docs/plan.md', originalName: 'plan.md' });
  });

  it('says why a storage key outside the project folder cannot be opened', () => {
    const on = opening();
    openReference(reference('storage', { projectId: 1, key: 'projects/2/plan.md' }), on);
    expect(on.reason).toHaveBeenCalledWith('storage');
  });
});

describe('what was typed to be added', () => {
  it('is told apart by its form', () => {
    expect(parseReferenceInput(' #612 ')).toEqual({ kind: 'thread', target: { threadId: 612 } });
    expect(parseReferenceInput('w-26')).toEqual({ kind: 'window', target: { number: 26 } });
    expect(parseReferenceInput('https://github.com/o/r/pull/1')).toEqual({ kind: 'url', target: { url: 'https://github.com/o/r/pull/1' } });
    expect(parseReferenceInput('ftp://example.com')).toEqual({ kind: 'url', target: { url: 'ftp://example.com' } });
    expect(parseReferenceInput('  ')).toBeNull();
  });
});
