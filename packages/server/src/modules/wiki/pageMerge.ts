// The same, for whole pages: each attribute, then the body.
import { merge3 } from './merge3';
import type { PageContent } from './wikiTypes';

const ATTRIBUTES = ['title', 'kind', 'source', 'locked'] as const;

/** `theirs` (written against `base`) put onto `ours`; null when they disagree and `preferTheirs` is off. */
export function mergePage(base: PageContent, ours: PageContent, theirs: PageContent, preferTheirs = false): PageContent | null {
  const merged: PageContent = { ...ours };
  for (const key of ATTRIBUTES) {
    if (theirs[key] === base[key]) continue;
    if (!preferTheirs && ours[key] !== base[key] && ours[key] !== theirs[key]) return null;
    Object.assign(merged, { [key]: theirs[key] });
  }
  const body = merge3(base.body, ours.body, theirs.body, preferTheirs);
  return body === null ? null : { ...merged, body };
}
