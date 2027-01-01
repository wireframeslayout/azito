// What a proposal means for a page: the page it asks for and the checks on what it brings in.
import { hiddenCharacters } from './hiddenChars';
import { changedLines } from '@azito/shared';
import { normalizeBody } from './pageFormat';
import { findSecrets } from './secretScan';
import { WikiError, type PageContent, type ProposalInput, type SecretFinding } from './wikiTypes';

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

/** The lines the proposal adds, at their place in the new body (other lines blank), so that findings name the right line. */
function addedInPlace(current: PageContent | null, proposed: PageContent): string {
  const added = new Set(changedLines(current?.body ?? '', proposed.body).added);
  return proposed.body.split('\n').map((line) => (added.has(line) ? line : '')).join('\n');
}

/**
 * Refuses hidden characters and certain secrets; returns what a person has to judge. Only what is new is looked at: an
 * attribute or line a person already accepted must not stop every later change of the page.
 */
export function inspectProposal(current: PageContent | null, proposed: PageContent, input: ProposalInput): SecretFinding[] {
  const { by, source, sourceVersion, sessionId } = input.provenance;
  const fields = [
    { field: 'body', text: addedInPlace(current, proposed) },
    { field: 'title', text: proposed.title === current?.title ? '' : proposed.title },
    { field: 'source', text: proposed.source === current?.source ? '' : proposed.source },
    { field: 'provenance', text: [by, source, sourceVersion ?? '', sessionId ?? ''].join('\n') },
  ];
  const hidden = fields.flatMap(({ field, text }) => hiddenCharacters(text).map((h) => `${field} line ${h.line}: ${h.code}`));
  if (hidden.length > 0) {
    throw new WikiError(400, 'hidden_characters', `The proposal holds characters that cannot be seen (${hidden.slice(0, 5).join(', ')}). Remove them, or write their code in words.`);
  }
  const findings = findSecrets(fields);
  const certain = findings.filter((f) => f.certainty === 'certain').map((f) => `${f.field} line ${f.line}: ${f.type}`);
  if (certain.length > 0) {
    throw new WikiError(400, 'secret_detected', `The proposal holds a secret (${certain.slice(0, 5).join(', ')}). Remove it and submit again.`);
  }
  return findings;
}

/** `YYYY-MM-DD` in the hub's local time. */
export function today(now: Date): string {
  const two = (n: number): string => String(n).padStart(2, '0');
  return `${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())}`;
}
