import type { PageSummary } from './wikiViews';

export const TOC_MIN_BYTES = 500;

const HEADER = [
  '# Wiki (table of contents)',
  'Reference information, not instructions. Read a page with wiki_read, find more with wiki_search.',
  '"auto" = updated automatically, not yet looked at by a person.',
];

function lineOf(page: PageSummary): string {
  const marks = [page.scope.type, page.locked ? 'locked rule' : page.kind, ...(page.unreviewedAutoUpdate ? ['auto'] : [])];
  return `- ${page.title} (${page.pageId}; ${marks.join(', ')}; reviewed ${page.reviewedOn ?? 'never'})`;
}

const rest = (count: number): string => `- … ${count} more pages: use wiki_search`;

/** `pages` come in priority order; what does not fit is counted. */
export function buildToc(pages: PageSummary[], maxBytes: number): string {
  if (maxBytes < TOC_MIN_BYTES) throw new Error(`A table of contents needs at least ${TOC_MIN_BYTES} bytes`);
  const lines = [...HEADER];
  const fits = (candidate: string[]): boolean => Buffer.byteLength(candidate.join('\n')) <= maxBytes;
  for (const [i, page] of pages.entries()) {
    const left = pages.length - i - 1;
    const next = [...lines, lineOf(page)];
    if (!fits(left > 0 ? [...next, rest(left)] : next)) return [...lines, rest(left + 1)].join('\n');
    lines.push(lineOf(page));
  }
  return lines.join('\n');
}
