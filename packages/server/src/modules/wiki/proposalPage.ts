// What a proposal means for a page: the page it asks for, the checks on it, and what a person refused before.
import { comparableLines, type RefusedChanges } from './autoApply';
import { changedLines } from './lineDiff';
import { normalizeBody, parsePage } from './pageFormat';
import { looksLikeSecret } from './secretScan';
import type { OperationRecord, ProposalRecord } from './wikiRecords';
import { WikiError, type PageContent, type ProposalInput } from './wikiTypes';

/** The page a proposal asks for. For an existing page what is not named stays. */
export function proposedPage(current: PageContent | null, input: ProposalInput): PageContent {
  const title = input.title ?? current?.title;
  const kind = input.kind ?? current?.kind;
  const source = input.source ?? current?.source;
  if (!title || !kind || !source) throw new WikiError(400, 'missing_attributes', 'A new page needs a title, a kind and a source');
  return {
    title, kind, source,
    locked: input.locked ?? current?.locked === true,
    reviewedOn: current?.reviewedOn ?? null,
    autoUpdated: current?.autoUpdated === true,
    body: normalizeBody(input.body),
  };
}

export function assertNoSecret(current: PageContent | null, proposed: PageContent, input: ProposalInput): void {
  const added = changedLines(current?.body ?? '', proposed.body).added.join('\n');
  const { by, source, sourceVersion, sessionId } = input.provenance;
  // Only what is new: an attribute a person already accepted must not block every later change of the page.
  const attributes = [proposed.title, proposed.source].filter((value) => value !== current?.title && value !== current?.source);
  const texts = [added, ...attributes, by, source, sourceVersion ?? '', sessionId ?? ''];
  if (texts.some(looksLikeSecret)) {
    throw new WikiError(400, 'secret_detected', 'The proposal holds what looks like a secret. Remove it and submit again.');
  }
}

export function refusedChanges(reverted: OperationRecord[], rejected: ProposalRecord[]): RefusedChanges {
  const pairs: Array<[string | null, string | null]> = [
    ...reverted.map((op): [string | null, string | null] => [op.beforeContent, op.afterContent]),
    ...rejected.map((p): [string | null, string | null] => [p.baseContent, p.content]),
  ];
  const bodyOf = (content: string | null): string => (content === null ? '' : parsePage(content).body);
  const refused: RefusedChanges = { added: new Set(), removed: new Set() };
  for (const [before, after] of pairs) {
    const lines = changedLines(bodyOf(before), bodyOf(after));
    comparableLines(lines.added).forEach((line) => refused.added.add(line));
    comparableLines(lines.removed).forEach((line) => refused.removed.add(line));
  }
  return refused;
}

/** `YYYY-MM-DD` in the hub's local time. */
export function today(now: Date): string {
  const two = (n: number): string => String(n).padStart(2, '0');
  return `${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())}`;
}
