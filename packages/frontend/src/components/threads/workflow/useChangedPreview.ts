import { useState } from 'react';
import type { WorkflowRunPreview, WorkflowRunRequest } from '@azito/contract';

export type StepMark = 'changed' | 'added';

export interface PreviewChange {
  /** By step ID. */
  marks: ReadonlyMap<string, StepMark>;
  /** The sub-threads of a batch that are not as they were last shown. */
  items: ReadonlySet<number>;
  /** The labels of the steps that are no longer there. */
  removed: string[];
}

/** What of a preview is on the screen; the number of files that are not committed is not part of what would run. */
function shownOf({ workflow, steps, target, externalText, batch }: WorkflowRunPreview): string {
  const continues = target.continues && { path: target.continues.path, branch: target.continues.branch };
  const sub = batch && [batch.items.map(shownItem), batch.previous, batch.workflow, batch.fix];
  return JSON.stringify([workflow, steps, { ...target, continues }, externalText, sub]);
}

/** Without what the person writes or chooses of it. */
function shownItem({ threadId, title, external, resume }: NonNullable<WorkflowRunPreview['batch']>['items'][number]): string {
  return JSON.stringify([threadId, title, external, resume]);
}

function compare(before: WorkflowRunPreview, now: WorkflowRunPreview): PreviewChange {
  const earlier = new Map(before.steps.map((step) => [step.id, JSON.stringify(step)]));
  const marks = new Map<string, StepMark>();
  for (const step of now.steps) {
    const was = earlier.get(step.id);
    if (was === undefined) marks.set(step.id, 'added');
    else if (was !== JSON.stringify(step)) marks.set(step.id, 'changed');
  }
  const kept = new Set(now.steps.map((step) => step.id));
  const were = new Set(before.batch?.items.map(shownItem));
  const items = new Set(now.batch?.items.filter((item) => !were.has(shownItem(item))).map((item) => item.threadId));
  return { marks, items, removed: before.steps.filter((step) => !kept.has(step.id)).map((step) => step.label) };
}

export interface ChangedPreview {
  /** Set when what would run is no longer what was shown, until the person says they looked. */
  change: PreviewChange | null;
  /** A start was refused as changed; `shown` is what was on screen when it was sent, if anything was. */
  refused: (shown: WorkflowRunPreview | null) => void;
  seen: () => void;
}

/**
 * Notices that what would run has changed by itself. What the person changes (the choices and the request) is not such a
 * change: with other choices there is nothing to compare with, and the request is not among what is shown.
 */
export function useChangedPreview(body: WorkflowRunRequest | null, preview: WorkflowRunPreview | null, current: boolean): ChangedPreview {
  const [last, setLast] = useState<{ choices: string; request: string; preview: WorkflowRunPreview } | null>(null);
  /** Null: nothing to look at. `before` null: changed, with nothing to compare with. */
  const [pending, setPending] = useState<{ before: WorkflowRunPreview | null } | null>(null);

  if (body && current && preview?.fingerprint) {
    const { request: said, items, ...rest } = body;
    // What is written for a sub-thread is typed, as the request is.
    const request = JSON.stringify([said, items?.map((item) => item.request)]);
    const choices = JSON.stringify([rest, items?.map(({ request: _request, ...item }) => item)]);
    const now = { choices, request, preview };
    if (last?.choices !== choices) {
      setLast(now);
      if (pending?.before) setPending({ before: null });
    } else if (shownOf(last.preview) !== shownOf(preview) || (last.request === request && last.preview.fingerprint !== preview.fingerprint)) {
      // Also what is not on screen (the body of a skill) makes another fingerprint.
      setLast(now);
      if (!pending?.before) setPending({ before: last.preview });
    } else if (last.request !== request) {
      setLast(now);
    }
  }

  return {
    change: pending && (pending.before && preview ? compare(pending.before, preview) : { marks: new Map(), items: new Set(), removed: [] }),
    refused: (shown) => setPending((earlier) => (earlier?.before ? earlier : { before: shown })),
    seen: () => setPending(null),
  };
}
