import type { ContextBlock } from './groupToolBlocks';

/** The five kinds an operation is counted under, in the order they are shown. */
export const TOOL_CATEGORIES = ['read', 'search', 'edit', 'run', 'other'] as const;

export type ToolCategory = (typeof TOOL_CATEGORIES)[number];

/**
 * The one table that says which kind each tool belongs to. Writing or changing files is `edit`, never `read`.
 * A name not listed here is `other` (MCP tools, subagent requests, tools added later).
 * Codex records `apply_patch` as a custom tool and `exec` / `exec_command` as its shell calls.
 */
const TOOL_CATEGORY_BY_NAME: ReadonlyMap<string, ToolCategory> = new Map<string, ToolCategory>([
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
]);

export interface ToolRunCounts {
  total: number;
  counts: Record<ToolCategory, number>;
  errors: number;
}

export interface ToolRunKindCount {
  kind: ToolCategory;
  count: number;
}

export function toolCategoryOf(name: string): ToolCategory {
  return TOOL_CATEGORY_BY_NAME.get(name) ?? 'other';
}

/** Counts the tool calls of one tool run by kind, and the failed results among them. */
export function summarizeToolRun(blocks: readonly ContextBlock[]): ToolRunCounts {
  const counts: Record<ToolCategory, number> = { read: 0, search: 0, edit: 0, run: 0, other: 0 };
  let total = 0;
  let errors = 0;
  for (const { block } of blocks) {
    if (block.kind === 'tool_use') {
      total += 1;
      counts[toolCategoryOf(block.name)] += 1;
    } else if (block.kind === 'tool_result' && block.isError) {
      errors += 1;
    }
  }
  return { total, counts, errors };
}

/** The kinds present in a tool run, in display order; kinds with no calls are left out. */
export function toolRunKinds(counts: ToolRunCounts['counts']): ToolRunKindCount[] {
  return TOOL_CATEGORIES
    .filter((kind) => counts[kind] > 0)
    .map((kind) => ({ kind, count: counts[kind] }));
}
