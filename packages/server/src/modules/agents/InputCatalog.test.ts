import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  MAX_INPUT_CANDIDATES,
  MAX_INPUT_DESCRIPTION_LENGTH,
  MAX_INPUT_NAME_LENGTH,
  applyInputCatalogOverlay,
  buildInputDefinitions,
  cleanInputText,
  claudeCommandEntrySchema,
  inputCandidateSource,
  normalizeInputCandidate,
  normalizeInputCandidates,
  parseCatalogEntries,
  type InputCandidate,
  type InputCatalogOverlay,
  type RawInputCandidate,
} from './InputCatalog';

const raw = (overrides: Partial<RawInputCandidate> = {}): RawInputCandidate => ({
  trigger: '/',
  kind: 'command',
  name: 'review',
  ...overrides,
});

describe('cleanInputText', () => {
  it('removes control characters and trims, keeping normal punctuation', () => {
    expect(cleanInputText('  a\u0000b\u001bc\n d\u007f\u0085  ')).toBe('abc d');
    expect(cleanInputText('  /review <file>  ')).toBe('/review <file>');
  });
});

describe('normalizeInputCandidate', () => {
  it('builds the insert text with the trigger and a trailing space', () => {
    expect(normalizeInputCandidate(raw({ trigger: '$', kind: 'skill', name: 'deploy' }))).toEqual({
      trigger: '$',
      kind: 'skill',
      name: 'deploy',
      insert: '$deploy ',
    });
  });

  it('inserts an agent as @agent-<name>, keeping its name', () => {
    expect(normalizeInputCandidate(raw({ trigger: '@', kind: 'agent', name: 'researcher' }))).toEqual({
      trigger: '@',
      kind: 'agent',
      name: 'researcher',
      insert: '@agent-researcher ',
    });
  });

  it('drops names that are empty or internal (__ prefix)', () => {
    expect(normalizeInputCandidate(raw({ name: '' }))).toBeNull();
    expect(normalizeInputCandidate(raw({ name: '   \u0000' }))).toBeNull();
    expect(normalizeInputCandidate(raw({ name: '__remote-workflow' }))).toBeNull();
  });

  it('clamps name, description and argumentHint lengths', () => {
    const candidate = normalizeInputCandidate(raw({
      name: 'n'.repeat(300),
      description: 'd'.repeat(2000),
      argumentHint: 'h'.repeat(400),
    }))!;
    expect(candidate.name).toHaveLength(MAX_INPUT_NAME_LENGTH);
    expect(candidate.description).toHaveLength(MAX_INPUT_DESCRIPTION_LENGTH);
    expect(candidate.argumentHint).toHaveLength(200);
  });

  it('cleans and deduplicates aliases, leaving out empty and internal ones', () => {
    const candidate = normalizeInputCandidate(raw({
      aliases: [' r ', 'r', '__internal', '', '\u0000', 'rev'],
    }))!;
    expect(candidate.aliases).toEqual(['r', 'rev']);
    expect(normalizeInputCandidate(raw({ aliases: [''] }))).not.toHaveProperty('aliases');
  });

  it('keeps options in order, dropping ones with an empty value or label', () => {
    const candidate = normalizeInputCandidate(raw({
      options: [
        { value: 'a', label: 'Alpha', description: ' first ' },
        { value: '', label: 'Empty' },
        { value: 'b', label: '' },
        { value: 'c', label: 'Charlie' },
      ],
    }))!;
    expect(candidate.options).toEqual([
      { value: 'a', label: 'Alpha', description: 'first', insert: '/review a' },
      { value: 'c', label: 'Charlie', insert: '/review c' },
    ]);
  });

  it('keeps an option insert exactly as given, even with newlines, and leaves out one over 4000 characters', () => {
    const candidate = normalizeInputCandidate(raw({
      name: 'deploy',
      options: [
        { value: 'a', label: 'Alpha', insert: '  /deploy\n  --now  ' },
        { value: 'b', label: 'Beta', insert: 'x'.repeat(4001) },
        { value: 'c', label: 'Charlie', insert: 'y'.repeat(4000) },
      ],
    }))!;
    expect(candidate.options).toEqual([
      { value: 'a', label: 'Alpha', insert: '  /deploy\n  --now  ' },
      { value: 'c', label: 'Charlie', insert: 'y'.repeat(4000) },
    ]);
  });
});

describe('inputCandidateSource', () => {
  it('maps builtin, user, project, plugin by display name and drops the rest', () => {
    expect(inputCandidateSource('review', true, 'user')).toBe('builtin');
    expect(inputCandidateSource('review', true, undefined)).toBe('builtin');
    expect(inputCandidateSource('a:b', true, 'user')).toBe('builtin');
    expect(inputCandidateSource('review', false, 'user')).toBe('user');
    expect(inputCandidateSource('a:b', false, 'user')).toBe('user');
    expect(inputCandidateSource('review', null, 'project')).toBe('project');
    expect(inputCandidateSource('vercel:deploy', undefined, undefined)).toBe('plugin');
    expect(inputCandidateSource('vercel:deploy', false, 'synced')).toBe('plugin');
    expect(inputCandidateSource('review', undefined, 'my-plugin:run')).toBeUndefined();
    expect(inputCandidateSource('synced', false, 'synced')).toBeUndefined();
    expect(inputCandidateSource('workflow', false, 'workflow')).toBeUndefined();
    expect(inputCandidateSource('review', false, null)).toBeUndefined();
  });
});

describe('normalizeInputCandidates', () => {
  it('deduplicates by trigger and name, and stops at the cap', () => {
    const list = normalizeInputCandidates([
      raw({ name: 'a' }),
      raw({ name: 'a' }),
      raw({ trigger: '@', kind: 'agent', name: 'a' }),
    ]);
    expect(list.map((c) => `${c.trigger}${c.name}`)).toEqual(['/a', '@a']);
    const many = Array.from({ length: MAX_INPUT_CANDIDATES + 10 }, (_, i) => raw({ name: `c${i}` }));
    expect(normalizeInputCandidates(many)).toHaveLength(MAX_INPUT_CANDIDATES);
  });
});

describe('parseCatalogEntries', () => {
  it('skips malformed entries and keeps the rest', () => {
    const schema = z.object({ name: z.string(), description: z.string().nullish() });
    const parsed = parseCatalogEntries(
      [{ name: 'ok', description: 'd' }, { description: 'no name' }, 'nope', { name: 4 }, { name: 'also' }],
      schema,
    );
    expect(parsed.map((entry) => entry.name)).toEqual(['ok', 'also']);
  });

  it('strips unknown fields from the kept entries (account data is not carried)', () => {
    const entries = [{ name: 'ok', description: 'd', account: 'secret@example.com', organization: 'org-1' }];
    const parsed = parseCatalogEntries(entries, claudeCommandEntrySchema);
    expect(parsed).toEqual([{ name: 'ok', description: 'd' }]);
  });
});

const overlay = (name: string, extra: Partial<InputCatalogOverlay> = {}): InputCatalogOverlay => ({ name, ...extra });

const candidateList: InputCandidate[] = [
  { trigger: '/', kind: 'command', name: 'review', insert: '/review ', description: 'from harness' },
  { trigger: '$', kind: 'skill', name: 'deploy', insert: '$deploy ' },
];

describe('applyInputCatalogOverlay', () => {
  it('overrides description and options of an existing / candidate', () => {
    const result = applyInputCatalogOverlay(candidateList, [
      overlay('review', { description: 'from definitions', options: [{ value: 'full', label: 'Full', insert: '/review full' }] }),
    ], false);
    expect(result[0]).toEqual({
      trigger: '/', kind: 'command', name: 'review', insert: '/review ',
      description: 'from definitions', options: [{ value: 'full', label: 'Full', insert: '/review full' }],
    });
    expect(result[1]).toEqual(candidateList[1]);
  });

  it('does not touch a $ candidate of the same name', () => {
    const result = applyInputCatalogOverlay(candidateList, [overlay('deploy', { description: 'd' })], false);
    expect(result[1]).toEqual(candidateList[1]);
    expect(result).toHaveLength(2);
  });

  it('adds a missing definition only when the harness has no / list (Codex), never when it has one (Claude)', () => {
    const appended = applyInputCatalogOverlay(candidateList, [overlay('ship', { description: 'ship it', options: [{ value: 'x', label: 'X', insert: '/ship x' }] })], true);
    expect(appended.at(-1)).toEqual({
      trigger: '/', kind: 'command', name: 'ship', insert: '/ship ',
      description: 'ship it', options: [{ value: 'x', label: 'X', insert: '/ship x' }],
    });
    expect(applyInputCatalogOverlay(candidateList, [overlay('ship')], false)).toHaveLength(2);
  });

  it('ignores internal or empty definition names', () => {
    expect(applyInputCatalogOverlay(candidateList, [overlay('__hidden'), overlay('  ')], true)).toEqual(candidateList);
  });

  it('caps the merged list', () => {
    const full = Array.from({ length: MAX_INPUT_CANDIDATES }, (_, i) => raw({ name: `h${i}` }))
      .map((entry) => normalizeInputCandidate(entry)!);
    expect(applyInputCatalogOverlay(full, [overlay('extra')], true)).toHaveLength(MAX_INPUT_CANDIDATES);
  });

  it('does not mutate the input array or its items', () => {
    const before = JSON.stringify(candidateList);
    applyInputCatalogOverlay(candidateList, [overlay('review', { description: 'changed' })], true);
    expect(JSON.stringify(candidateList)).toBe(before);
  });
});

describe('buildInputDefinitions', () => {
  it('returns only the definition commands as / candidates', () => {
    expect(buildInputDefinitions([overlay('ship', { description: 'd' })])).toEqual([
      { trigger: '/', kind: 'command', name: 'ship', insert: '/ship ', description: 'd' },
    ]);
    expect(buildInputDefinitions([])).toEqual([]);
  });
});
