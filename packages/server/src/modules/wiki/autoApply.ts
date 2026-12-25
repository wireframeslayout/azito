// The one place that decides whether a proposal may be applied without a person (design 5). Pure.
import { changedLines } from './lineDiff';
import { normalizeText } from './textNormalize';
import type { PageContent, WikiScope, WikiSettings } from './wikiTypes';

/** A "line" is not a way around the line limit. */
export const AUTO_APPLY_MAX_CHARS = 2000;

/** Lines (normalized) of changes to this page that a person reverted or rejected. */
export interface RefusedChanges {
  added: Set<string>;
  removed: Set<string>;
}

export interface AutoApplyInput {
  settings: WikiSettings;
  scopeType: WikiScope['type'];
  /** Null for a new page. */
  current: PageContent | null;
  proposed: PageContent;
  otherPendingOnPage: boolean;
  sameTitleInOtherScope: boolean;
  declaredConflict: boolean;
  refusedChanges: RefusedChanges;
}

export function comparableLines(lines: string[]): string[] {
  return lines.map((line) => normalizeText(line).trim()).filter((line) => line !== '');
}

function pageReasons(current: PageContent, proposed: PageContent): string[] {
  const reasons: string[] = [];
  if (current.kind !== 'fact') reasons.push('not_a_fact_page');
  const attributes = ['title', 'kind', 'source', 'locked', 'reviewedOn'] as const;
  if (attributes.some((key) => current[key] !== proposed[key])) reasons.push('attributes_changed');
  return reasons;
}

function bodyReasons(input: AutoApplyInput, current: PageContent): string[] {
  const { added, removed } = changedLines(current.body, input.proposed.body);
  const reasons: string[] = [];
  if (added.length + removed.length === 0) reasons.push('body_unchanged');
  if (input.proposed.body.trim() === '') reasons.push('body_emptied');
  if (added.length + removed.length > input.settings.autoApplyMaxLines) reasons.push('too_many_lines');
  if ([...added, ...removed].join('').length > AUTO_APPLY_MAX_CHARS) reasons.push('too_many_characters');
  const refused = input.refusedChanges;
  if (comparableLines(added).some((l) => refused.added.has(l)) || comparableLines(removed).some((l) => refused.removed.has(l))) {
    reasons.push('refused_before');
  }
  return reasons;
}

/** Every reason a person has to apply it; an empty list means it may be applied by itself. */
export function decideAutoApply(input: AutoApplyInput): string[] {
  const reasons: string[] = [];
  if (!input.settings.autoApplyEnabled) reasons.push('auto_apply_disabled');
  if (input.scopeType !== 'project') reasons.push('global_scope');
  if (input.otherPendingOnPage) reasons.push('other_proposal_pending');
  if (input.sameTitleInOtherScope) reasons.push('same_title_in_other_scope');
  if (input.declaredConflict) reasons.push('conflict_reported');
  if (!input.current) return [...reasons, 'new_page'];
  return [...reasons, ...pageReasons(input.current, input.proposed), ...bodyReasons(input, input.current)];
}
