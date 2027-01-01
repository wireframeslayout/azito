import { useCallback, useState } from 'react';
import type { WorkflowRunPreview, WorkflowRunRequest } from '@azito/contract';

export type StepMark = 'changed' | 'added';

export interface PreviewChange {
  /** By step ID. */
  marks: ReadonlyMap<string, StepMark>;
  /** The sub-threads of a batch that are not as they were last shown. */
  items: ReadonlySet<number>;
  /** The labels of the steps that are no longer there. */
  removed: string[];
  /** Nothing but the titles and outside texts of sub-threads is different: reading those again is looking at all of it. */
  onlyTexts: boolean;
}

/** What the person has put in of a batch, apart from what is worked out of it. */
export interface BatchInput {
  /** What is chosen: other choices are other things to compare. */
  chosen: string;
  /** What is written, which is typed as the request is. */
  written: string;
}

type Item = NonNullable<WorkflowRunPreview['batch']>['items'][number];

/**
 * What of a preview is on the screen; the number of files that are not committed is not part of what would run. `typed`:
 * something was written since, so what is made of the work before follows from that and is not compared.
 */
function shownOf({ workflow, steps, target, externalText, batch }: WorkflowRunPreview, typed: boolean): string {
  const continues = target.continues && { path: target.continues.path, branch: target.continues.branch };
  const sub = batch && [batch.items.map((item) => shownItem(item, typed)), batch.previous, batch.workflow, batch.fix];
  return JSON.stringify([workflow, steps, { ...target, continues }, externalText, sub]);
}

/** Without the request, which is looked at by itself (`isTextUnseen`). */
function shownItem({ threadId, title, external, resume }: Item, typed: boolean): string {
  return JSON.stringify([threadId, title, external, typed ? resume && [resume.worktree, resume.laterCommits] : resume]);
}

const requestsOf = (preview: WorkflowRunPreview): string => JSON.stringify(preview.batch?.items.map((item) => item.request));

/** The preview as it would be shown without what its sub-threads say. */
const withoutTexts = (preview: WorkflowRunPreview): WorkflowRunPreview => (preview.batch ? {
  ...preview, batch: { ...preview.batch, items: preview.batch.items.map((item) => ({ ...item, title: '', external: null })) },
} : preview);

function compare(before: WorkflowRunPreview, now: WorkflowRunPreview): PreviewChange {
  const earlier = new Map(before.steps.map((step) => [step.id, JSON.stringify(step)]));
  const marks = new Map<string, StepMark>();
  for (const step of now.steps) {
    const was = earlier.get(step.id);
    if (was === undefined) marks.set(step.id, 'added');
    else if (was !== JSON.stringify(step)) marks.set(step.id, 'changed');
  }
  const kept = new Set(now.steps.map((step) => step.id));
  const were = new Set(before.batch?.items.map((item) => shownItem(item, false)));
  const items = new Set(now.batch?.items.filter((item) => !were.has(shownItem(item, false))).map((item) => item.threadId));
  return {
    marks,
    items,
    removed: before.steps.filter((step) => !kept.has(step.id)).map((step) => step.label),
    onlyTexts: shownOf(withoutTexts(before), false) === shownOf(withoutTexts(now), false),
  };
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
export function useChangedPreview(
  body: WorkflowRunRequest | null, preview: WorkflowRunPreview | null, current: boolean, batch?: BatchInput,
): ChangedPreview {
  const [last, setLast] = useState<{ choices: string; request: string; preview: WorkflowRunPreview } | null>(null);
  /** Null: nothing to look at. `before` null: changed, with nothing to compare with. */
  const [pending, setPending] = useState<{ before: WorkflowRunPreview | null } | null>(null);

  if (body && current && preview?.fingerprint) {
    // A sub-thread's request is also made of its text, which changes by itself: only what was put in counts here.
    const { request: said, items: _items, maxParallel: _maxParallel, ...rest } = body;
    const request = JSON.stringify([said, batch?.written]);
    const choices = JSON.stringify([rest, batch?.chosen]);
    const now = { choices, request, preview };
    const typed = last !== null && last.request !== request;
    if (last?.choices !== choices) {
      setLast(now);
      if (pending?.before) setPending({ before: null });
    } else if (shownOf(last.preview, typed) !== shownOf(preview, typed)
      || (!typed && last.preview.fingerprint !== preview.fingerprint && requestsOf(last.preview) === requestsOf(preview))) {
      // Also what is not on screen (the body of a skill) makes another fingerprint.
      setLast(now);
      if (!pending?.before) setPending({ before: last.preview });
    } else if (typed || last.preview.fingerprint !== preview.fingerprint) {
      setLast(now);
    }
  }

  const seen = useCallback(() => setPending(null), []);

  return {
    change: pending && (pending.before && preview ? compare(pending.before, preview) : { marks: new Map(), items: new Set(), removed: [], onlyTexts: false }),
    refused: (shown) => setPending((earlier) => (earlier?.before ? earlier : { before: shown })),
    seen,
  };
}
