// What differs between the things that wait, in their detail: one entry for each source. The send button, the note and what
// is said of the answer are the pane's.

import type { WaitingItem } from '../actionTypes';
import { actionKind } from './kinds/action';
import { automationFireKind } from './kinds/automationFire';
import { executionApprovalKind } from './kinds/executionApproval';
import { runDecisionKind } from './kinds/runDecision';
import { runItemKind } from './kinds/runItem';
import { runStepKind } from './kinds/runStep';
import { sessionRequestKind } from './kinds/sessionRequest';
import { wikiProposalKind } from './kinds/wikiProposal';
import type { AnyDetailKind } from './kindTypes';

/** A source that is added and not written here fails the type check. */
const KINDS: Record<WaitingItem['source'], AnyDetailKind> = {
  action: actionKind,
  session_request: sessionRequestKind,
  wiki_proposal: wikiProposalKind,
  run_decision: runDecisionKind,
  execution_approval: executionApprovalKind,
  run_step: runStepKind,
  run_item: runItemKind,
  automation_fire: automationFireKind,
};

/** Null: a source of a newer hub, which this screen cannot answer. */
export function kindOf(source: string): AnyDetailKind | null {
  return Object.prototype.hasOwnProperty.call(KINDS, source) ? KINDS[source as WaitingItem['source']] : null;
}

