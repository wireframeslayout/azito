// A page file: the flat front matter of SKILL.md, then the Markdown body. Always written with LF.
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { parseFrontmatter } from '../sidekicks/frontmatterParser';
import { WIKI_PAGE_KINDS, type PageContent } from './wikiTypes';

export const PAGE_ID_MAX = 64;
const PAGE_ID_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
/** Names Windows cannot use for a file, with any extension. */
const WINDOWS_DEVICE = /^(con|prn|aux|nul|com[0-9]|lpt[0-9])$/;

/** Lower-case only, so that two ids never name one file on a file system that ignores case. */
export function isValidPageId(id: string): boolean {
  return id.length <= PAGE_ID_MAX && PAGE_ID_PATTERN.test(id) && !WINDOWS_DEVICE.test(id);
}

export function normalizeBody(body: string): string {
  const text = body.replace(/\r\n?/g, '\n').replace(/\s+$/, '');
  return text === '' ? '' : `${text}\n`;
}

const frontMatterSchema = z.object({
  title: z.string().min(1),
  kind: z.enum(WIKI_PAGE_KINDS),
  source: z.string().min(1),
  reviewed_on: z.string().optional(),
  locked: z.literal('true').optional(),
  auto_updated: z.literal('true').optional(),
});

export function parsePage(text: string): PageContent {
  const { frontmatter, body } = parseFrontmatter(text.replace(/\r\n?/g, '\n'));
  const meta = frontMatterSchema.parse(frontmatter);
  return {
    title: meta.title,
    kind: meta.kind,
    source: meta.source,
    reviewedOn: meta.reviewed_on ?? null,
    locked: meta.locked === 'true',
    autoUpdated: meta.auto_updated === 'true',
    body,
  };
}

export function serializePage(page: PageContent): string {
  // Quoted: the parser strips exactly one pair, so a value that itself starts and ends with quotes survives.
  const lines = [
    '---',
    `title: "${page.title}"`,
    `kind: ${page.kind}`,
    `source: "${page.source}"`,
    ...(page.reviewedOn ? [`reviewed_on: ${page.reviewedOn}`] : []),
    ...(page.locked ? ['locked: true'] : []),
    ...(page.autoUpdated ? ['auto_updated: true'] : []),
    '---',
    '',
    page.body,
  ];
  return lines.join('\n');
}

/** What a change is written against: the content, not the review mark or date (looking a page over changes neither). */
export function versionOf(page: PageContent): string {
  return createHash('sha256').update(serializePage({ ...page, autoUpdated: false, reviewedOn: null })).digest('hex').slice(0, 32);
}
