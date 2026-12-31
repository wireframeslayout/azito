// The one place that decides whether a proposal may be applied without a person (design 5). Pure.
import { changedLines } from '@azito/shared';
import type { Conflict, PageContent, WikiScope, WikiSettings } from './wikiTypes';

/** A "line" is not a way around the line limit. */
export const AUTO_APPLY_MAX_CHARS = 2000;

export interface AutoApplyInput {
  settings: WikiSettings;
  scopeType: WikiScope['type'];
  /** Null for a new page. */
  current: PageContent | null;
  /** The content a person last saw; the limits count from it, so that small updates cannot add up unseen. */
  seen: PageContent | null;
  proposed: PageContent;
  /** A person refused or reverted a change of this page and has not allowed automatic updates again. */
  blocked: boolean;
  otherPendingOnPage: boolean;
  sameTitleElsewhere: boolean;
  conflict: Conflict;
  possibleSecret: boolean;
}

const attributesDiffer = (a: PageContent, b: PageContent): boolean =>
  a.title !== b.title || a.kind !== b.kind || a.source !== b.source || a.locked !== b.locked;

function pageReasons(current: PageContent, seen: PageContent, proposed: PageContent): string[] {
  const reasons: string[] = [];
  if (current.kind !== 'fact') reasons.push('not_a_fact_page');
  if (attributesDiffer(current, proposed) || attributesDiffer(seen, proposed) || current.reviewedOn !== proposed.reviewedOn) {
    reasons.push('attributes_changed');
  }
  return reasons;
}

function bodyReasons(input: AutoApplyInput, current: PageContent, seen: PageContent): string[] {
  const reasons: string[] = [];
  if (current.body === input.proposed.body) reasons.push('body_unchanged');
  if (input.proposed.body.trim() === '') reasons.push('body_emptied');
  const { added, removed } = changedLines(seen.body, input.proposed.body);
  if (added.length + removed.length > input.settings.autoApplyMaxLines) reasons.push('too_many_lines');
  if ([...added, ...removed].join('').length > AUTO_APPLY_MAX_CHARS) reasons.push('too_many_characters');
  return reasons;
}

/** Every reason a person has to apply it; an empty list means it may be applied by itself. */
export function decideAutoApply(input: AutoApplyInput): string[] {
  const reasons: string[] = [];
  if (!input.settings.autoApplyEnabled) reasons.push('auto_apply_disabled');
  if (input.scopeType !== 'project') reasons.push('global_scope');
  if (input.blocked) reasons.push('auto_blocked_on_page');
  if (input.otherPendingOnPage) reasons.push('other_proposal_pending');
  if (input.sameTitleElsewhere) reasons.push('same_title_exists');
  if (input.conflict !== 'none') reasons.push(input.conflict === 'yes' ? 'conflict_reported' : 'conflict_unknown');
  if (input.possibleSecret) reasons.push('possible_secret');
  const { current, seen, proposed } = input;
  if (!current) return [...reasons, 'new_page'];
  if (!seen) return [...reasons, 'never_seen'];
  return [...reasons, ...pageReasons(current, seen, proposed), ...bodyReasons(input, current, seen)];
}
