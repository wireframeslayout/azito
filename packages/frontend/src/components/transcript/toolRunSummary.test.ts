import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import ja from '../../i18n/locales/ja/transcript.json';
import type { ContextBlock } from './groupToolBlocks';
import { ToolRunGroup } from './ToolRunGroup';
import { summarizeToolRun, toolCategoryOf, toolRunKinds } from './toolRunSummary';
import type { TranscriptBlock } from './transcriptTypes';

vi.mock('react-i18next', async (importOriginal) => ({
  ...await importOriginal<typeof import('react-i18next')>(),
  useTranslation: () => ({
    t: (key: string, options?: { count?: number; name?: string }) => {
      const path = key.split('.');
      let value: unknown = ja;
      for (const part of path) value = value && typeof value === 'object' ? (value as Record<string, unknown>)[part] : undefined;
      if (options?.count !== undefined && value === undefined) {
        let plural: unknown = ja;
        for (const part of [...path.slice(0, -1), `${path[path.length - 1]}_${options.count === 1 ? 'one' : 'other'}`]) {
          plural = plural && typeof plural === 'object' ? (plural as Record<string, unknown>)[part] : undefined;
        }
        value = plural;
      }
      return typeof value === 'string' ? value.replace(/\{\{(\w+)\}\}/g, (_, name: string) => String(options?.[name as keyof typeof options] ?? '')) : key;
    },
  }),
}));

function item(block: TranscriptBlock, key: string): ContextBlock {
  return { block, key, entryKey: 'a', blockIndex: 0, entryType: 'assistant', markdownText: true, thinkingSeconds: null };
}
const use = (name: string, key = name): ContextBlock => item({ kind: 'tool_use', name, input: '{}', truncated: false }, key);
const result = (isError: boolean, key = `r-${isError}`): ContextBlock => item({ kind: 'tool_result', text: 'out', truncated: false, isError }, key);

describe('tool classification', () => {
  it.each([
    ['Read', 'read'],
    ['NotebookRead', 'read'],
    ['Grep', 'search'],
    ['Glob', 'search'],
    ['WebSearch', 'search'],
    ['WebFetch', 'search'],
    ['ToolSearch', 'search'],
    ['Edit', 'edit'],
    ['MultiEdit', 'edit'],
    ['Write', 'edit'],
    ['NotebookEdit', 'edit'],
    ['apply_patch', 'edit'],
    ['Bash', 'run'],
    ['BashOutput', 'run'],
    ['shell', 'run'],
    ['exec_command', 'run'],
    ['exec', 'run'],
    ['mcp__wiki__search', 'other'],
    ['Task', 'other'],
    ['future_tool', 'other'],
    ['constructor', 'other'],
    ['toString', 'other'],
    ['__proto__', 'other'],
  ])('%s is counted as %s', (name, kind) => {
    expect(toolCategoryOf(name)).toBe(kind);
  });

  it('treats a tool named like an Object property as an ordinary unknown tool', () => {
    expect(toolCategoryOf('constructor')).toBe('other');
    expect(summarizeToolRun([use('constructor'), use('Read')]).counts).toEqual({ read: 1, search: 0, edit: 0, run: 0, other: 1 });
  });

  it('never counts a write as a read', () => {
    expect(toolCategoryOf('Write')).toBe('edit');
    expect(toolCategoryOf('Edit')).toBe('edit');
    expect(toolCategoryOf('apply_patch')).toBe('edit');
  });
});

describe('summarizeToolRun', () => {
  it('counts calls by kind, ignores results for the total, and counts failed results', () => {
    const summary = summarizeToolRun([use('Read'), use('Grep'), use('Write'), use('Bash'), use('mcp__x__y'), result(false), result(true)]);
    expect(summary.total).toBe(5);
    expect(summary.counts).toEqual({ read: 1, search: 1, edit: 1, run: 1, other: 1 });
    expect(summary.errors).toBe(1);
    expect(toolRunKinds(summary.counts)).toEqual([
      { kind: 'read', count: 1 },
      { kind: 'search', count: 1 },
      { kind: 'edit', count: 1 },
      { kind: 'run', count: 1 },
      { kind: 'other', count: 1 },
    ]);
  });

  it('leaves out kinds that have no calls', () => {
    const summary = summarizeToolRun([use('Read'), use('Read'), use('Glob'), use('Bash')]);
    expect(summary.counts).toEqual({ read: 2, search: 1, edit: 0, run: 1, other: 0 });
    expect(toolRunKinds(summary.counts)).toEqual([
      { kind: 'read', count: 2 },
      { kind: 'search', count: 1 },
      { kind: 'run', count: 1 },
    ]);
  });
});

describe('the one-line summary', () => {
  it('shows the total and the kinds present, and the failed count', () => {
    const blocks = [use('Read'), use('Read', 'Read-2'), use('Grep'), use('Bash'), result(false), result(true)];
    const html = renderToStaticMarkup(createElement(ToolRunGroup, { blocks, children: createElement('span', null, 'details') }));
    expect(html).toContain('4 件の操作　読み取り 2、検索 1、実行 1');
    expect(html).toContain('失敗 1 件');
    expect(html).not.toContain('編集');
    expect(html).toContain('<details class="tool-run">');
    expect(html).toContain('details');
  });

  it('does not show a failed count when every operation succeeded', () => {
    const html = renderToStaticMarkup(createElement(ToolRunGroup, { blocks: [use('Read'), result(false)], children: null }));
    expect(html).toContain('1 件の操作　読み取り 1');
    expect(html).not.toContain('失敗');
  });
});
